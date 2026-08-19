import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import { AbiCoder } from "ethers";

import { computeRpcConfigFingerprint } from "../adapters/rpc/router";
import { DEFAULT_EVM_CHAINS } from "../domain/chain";
import type { RpcEndpointHealth, RpcPort, RpcReadSession } from "../ports/rpc";
import {
  CUSTOM_ERC20_METADATA_LIMITS,
  CustomErc20MetadataError,
  observeCustomErc20Metadata,
  type CustomErc20MetadataOptions,
} from "./customErc20Metadata";

const chain = DEFAULT_EVM_CHAINS[0]!;
const contractAddress = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const blockHash = `0x${"11".repeat(32)}`;
const otherBlockHash = `0x${"22".repeat(32)}`;
const expectedFingerprint = computeRpcConfigFingerprint({
  chainId: chain.id,
  endpoints: chain.rpcEndpoints,
});

type Reply = (
  method: string,
  params: unknown,
  call: number,
) => Promise<unknown> | unknown;

class FakeRpc implements RpcPort {
  readonly calls: { readonly method: string; readonly params: unknown }[] = [];
  allowedMethods: readonly string[] | null = null;
  openCalls = 0;
  closeCalls = 0;
  cancelCalls = 0;
  chainId = chain.id;
  configFingerprint = expectedFingerprint;
  opening: (() => Promise<RpcReadSession>) | undefined;

  constructor(
    private readonly reply: Reply,
    private readonly cleanupThrows = false,
  ) {}

