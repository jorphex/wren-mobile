import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, test } from "node:test";

import type { SQLiteDatabase } from "expo-sqlite";
import { AbiCoder } from "ethers";

import { computeRpcConfigFingerprint } from "../adapters/rpc/router";
import { saveEvmChainConfig } from "../adapters/sqlite/chains";
import { migratePublicDatabase } from "../adapters/sqlite/migrations";
import { DEFAULT_EVM_CHAINS, type EvmChainConfig } from "../domain/chain";
import type { RpcEndpointHealth, RpcPort, RpcReadSession } from "../ports/rpc";
import {
  createCustomErc20AdmissionService,
  CUSTOM_ERC20_ADMISSION_TTL_MS,
  CustomErc20AdmissionError,
  MAX_PENDING_CUSTOM_ERC20_ADMISSIONS,
  type CustomErc20AdmissionDependencies,
} from "./customErc20Admission";

const chain = DEFAULT_EVM_CHAINS[0]!;
const contractAddress = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const blockHash = `0x${"11".repeat(32)}`;
const NOW = 1_700_000_000_000;

function sqliteAdapter(database: DatabaseSync): SQLiteDatabase {
  const adapter = {
    async execAsync(sql: string) {
      database.exec(sql);
    },
    async runAsync(sql: string, parameters?: unknown) {
      const statement = database.prepare(sql);
      return parameters === undefined
        ? statement.run()
        : statement.run(parameters as Record<string, string | number | null>);
    },
    async getFirstAsync(sql: string, parameters?: unknown) {
      const statement = database.prepare(sql);
      return parameters === undefined
        ? statement.get()
        : statement.get(parameters as Record<string, string | number | null>);
    },
    async getAllAsync(sql: string, parameters?: unknown) {
      const statement = database.prepare(sql);
      return parameters === undefined
        ? statement.all()
        : statement.all(parameters as Record<string, string | number | null>);
    },
    async withExclusiveTransactionAsync(
      operation: (transaction: SQLiteDatabase) => Promise<void>,
    ) {
      database.exec("BEGIN EXCLUSIVE");
      try {
        await operation(adapter as unknown as SQLiteDatabase);
        database.exec("COMMIT");
      } catch (error) {
        database.exec("ROLLBACK");
        throw error;
      }
    },
  };
  return adapter as unknown as SQLiteDatabase;
}

async function database(): Promise<{
  raw: DatabaseSync;
  adapter: SQLiteDatabase;
}> {
  const raw = new DatabaseSync(":memory:");
  const adapter = sqliteAdapter(raw);
  await migratePublicDatabase(adapter);
  return { raw, adapter };
}

function block() {
  return { number: "0x10", hash: blockHash, transactions: [] };
}

function abiString(value: string): string {
  return AbiCoder.defaultAbiCoder().encode(["string"], [value]);
}

function abiWord(value: bigint): string {
  return `0x${value.toString(16).padStart(64, "0")}`;
}

class FakeRpc implements RpcPort {
  private calls = 0;
  closeCalls = 0;

  constructor(
    private readonly authority: EvmChainConfig,
    private readonly firstCallGate?: Promise<void>,
  ) {}

  getChainId(): string {
    return this.authority.id;
  }

  getConfigFingerprint(): string {
    return computeRpcConfigFingerprint({
      chainId: this.authority.id,
      endpoints: this.authority.rpcEndpoints,
    });
  }

  probe(): Promise<readonly RpcEndpointHealth[]> {
    return Promise.resolve([]);
  }

  getHealth(): readonly RpcEndpointHealth[] {
    return [];
  }

  getActiveEndpointId(): string | null {
    return "fake";
  }

  cancelPending(): void {}

  openReadSession(): Promise<RpcReadSession> {
    return Promise.resolve({
      request: async (method) => {
        const call = this.calls++;
        if (call === 0) {
          await this.firstCallGate;
          assert.equal(method, "eth_getBlockByNumber");
          return block();
        }
        if (call === 1) return "0x6000";
        if (call === 2) return abiString("USD Coin");
        if (call === 3) return abiString("USDC");
        if (call === 4) return abiWord(6n);
        if (call === 5) return abiWord(1_000_000n);
        if (call === 6) return block();
        if (call === 7) return "0x1";
        throw new Error(`unexpected ${method}`);
      },
      close: () => {
        this.closeCalls += 1;
      },
    });
  }

  request(): Promise<unknown> {
    return Promise.reject(new Error("unpinned request"));
  }
}

function bytes(value: number): Uint8Array {
  return new Uint8Array(16).fill(value);
}

function dependencies(
  overrides: Partial<CustomErc20AdmissionDependencies> = {},
): CustomErc20AdmissionDependencies {
  let next = 0;
  return {
    createRpc: (authority) => new FakeRpc(authority),
    randomBytes: async () => bytes(++next),
    nowMs: () => NOW,
    ...overrides,
  };
}

const prepareInput = Object.freeze({
  chainId: chain.id,
  contractAddress,
});

function rejectsCode(code: CustomErc20AdmissionError["code"]) {
  return (error: unknown) => {
    assert.ok(error instanceof CustomErc20AdmissionError);
    assert.equal(error.code, code);
    return true;
  };
}

async function waitFor(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (predicate()) return;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  throw new Error("condition was not reached");
}