  getChainId(): string {
    return this.chainId;
  }
  getConfigFingerprint(): string {
    return this.configFingerprint;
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
  cancelPending(): void {
    this.cancelCalls += 1;
    if (this.cleanupThrows) throw new Error("cancel detail");
  }
  openReadSession(allowedMethods: readonly string[]): Promise<RpcReadSession> {
    this.openCalls += 1;
    this.allowedMethods = Object.freeze([...allowedMethods]);
    if (this.opening) return this.opening();
    return Promise.resolve(this.session());
  }
  request(): Promise<unknown> {
    throw new Error("unpinned request must not be used");
  }

  session(): RpcReadSession {
    return {
      request: async (method, params) => {
        const call = this.calls.length;
        this.calls.push({ method, params });
        return this.reply(method, params, call);
      },
      close: () => {
        this.closeCalls += 1;
        if (this.cleanupThrows) throw new Error("close detail");
      },
    };
  }
}

function block(number = "0x10", hash = blockHash) {
  return { number, hash, transactions: [] };
}

function abiString(value: string): string {
  return AbiCoder.defaultAbiCoder().encode(["string"], [value]);
}

function abiWord(value: bigint): string {
  return `0x${value.toString(16).padStart(64, "0")}`;
}

function successfulReply(
  overrides: Partial<Record<number, unknown>> = {},
): Reply {
  return (method, _params, call) => {
    if (Object.hasOwn(overrides, call)) return overrides[call];
    if (call === 0 && method === "eth_getBlockByNumber") return block();
    if (call === 1 && method === "eth_getCode") return "0x6000";
    if (call === 2 && method === "eth_call") return abiString("USD Coin");
    if (call === 3 && method === "eth_call") return abiString("USDC");
    if (call === 4 && method === "eth_call") return abiWord(6n);
    if (call === 5 && method === "eth_call") return abiWord(1_000_000n);
    if (call === 6 && method === "eth_getBlockByNumber") return block();
    if (call === 7 && method === "eth_chainId") return "0x1";
    throw new Error("unexpected request");
  };
}

function assertObservationError(code: CustomErc20MetadataError["code"]) {
  return (error: unknown) => {
    assert.ok(error instanceof CustomErc20MetadataError);
    assert.equal(error.code, code);
    return true;
  };
}

describe("dormant custom ERC-20 metadata observation", () => {
  test("runs one exact pinned group and returns frozen non-authorizing evidence", async () => {
    const rpc = new FakeRpc(successfulReply());
    const result = await observeCustomErc20Metadata(
      rpc,
      chain,
      contractAddress,
      { nowMs: () => 1_700_000_000_000 },
    );

    assert.deepEqual(rpc.allowedMethods, [
      "eth_getBlockByNumber",
      "eth_getCode",
      "eth_call",
      "eth_chainId",
    ]);
    const blockReference = { blockHash, requireCanonical: true };
    assert.deepEqual(rpc.calls, [
      { method: "eth_getBlockByNumber", params: ["latest", false] },
      { method: "eth_getCode", params: [contractAddress, blockReference] },
      {
        method: "eth_call",
        params: [{ to: contractAddress, data: "0x06fdde03" }, blockReference],
      },
      {
        method: "eth_call",
        params: [{ to: contractAddress, data: "0x95d89b41" }, blockReference],
      },
      {
        method: "eth_call",
        params: [{ to: contractAddress, data: "0x313ce567" }, blockReference],
      },
      {
        method: "eth_call",
        params: [{ to: contractAddress, data: "0x18160ddd" }, blockReference],
      },
      { method: "eth_getBlockByNumber", params: ["0x10", false] },
      { method: "eth_chainId", params: [] },
    ]);
    assert.equal(result.confirmable, false);
    assert.equal(result.metadataTrust, "local-unverified");
    assert.equal(result.source, "configured-rpc-observation");
    assert.equal(result.definition.contractAddress, contractAddress);
    assert.equal(result.definition.name, "USD Coin");
    assert.equal(result.definition.symbol, "USDC");
    assert.equal(result.definition.decimals, 6);
    assert.equal(result.totalSupplyBaseUnits, 1_000_000n);
    assert.equal(result.configFingerprint, expectedFingerprint);
    assert.deepEqual(result.anchor, { number: 16n, hash: blockHash });
    assert.equal(result.observedAtMs, 1_700_000_000_000);
    assert.equal(Object.isFrozen(result), true);
    assert.equal(Object.isFrozen(result.definition), true);
    assert.equal(Object.isFrozen(result.anchor), true);
    assert.equal("accountAddress" in result, false);
    assert.equal(rpc.closeCalls, 1);
    assert.equal(rpc.cancelCalls, 0);
  });

  test("accepts exact text and code caps", async () => {
    const name = "🪶".repeat(CUSTOM_ERC20_METADATA_LIMITS.nameCodePoints);
    const symbol = "Ξ".repeat(CUSTOM_ERC20_METADATA_LIMITS.symbolCodePoints);
    const rpc = new FakeRpc(
      successfulReply({
        1: `0x${"00".repeat(CUSTOM_ERC20_METADATA_LIMITS.contractCodeBytes)}`,
        2: abiString(name),
        3: abiString(symbol),
      }),
    );
    const result = await observeCustomErc20Metadata(
      rpc,
      chain,
      contractAddress,
    );
    assert.equal(result.definition.name, name);
    assert.equal(result.definition.symbol, symbol);
  });

  test("rejects invalid chain and address inputs before I/O", async () => {
    for (const [candidateChain, candidateAddress] of [
      [{ ...chain, enabled: false }, contractAddress],
      [{ ...chain, extra: true }, contractAddress],
      [chain, contractAddress.toLowerCase()],
      [chain, "0x0000000000000000000000000000000000000000"],
    ] as const) {
      const rpc = new FakeRpc(successfulReply());
      await assert.rejects(
        () =>
          observeCustomErc20Metadata(
            rpc,
            candidateChain as typeof chain,
            candidateAddress,
          ),
        assertObservationError("invalid-request"),
      );
      assert.equal(rpc.openCalls, 0);
      assert.equal(rpc.cancelCalls, 0);
    }
  });

  test("descriptor-captures exact options once without invoking Proxy gets", async () => {
    const rpc = new FakeRpc(successfulReply());
    const options = new Proxy(
      { nowMs: () => 1_234 },
      {
        get() {
          throw new Error("ordinary option reads are forbidden");
        },
      },
    );
    const result = await observeCustomErc20Metadata(
      rpc,
      chain,
      contractAddress,
      options,
    );
    assert.equal(result.observedAtMs, 1_234);
    assert.equal(rpc.openCalls, 1);
  });

  test("rejects option accessors and embellishments before I/O", async () => {
    let changingGetterCalls = 0;
    const changingGetter = {} as Record<string, unknown>;
    Object.defineProperty(changingGetter, "nowMs", {
      enumerable: true,
      get() {
        changingGetterCalls += 1;
        return changingGetterCalls === 1 ? () => 1 : () => 2;
      },
    });
    const throwingGetter = {} as Record<string, unknown>;
    Object.defineProperty(throwingGetter, "signal", {
      enumerable: true,
      get() {
        throw new Error("option getter must not run");
      },
    });
    const embellished = Object.assign(Object.create(null), {
      nowMs: () => 1,
      extra: true,
    });
    const symbolled = Object.assign(Object.create(null), {
      nowMs: () => 1,
      [Symbol("hidden")]: true,
    });

    for (const candidate of [
      changingGetter,
      throwingGetter,
      embellished,
      symbolled,
    ]) {
      const rpc = new FakeRpc(successfulReply());
      await assert.rejects(
        () =>
          observeCustomErc20Metadata(
            rpc,
            chain,
            contractAddress,
            candidate as CustomErc20MetadataOptions,
          ),
        assertObservationError("invalid-request"),
      );
      assert.equal(rpc.openCalls, 0);
      assert.equal(rpc.cancelCalls, 0);
    }
    assert.equal(changingGetterCalls, 0);
  });

  test("classifies malformed option types before I/O", async () => {
    const cases: readonly [unknown, CustomErc20MetadataError["code"]][] = [
      [{ nowMs: 1 }, "invalid-clock"],
      [{ nowMs: undefined }, "invalid-clock"],
      [{ signal: undefined }, "invalid-request"],
      [{ signal: {} }, "invalid-request"],
      [null, "invalid-request"],
      [[], "invalid-request"],
    ];
    for (const [candidate, code] of cases) {
      const rpc = new FakeRpc(successfulReply());
      await assert.rejects(
        () =>
          observeCustomErc20Metadata(
            rpc,
            chain,
            contractAddress,
            candidate as CustomErc20MetadataOptions,
          ),
        assertObservationError(code),
      );
      assert.equal(rpc.openCalls, 0);
      assert.equal(rpc.cancelCalls, 0);
    }
  });

  test("rejects stale initial and final port provenance", async () => {
    const initial = new FakeRpc(successfulReply());
    initial.chainId = "eip155:10";
    await assert.rejects(
      () => observeCustomErc20Metadata(initial, chain, contractAddress),
      assertObservationError("network-changed"),
    );
    assert.equal(initial.openCalls, 0);
    assert.equal(initial.cancelCalls, 0);

    const final = new FakeRpc((method, params, call) => {
      const value = successfulReply()(method, params, call);
      if (call === 7) final.configFingerprint = `0x${"99".repeat(32)}`;
      return value;
    });
    await assert.rejects(
      () => observeCustomErc20Metadata(final, chain, contractAddress),
      assertObservationError("network-changed"),
    );
    assert.equal(final.closeCalls, 1);
    assert.equal(final.cancelCalls, 0);
  });

  test("rejects oversized code and malformed standard ABI metadata", async () => {
    const invalidUtf8 = `0x${"20".padStart(64, "0")}${"1".padStart(64, "0")}ff${"00".repeat(31)}`;
    const nonzeroPadding = `${abiString("A").slice(0, -2)}01`;
    const malformed: Partial<Record<number, unknown>>[] = [
      {
        1: `0x${"00".repeat(CUSTOM_ERC20_METADATA_LIMITS.contractCodeBytes + 1)}`,
      },
      { 1: "0x60FF" },
      { 1: "0x" },
      { 2: abiWord(1n) },
      { 2: invalidUtf8 },
      { 2: nonzeroPadding },
      { 2: abiString(" USD Coin") },
      { 3: abiString("x".repeat(33)) },
      { 4: abiWord(256n) },
      { 4: "0x06" },
      { 5: `0x${"ff".repeat(31)}` },
    ];
    for (const override of malformed) {
      const rpc = new FakeRpc(successfulReply(override));
      await assert.rejects(
        () => observeCustomErc20Metadata(rpc, chain, contractAddress),
        assertObservationError("rpc-failed"),
      );
      assert.equal(rpc.closeCalls, 1);
      assert.equal(rpc.cancelCalls, 0);
      assert.equal(
        rpc.calls.some((call) => call.method === "eth_chainId"),
        false,
      );
    }
  });

  test("fails closed on anchor or same-session chain changes", async () => {
    const changedAnchor = new FakeRpc(
      successfulReply({ 6: block("0x10", otherBlockHash) }),
    );
    await assert.rejects(
      () => observeCustomErc20Metadata(changedAnchor, chain, contractAddress),
      assertObservationError("anchor-changed"),
    );

    const changedChain = new FakeRpc(successfulReply({ 7: "0x2" }));
    await assert.rejects(
      () => observeCustomErc20Metadata(changedChain, chain, contractAddress),
      assertObservationError("network-changed"),
    );
  });

  test("caller abort closes only its owned session and bounds a stalled group", async () => {
    const controller = new AbortController();
    const stalled = new Promise<never>(() => {});
    const rpc = new FakeRpc((method, params, call) => {
      if (call === 2) return stalled;
      return successfulReply()(method, params, call);
    });
    const reading = observeCustomErc20Metadata(rpc, chain, contractAddress, {
      signal: controller.signal,
    });
    while (rpc.calls.length < 6) await Promise.resolve();
    controller.abort();

    await assert.rejects(reading, assertObservationError("cancelled"));
    assert.equal(rpc.closeCalls >= 1, true);
    assert.equal(rpc.cancelCalls, 0);
  });

  test("caller abort during session acquisition uses router-wide cancellation", async () => {
    const controller = new AbortController();
    let resolveOpening: ((session: RpcReadSession) => void) | undefined;
    const rpc = new FakeRpc(successfulReply());
    rpc.opening = () =>
      new Promise<RpcReadSession>((resolve) => {
        resolveOpening = resolve;
      });
    const reading = observeCustomErc20Metadata(rpc, chain, contractAddress, {
      signal: controller.signal,
    });
    while (rpc.openCalls === 0) await Promise.resolve();
    controller.abort();
    await assert.rejects(reading, assertObservationError("cancelled"));
    assert.equal(rpc.cancelCalls, 1);

    resolveOpening?.(rpc.session());
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(rpc.closeCalls, 1);
  });

  test("removes its abort listener without a late unhandled rejection", async () => {
    const controller = new AbortController();
    const rpc = new FakeRpc(successfulReply());
    await observeCustomErc20Metadata(rpc, chain, contractAddress, {
      signal: controller.signal,
    });

    let unhandled: unknown;
    const onUnhandled = (reason: unknown) => {
      unhandled = reason;
    };
    process.once("unhandledRejection", onUnhandled);
    controller.abort();
    await new Promise<void>((resolve) => setImmediate(resolve));
    process.removeListener("unhandledRejection", onUnhandled);
    assert.equal(unhandled, undefined);
    assert.equal(rpc.closeCalls, 1);
    assert.equal(rpc.cancelCalls, 0);
  });

  test("documents and enforces the sole router-wide cancellation path", () => {
    const source = readFileSync(
      fileURLToPath(new URL("./customErc20Metadata.ts", import.meta.url)),
      "utf8",
    );
    assert.match(source, /freshly acquired and exclusive/);
    assert.match(source, /else if \(openingSession\) safeCancel\(rpc\);/);
    assert.equal(source.match(/safeCancel\(rpc\);/g)?.length, 1);
  });

  test("coarsens transport and clock failures and cleanup never masks them", async () => {
    const transport = new FakeRpc(() => {
      throw new Error("https://secret.example/rpc");
    }, true);
    let failure: unknown;
    try {
      await observeCustomErc20Metadata(transport, chain, contractAddress);
    } catch (error) {
      failure = error;
    }
    assert.ok(failure instanceof CustomErc20MetadataError);
    assert.equal(failure.code, "rpc-failed");
    assert.equal(String(failure).includes("secret.example"), false);
    assert.equal(String(failure).includes("close detail"), false);
    assert.equal(transport.cancelCalls, 0);

    const clock = new FakeRpc(successfulReply());
    await assert.rejects(
      () =>
        observeCustomErc20Metadata(clock, chain, contractAddress, {
          nowMs: () => Number.MAX_SAFE_INTEGER,
        }),
      assertObservationError("invalid-clock"),
    );
    assert.equal(clock.closeCalls, 1);
    assert.equal(clock.cancelCalls, 0);
  });
});