describe("dormant custom ERC-20 admission service", () => {
  test("prepares deep-owned evidence and admits only the retained observation", async () => {
    const store = await database();
    const seenChains: EvmChainConfig[] = [];
    const service = createCustomErc20AdmissionService(
      store.adapter,
      dependencies({
        createRpc: (authority) => {
          seenChains.push(authority);
          return new FakeRpc(authority);
        },
      }),
    );

    const review = await service.prepare(prepareInput);
    assert.equal(seenChains.length, 1);
    assert.deepEqual(seenChains[0], chain);
    assert.match(review.reviewId, /^erc20-review:[0-9a-f]{32}$/);
    assert.equal(review.expiresAtMs, NOW + CUSTOM_ERC20_ADMISSION_TTL_MS);
    assert.equal(review.evidence.confirmable, false);
    assert.equal(review.evidence.metadataTrust, "local-unverified");
    assert.equal(review.evidence.source, "configured-rpc-observation");
    assert.equal(Object.isFrozen(review), true);
    assert.equal(Object.isFrozen(review.evidence), true);
    assert.equal(Object.isFrozen(review.evidence.definition), true);
    assert.throws(() => {
      (review.evidence.definition as { name: string }).name = "Forged";
    });

    const stored = await service.admit({
      reviewId: review.reviewId,
      evidenceFingerprint: review.evidence.evidenceFingerprint,
    });
    assert.equal(stored.observation.definition.name, "USD Coin");
    assert.equal(stored.observation.metadataTrust, "local-unverified");
    assert.equal(stored.observation.source, "configured-rpc-observation");
    assert.notEqual(stored.observation, review.evidence);
    assert.equal(stored.userAcceptedAtMs, NOW);
    await assert.rejects(
      service.admit({
        reviewId: review.reviewId,
        evidenceFingerprint: review.evidence.evidenceFingerprint,
      }),
      rejectsCode("review-unavailable"),
    );
    store.raw.close();
  });

  test("strictly captures factory, prepare, and admission boundaries without ordinary reads", async () => {
    const store = await database();
    let dependencyOwnKeys = 0;
    const dependencyProxy = new Proxy(dependencies(), {
      ownKeys(target) {
        dependencyOwnKeys += 1;
        return Reflect.ownKeys(target);
      },
      get() {
        throw new Error("ordinary reads are forbidden");
      },
    });
    const service = createCustomErc20AdmissionService(
      store.adapter,
      dependencyProxy,
    );
    assert.equal(dependencyOwnKeys, 1);
    const inputProxy = new Proxy(prepareInput, {
      get() {
        throw new Error("ordinary reads are forbidden");
      },
    });
    const controller = new AbortController();
    let optionOwnKeys = 0;
    const optionProxy = new Proxy(
      { signal: controller.signal },
      {
        ownKeys(target) {
          optionOwnKeys += 1;
          return Reflect.ownKeys(target);
        },
        get() {
          throw new Error("ordinary reads are forbidden");
        },
      },
    );
    const review = await service.prepare(inputProxy, optionProxy);
    assert.equal(optionOwnKeys, 1);

    let invoked = false;
    const accessor = { ...prepareInput };
    Object.defineProperty(accessor, "contractAddress", {
      enumerable: true,
      get() {
        invoked = true;
        return contractAddress;
      },
    });
    await assert.rejects(
      service.prepare(accessor),
      rejectsCode("invalid-request"),
    );
    assert.equal(invoked, false);
    await assert.rejects(
      service.prepare({ ...prepareInput, name: "Caller metadata" } as never),
      rejectsCode("invalid-request"),
    );
    await assert.rejects(
      service.prepare(
        Object.assign({}, prepareInput, { [Symbol("hidden")]: true }) as never,
      ),
      rejectsCode("invalid-request"),
    );

    await assert.rejects(
      service.admit({
        reviewId: review.reviewId,
        evidenceFingerprint: review.evidence.evidenceFingerprint,
        metadataTrust: "verified",
      } as never),
      rejectsCode("invalid-request"),
    );
    assert.ok(
      await service.admit({
        reviewId: review.reviewId,
        evidenceFingerprint: review.evidence.evidenceFingerprint,
      }),
    );

    let randomCalls = 0;
    const invalidSignalService = createCustomErc20AdmissionService(
      store.adapter,
      dependencies({
        randomBytes: async () => {
          randomCalls += 1;
          return bytes(9);
        },
      }),
    );
    await assert.rejects(
      invalidSignalService.prepare(prepareInput, { signal: {} } as never),
      rejectsCode("invalid-request"),
    );
    assert.equal(randomCalls, 0);
    store.raw.close();
  });

  test("snapshots a Proxy admission once before synchronously taking its ID", async () => {
    const store = await database();
    const service = createCustomErc20AdmissionService(
      store.adapter,
      dependencies(),
    );
    const first = await service.prepare(prepareInput);
    const second = await service.prepare(prepareInput);
    let idDescriptorReads = 0;
    const target = {
      reviewId: first.reviewId,
      evidenceFingerprint: first.evidence.evidenceFingerprint,
    };
    const changing = new Proxy(target, {
      get() {
        throw new Error("ordinary reads are forbidden");
      },
      getOwnPropertyDescriptor(candidate, property) {
        if (property === "reviewId") {
          idDescriptorReads += 1;
          return {
            configurable: true,
            enumerable: true,
            writable: true,
            value: idDescriptorReads === 1 ? first.reviewId : second.reviewId,
          };
        }
        return Reflect.getOwnPropertyDescriptor(candidate, property);
      },
    });
    assert.ok(await service.admit(changing));
    assert.equal(idDescriptorReads, 1);
    await assert.rejects(
      service.admit(target),
      rejectsCode("review-unavailable"),
    );
    assert.ok(
      await service.admit({
        reviewId: second.reviewId,
        evidenceFingerprint: second.evidence.evidenceFingerprint,
      }),
    );
    store.raw.close();
  });

  test("rejects an already-aborted signal before randomness or RPC", async () => {
    const store = await database();
    const controller = new AbortController();
    controller.abort();
    let randomCalls = 0;
    let rpcCalls = 0;
    const service = createCustomErc20AdmissionService(store.adapter, {
      createRpc: (authority) => {
        rpcCalls += 1;
        return new FakeRpc(authority);
      },
      randomBytes: () => {
        randomCalls += 1;
        return new Promise<Uint8Array>(() => undefined);
      },
      nowMs: () => NOW,
    });
    await assert.rejects(
      service.prepare(prepareInput, { signal: controller.signal }),
      rejectsCode("cancelled"),
    );
    assert.equal(randomCalls, 0);
    assert.equal(rpcCalls, 0);
    store.raw.close();
  });

  test("abort during randomness ignores a late result and releases its slot and ID", async () => {
    const store = await database();
    const controller = new AbortController();
    let resolveRandom!: (value: Uint8Array) => void;
    let randomCalls = 0;
    let rpcCalls = 0;
    const lateRandom = new Promise<Uint8Array>((resolve) => {
      resolveRandom = resolve;
    });
    const service = createCustomErc20AdmissionService(store.adapter, {
      createRpc: (authority) => {
        rpcCalls += 1;
        return new FakeRpc(authority);
      },
      randomBytes: () => {
        randomCalls += 1;
        return randomCalls === 1 ? lateRandom : Promise.resolve(bytes(3));
      },
      nowMs: () => NOW,
    });
    const unhandled: unknown[] = [];
    const onUnhandled = (error: unknown) => unhandled.push(error);
    process.on("unhandledRejection", onUnhandled);
    try {
      const preparing = service.prepare(prepareInput, {
        signal: controller.signal,
      });
      await waitFor(() => randomCalls === 1);
      controller.abort();
      await assert.rejects(preparing, rejectsCode("cancelled"));
      resolveRandom(bytes(3));
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.equal(rpcCalls, 0);
      const review = await service.prepare(prepareInput);
      assert.equal(review.reviewId, `erc20-review:${"03".repeat(16)}`);
      assert.equal(rpcCalls, 1);
      assert.deepEqual(unhandled, []);
      service.cancel({ reviewId: review.reviewId });
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
    store.raw.close();
  });

  test("abort during the registry read ignores a late failure and has no RPC effect", async () => {
    const store = await database();
    const controller = new AbortController();
    let releaseRegistry!: () => void;
    let markRegistryStarted!: () => void;
    let markLateFinished!: () => void;
    const registryGate = new Promise<void>((resolve) => {
      releaseRegistry = resolve;
    });
    const registryStarted = new Promise<void>((resolve) => {
      markRegistryStarted = resolve;
    });
    const lateFinished = new Promise<void>((resolve) => {
      markLateFinished = resolve;
    });
    let delayFirstTransaction = true;
    const delayedDatabase = new Proxy(store.adapter, {
      get(target, property, receiver) {
        if (property !== "withExclusiveTransactionAsync") {
          return Reflect.get(target, property, receiver);
        }
        return async (
          operation: (transaction: SQLiteDatabase) => Promise<void>,
        ) => {
          if (delayFirstTransaction) {
            delayFirstTransaction = false;
            markRegistryStarted();
            await registryGate;
            markLateFinished();
            throw new Error("late registry failure");
          }
          return target.withExclusiveTransactionAsync(operation);
        };
      },
    });
    let rpcCalls = 0;
    let randomCalls = 0;
    const service = createCustomErc20AdmissionService(delayedDatabase, {
      createRpc: (authority) => {
        rpcCalls += 1;
        return new FakeRpc(authority);
      },
      randomBytes: async () => bytes(++randomCalls),
      nowMs: () => NOW,
    });
    const unhandled: unknown[] = [];
    const onUnhandled = (error: unknown) => unhandled.push(error);
    process.on("unhandledRejection", onUnhandled);
    try {
      const preparing = service.prepare(prepareInput, {
        signal: controller.signal,
      });
      await registryStarted;
      controller.abort();
      await assert.rejects(preparing, rejectsCode("cancelled"));
      releaseRegistry();
      await lateFinished;
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.equal(rpcCalls, 0);
      assert.deepEqual(unhandled, []);
      const review = await service.prepare(prepareInput);
      assert.equal(rpcCalls, 1);
      service.cancel({ reviewId: review.reviewId });
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
    store.raw.close();
  });

  test("bounds completed and in-flight reviews at sixteen", async () => {
    const store = await database();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let created = 0;
    let randomValue = 0;
    let now = NOW;
    const controllers = Array.from(
      { length: MAX_PENDING_CUSTOM_ERC20_ADMISSIONS },
      () => new AbortController(),
    );
    const service = createCustomErc20AdmissionService(store.adapter, {
      createRpc: (authority) => {
        created += 1;
        return new FakeRpc(authority, gate);
      },
      randomBytes: async () => bytes(++randomValue),
      nowMs: () => now,
    });
    const preparations: Promise<Awaited<ReturnType<typeof service.prepare>>>[] =
      [];
    for (
      let index = 0;
      index < MAX_PENDING_CUSTOM_ERC20_ADMISSIONS;
      index += 1
    ) {
      preparations.push(
        service.prepare(prepareInput, { signal: controllers[index]!.signal }),
      );
      await waitFor(() => created === index + 1);
    }
    await assert.rejects(
      service.prepare(prepareInput),
      rejectsCode("capacity-reached"),
    );
    assert.equal(created, MAX_PENDING_CUSTOM_ERC20_ADMISSIONS);
    controllers[0]!.abort();
    await assert.rejects(preparations[0]!, rejectsCode("cancelled"));
    const replacementPreparation = service.prepare(prepareInput);
    await waitFor(() => created === MAX_PENDING_CUSTOM_ERC20_ADMISSIONS + 1);
    release();
    const reviews = await Promise.all([
      ...preparations.slice(1),
      replacementPreparation,
    ]);
    assert.equal(new Set(reviews.map((review) => review.reviewId)).size, 16);
    now += CUSTOM_ERC20_ADMISSION_TTL_MS;
    const replacement = await service.prepare(prepareInput);
    await assert.rejects(
      service.admit({
        reviewId: reviews[0]!.reviewId,
        evidenceFingerprint: reviews[0]!.evidence.evidenceFingerprint,
      }),
      rejectsCode("review-unavailable"),
    );
    service.cancel({ reviewId: replacement.reviewId });
    store.raw.close();
  });

  test("requires exact cryptographic bytes and bounds identity collision retries", async () => {
    const store = await database();
    let calls = 0;
    let rpcCalls = 0;
    const service = createCustomErc20AdmissionService(store.adapter, {
      createRpc: (authority) => {
        rpcCalls += 1;
        return new FakeRpc(authority);
      },
      randomBytes: async () => {
        calls += 1;
        return bytes(7);
      },
      nowMs: () => NOW,
    });
    await service.prepare(prepareInput);
    await assert.rejects(
      service.prepare(prepareInput),
      rejectsCode("secure-random-unavailable"),
    );
    assert.equal(calls, 4);
    assert.equal(rpcCalls, 1);

    const invalid = createCustomErc20AdmissionService(
      store.adapter,
      dependencies({ randomBytes: async () => new Uint8Array(15) }),
    );
    await assert.rejects(
      invalid.prepare(prepareInput),
      rejectsCode("secure-random-unavailable"),
    );
    store.raw.close();
  });

  test("wrong evidence and the exact expiry boundary both consume once", async () => {
    const store = await database();
    let now = NOW;
    const service = createCustomErc20AdmissionService(
      store.adapter,
      dependencies({ nowMs: () => now }),
    );
    const wrong = await service.prepare(prepareInput);
    await assert.rejects(
      service.admit({
        reviewId: wrong.reviewId,
        evidenceFingerprint: `0x${"ff".repeat(32)}`,
      }),
      rejectsCode("evidence-mismatch"),
    );
    await assert.rejects(
      service.admit({
        reviewId: wrong.reviewId,
        evidenceFingerprint: wrong.evidence.evidenceFingerprint,
      }),
      rejectsCode("review-unavailable"),
    );

    const expired = await service.prepare(prepareInput);
    now = expired.expiresAtMs;
    await assert.rejects(
      service.admit({
        reviewId: expired.reviewId,
        evidenceFingerprint: expired.evidence.evidenceFingerprint,
      }),
      rejectsCode("review-expired"),
    );
    await assert.rejects(
      service.admit({
        reviewId: expired.reviewId,
        evidenceFingerprint: expired.evidence.evidenceFingerprint,
      }),
      rejectsCode("review-unavailable"),
    );
    store.raw.close();
  });

  test("an atomic configuration rejection consumes the review", async () => {
    const store = await database();
    const service = createCustomErc20AdmissionService(
      store.adapter,
      dependencies(),
    );
    const review = await service.prepare(prepareInput);
    const otherService = createCustomErc20AdmissionService(
      store.adapter,
      dependencies(),
    );
    const alreadyAccepted = await otherService.prepare(prepareInput);
    assert.equal(
      alreadyAccepted.evidence.evidenceFingerprint,
      review.evidence.evidenceFingerprint,
    );
    await otherService.admit({
      reviewId: alreadyAccepted.reviewId,
      evidenceFingerprint: alreadyAccepted.evidence.evidenceFingerprint,
    });
    await saveEvmChainConfig(store.adapter, {
      ...chain,
      rpcEndpoints: chain.rpcEndpoints.map((endpoint, index) =>
        index === 0
          ? { ...endpoint, url: "https://changed.invalid" }
          : endpoint,
      ),
    });
    await assert.rejects(
      service.admit({
        reviewId: review.reviewId,
        evidenceFingerprint: review.evidence.evidenceFingerprint,
      }),
      rejectsCode("admission-failed"),
    );
    await assert.rejects(
      service.admit({
        reviewId: review.reviewId,
        evidenceFingerprint: review.evidence.evidenceFingerprint,
      }),
      rejectsCode("review-unavailable"),
    );
    store.raw.close();
  });

  test("cancel is idempotent, restart loses reviews, and concurrent admission has one winner", async () => {
    const store = await database();
    const first = createCustomErc20AdmissionService(
      store.adapter,
      dependencies(),
    );
    const cancelled = await first.prepare(prepareInput);
    first.cancel({ reviewId: cancelled.reviewId });
    first.cancel({ reviewId: cancelled.reviewId });
    await assert.rejects(
      first.admit({
        reviewId: cancelled.reviewId,
        evidenceFingerprint: cancelled.evidence.evidenceFingerprint,
      }),
      rejectsCode("review-unavailable"),
    );

    const lost = await first.prepare(prepareInput);
    const restarted = createCustomErc20AdmissionService(
      store.adapter,
      dependencies(),
    );
    await assert.rejects(
      restarted.admit({
        reviewId: lost.reviewId,
        evidenceFingerprint: lost.evidence.evidenceFingerprint,
      }),
      rejectsCode("review-unavailable"),
    );
    first.cancel({ reviewId: lost.reviewId });

    const raced = await first.prepare(prepareInput);
    const request = {
      reviewId: raced.reviewId,
      evidenceFingerprint: raced.evidence.evidenceFingerprint,
    };
    const outcomes = await Promise.allSettled([
      first.admit(request),
      first.admit(request),
    ]);
    assert.equal(
      outcomes.filter((outcome) => outcome.status === "fulfilled").length,
      1,
    );
    const rejected = outcomes.find((outcome) => outcome.status === "rejected");
    assert.ok(rejected?.status === "rejected");
    assert.ok(rejected.reason instanceof CustomErc20AdmissionError);
    assert.equal(rejected.reason.code, "review-unavailable");
    store.raw.close();
  });

  test("rejects reused RPC authority and releases failed preparation capacity", async () => {
    const store = await database();
    const shared = new FakeRpc(chain);
    let randomValue = 0;
    const service = createCustomErc20AdmissionService(store.adapter, {
      createRpc: () => shared,
      randomBytes: async () => bytes(++randomValue),
      nowMs: () => NOW,
    });
    const review = await service.prepare(prepareInput);
    await assert.rejects(
      service.prepare(prepareInput),
      rejectsCode("preparation-failed"),
    );
    service.cancel({ reviewId: review.reviewId });
    store.raw.close();
  });
});
