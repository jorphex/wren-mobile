import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";

import { Transaction, Wallet } from "ethers";
import type { SQLiteDatabase } from "expo-sqlite";

import type {
  TransactionReplacementAttempt,
  TransactionReplacementLineage,
} from "../adapters/sqlite/transactionReplacement";
import { computeRpcConfigFingerprint } from "../adapters/rpc/router";
import { createSecretAccount } from "../domain/account";
import { createEvmChain, type EvmChainConfig } from "../domain/chain";
import { createEip1559Envelope } from "../domain/eip1559Envelope";
import type { RpcPort, RpcReadSession } from "../ports/rpc";
import type { VaultStatus } from "../ports/vault";
import {
  createAdmittedTransactionReplacementRuntime,
  prepareQualifiedTransactionReplacement,
  TransactionReplacementRuntimeError,
} from "./transactionReplacementRuntime.native";

const signer = new Wallet(
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
);
const signerAccount = createSecretAccount({
  type: "private-key",
  address: signer.address,
  vaultId: "ab".repeat(16),
  derivationPath: null,
});
const otherAccount = createSecretAccount({
  type: "private-key",
  address: "0x000000000000000000000000000000000000dEaD",
  vaultId: "cd".repeat(16),
  derivationPath: null,
});
const chain = createEvmChain({
  id: "eip155:1",
  name: "Qualification Ethereum",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcEndpoints: [
    { id: "qualification", url: "https://rpc.example.test", enabled: true },
  ],
  source: "custom",
  enabled: true,
  testnet: true,
});
const configFingerprint = computeRpcConfigFingerprint({
  chainId: chain.id,
  endpoints: chain.rpcEndpoints,
});
const hash = `0x${"11".repeat(32)}`;
const blockHash = `0x${"22".repeat(32)}`;
const original = createEip1559Envelope({
  chainId: chain.id,
  nonce: 7n,
  to: "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045",
  value: 1n,
  data: "0x",
  gasLimit: 21_000n,
  maxFeePerGas: 100n,
  maxPriorityFeePerGas: 10n,
});

const qualificationStatus: VaultStatus = Object.freeze({
  schemaVersion: 8,
  implementation: "foundation-core-canary",
  coreAbiVersion: 1,
  coreSelfTestPassed: true,
  locked: true,
  walletCount: 0,
  qualificationBuild: true,
  canStoreSecrets: true,
  canImportKeystore: true,
  canDeriveSeedAccounts: true,
  canSignPersonalMessage: true,
  canSignEip712V3: true,
  canSignEip712V4: true,
  canSignNativeTransfer: true,
  canEditEip1559Fees: true,
  canSignContractCall: true,
  canTransferErc20: true,
  canRevokeEip7702: true,
  canSignEip1559Replacement: true,
  canSignSweepCall: false,
  canExecuteWalletCalls: false,
  canExecuteEarnWorkflow: false,
});

function lineage(): TransactionReplacementLineage {
  return Object.freeze({
    lineageId: `txrl:${"33".repeat(32)}`,
    originalOperationId: `txop:${"44".repeat(16)}`,
    originalHash: hash,
    chainId: chain.id,
    signerAddress: signerAccount.address,
    signerAccountId: signerAccount.id,
    configFingerprint,
    original,
    originalRawTransaction: original.unsignedSerialized,
    createdAt: 1_700_000_000_000,
  });
}

function unavailableDatabase(): SQLiteDatabase {
  return {
    async execAsync() {
      throw new Error("database access is forbidden");
    },
    async runAsync() {
      throw new Error("database access is forbidden");
    },
    async getFirstAsync() {
      throw new Error("database access is forbidden");
    },
    async getAllAsync() {
      throw new Error("database access is forbidden");
    },
    async withExclusiveTransactionAsync() {
      throw new Error("database access is forbidden");
    },
  } as unknown as SQLiteDatabase;
}

function feeHistory() {
  return {
    oldestBlock: "0x1",
    baseFeePerGas: Array.from({ length: 21 }, () => "0x64"),
    gasUsedRatio: Array.from({ length: 20 }, () => 0.5),
    reward: Array.from({ length: 20 }, () => ["0xa", "0xa"]),
  };
}

function configuredRpc(
  respond: (
    method: string,
    params: readonly unknown[],
  ) => unknown | Promise<unknown>,
  calls: string[],
  configuredChain: EvmChainConfig = chain,
): RpcPort {
  const configuredFingerprint = computeRpcConfigFingerprint({
    chainId: configuredChain.id,
    endpoints: configuredChain.rpcEndpoints,
  });
  const session: RpcReadSession = Object.freeze({
    async request(method: string, params: unknown[] = []) {
      calls.push(method);
      return respond(method, params);
    },
    close() {},
  });
  return Object.freeze({
    getChainId: () => configuredChain.id,
    getConfigFingerprint: () => configuredFingerprint,
    async probe() {
      return [];
    },
    getHealth: () => [],
    getActiveEndpointId: () => "qualification",
    cancelPending() {},
    async openReadSession() {
      return session;
    },
    async request(method: string, params: unknown[] = []) {
      calls.push(method);
      return respond(method, params);
    },
  });
}

function standardResponse(method: string): unknown {
  switch (method) {
    case "eth_chainId":
      return "0x1";
    case "eth_getBlockByNumber":
      return { number: "0x14", hash: blockHash, baseFeePerGas: "0x64" };
    case "eth_getTransactionReceipt":
      return null;
    case "eth_getTransactionCount":
      return "0x7";
    case "eth_getBalance":
      return "0xffffffffffff";
    case "eth_feeHistory":
      return feeHistory();
    case "eth_estimateGas":
      return "0x5208";
    default:
      throw new Error(`unexpected RPC method: ${method}`);
  }
}

interface NativeOverrides {
  readonly reviewReplacement?: (input: unknown) => Promise<unknown>;
  readonly cancelReplacement?: (attemptId: string) => Promise<void>;
}

function runtime(
  input: Readonly<{
    readAuthority?: (call: number) => Readonly<{
      account: typeof signerAccount;
      chain: EvmChainConfig;
    }>;
    readAttempts?: () => Promise<readonly TransactionReplacementAttempt[]>;
    readConfiguredChain?: (
      input: Readonly<{
        chainId: string;
        configFingerprint: string;
      }>,
    ) => Promise<EvmChainConfig>;
    rpc?: RpcPort;
    native?: NativeOverrides;
  }> = {},
) {
  let authorityReads = 0;
  const currentNative = native(input.native);
  return createAdmittedTransactionReplacementRuntime({
    database: unavailableDatabase(),
    native: currentNative,
    nativeAuthority: {} as never,
    createRpc: () => input.rpc ?? configuredRpc(standardResponse, []),
    readCurrentAuthority: async () =>
      input.readAuthority?.(++authorityReads) ??
      Object.freeze({ account: signerAccount, chain }),
    readAttempts: input.readAttempts ?? (async () => []),
    readConfiguredChain: input.readConfiguredChain ?? (async () => chain),
    nowMs: () => 1_700_000_000_100,
    randomBytes: async () => new Uint8Array(16).fill(1),
  });
}

function native(overrides: NativeOverrides = {}) {
  return Object.freeze({
    async getStatus() {
      return qualificationStatus;
    },
    async reviewReplacement(input: unknown): Promise<unknown> {
      return (
        (await overrides.reviewReplacement?.(input)) ?? {
          outcome: "rejected",
          identity: "txra:" + "55".repeat(16),
        }
      );
    },
    async cancelReplacement(attemptId: string) {
      await overrides.cancelReplacement?.(attemptId);
    },
  });
}

function reviewInput(signal?: AbortSignal) {
  return {
    attemptId: `txra:${"55".repeat(16)}`,
    replacementKind: "speed-up" as const,
    semantics: "attempt-only" as const,
    profile: "eip1559-replacement-type2-v1" as const,
    originalHash: hash,
    originalRawTransaction: original.unsignedSerialized,
    signer: {
      id: signerAccount.id,
      type: signerAccount.type,
      address: signerAccount.address,
      vaultId: signerAccount.vaultId,
      derivationPath: signerAccount.derivationPath,
    },
    chain: { id: chain.id, name: chain.name, testnet: chain.testnet },
    replacementUnsignedTransaction: original.unsignedSerialized,
    candidateUnsignedTransactions: [
      { unsignedSerialized: original.unsignedSerialized },
    ],
    additionalFee: { kind: "none" as const },
    intentFingerprint: configFingerprint,
    configFingerprint,
    observedAtMs: 1_700_000_000_000,
    evidenceExpiresAtMs: 1_700_000_030_000,
    ...(signal === undefined ? {} : { signal }),
  };
}

describe("transaction replacement qualification runtime", () => {
  test("only the qualification product runtime reaches the admitted replacement seam", () => {
    const root = new URL("..", import.meta.url).pathname;
    const files = readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && /\.(?:ts|tsx)$/u.test(entry.name))
      .map((entry) => join(entry.parentPath, entry.name))
      .filter((file) => !file.endsWith(".test.ts"));
    const consumers = files.filter((file) =>
      readFileSync(file, "utf8").includes(
        "createAdmittedTransactionReplacementRuntime",
      ),
    );
    assert.deepEqual(consumers.map((file) => file.replace(root, "")).sort(), [
      "application/transactionReplacementProductRuntime.native.ts",
      "application/transactionReplacementRuntime.native.ts",
    ]);
    const product = readFileSync(
      join(root, "application/transactionReplacementProductRuntime.native.ts"),
      "utf8",
    );
    assert.match(product, /WrenVaultModule\.qualificationBuild !== true/u);
    assert.match(product, /status\.qualificationBuild === true/u);
    assert.match(product, /status\.canSignEip1559Replacement === true/u);
    assert.match(product, /isReplacementEnvelopeSupported\(operation\)/u);
    const eligibility = readFileSync(
      join(root, "application/transactionReplacementEligibility.ts"),
      "utf8",
    );
    assert.match(eligibility, /"eip155:1"/u);
    assert.match(eligibility, /"eip155:11155111"/u);
    assert.match(eligibility, /"eip155:8453"/u);
    const viewStart = product.indexOf(
      "export async function readTransactionReplacementProductView",
    );
    const viewGate = product.indexOf(
      "if (WrenVaultModule.qualificationBuild !== true)",
      viewStart,
    );
    const viewDatabaseRead = product.indexOf(
      "readTransactionOperation(database, operationId)",
      viewStart,
    );
    assert.ok(viewStart >= 0 && viewGate > viewStart);
    assert.ok(viewDatabaseRead > viewGate);
    assert.match(
      product,
      /discardRecoveredTransactionReplacementProduct[\s\S]*WrenVaultModule\.qualificationBuild !== true/u,
    );
  });

  test("literal ordinary-build gate returns before any database/native access", async () => {
    const result = await prepareQualifiedTransactionReplacement(
      unavailableDatabase(),
      {
        originalOperationId: lineage().originalOperationId,
        replacementKind: "speed-up",
      },
    );
    assert.deepEqual(result, {
      outcome: "unavailable",
      reason: "replacement-unavailable",
    });
  });

  test("fails closed on account/config drift before configured RPC is used", async () => {
    const calls: string[] = [];
    const rpc = configuredRpc(standardResponse, calls);
    const accountDrift = runtime({
      readAuthority: () => Object.freeze({ account: otherAccount, chain }),
      rpc,
    });
    await assert.rejects(
      accountDrift.authority.readReplacementAuthority({
        signerAccountId: lineage().signerAccountId,
        signerAddress: lineage().signerAddress,
        chainId: lineage().chainId,
      }),
      (error) =>
        error instanceof TransactionReplacementRuntimeError &&
        error.code === "authority-changed",
    );
    const changedChain = createEvmChain({
      ...chain,
      rpcEndpoints: [
        { id: "changed", url: "https://changed.example.test", enabled: true },
      ],
    });
    const configDrift = runtime({
      readAuthority: () =>
        Object.freeze({ account: signerAccount, chain: changedChain }),
      rpc,
    });
    await assert.rejects(
      configDrift.preflight.observeReplacement({
        replacementKind: "speed-up",
        lineage: lineage(),
      }),
      (error) =>
        error instanceof TransactionReplacementRuntimeError &&
        error.code === "authority-changed",
    );
    assert.deepEqual(calls, []);
  });

  test("uses only local candidates, validates malformed RPC, and estimates exact Speed Up payload", async () => {
    const candidate = createEip1559Envelope({
      chainId: original.chainId,
      nonce: original.nonce,
      to: original.to,
      value: original.value,
      data: original.data,
      gasLimit: original.gasLimit,
      maxFeePerGas: 120n,
      maxPriorityFeePerGas: 12n,
    });
    const localAttempt = {
      attemptId: `txra:${"66".repeat(16)}`,
      state: "signed",
      replacement: candidate,
    } as TransactionReplacementAttempt;
    const calls: string[] = [];
    let estimate: unknown;
    const port = runtime({
      readAttempts: async () => [localAttempt],
      rpc: configuredRpc((method, params) => {
        if (method === "eth_estimateGas") estimate = params[0];
        return standardResponse(method);
      }, calls),
    });
    const evidence = (await port.preflight.observeReplacement({
      replacementKind: "speed-up",
      lineage: lineage(),
      excludingAttemptId: localAttempt.attemptId,
    })) as { readonly liveSameNonce: readonly unknown[] };
    assert.equal(evidence.liveSameNonce.length, 2);
    assert.ok(!calls.includes("eth_getTransactionByHash"));
    assert.deepEqual(estimate, {
      from: signerAccount.address,
      to: original.to,
      value: "0x1",
      data: "0x",
      nonce: "0x7",
      gas: "0x5208",
      type: "0x2",
      // The signed local child is present in live evidence, but excluding its
      // exact attempt leaves the parent-only external priority floor (11).
      // The configured market base-fee floor still controls max fee (137).
      maxFeePerGas: "0x89",
      maxPriorityFeePerGas: "0xb",
      accessList: [],
    });

    let cancellationEstimate: unknown;
    const cancellation = runtime({
      rpc: configuredRpc((method, params) => {
        if (method === "eth_estimateGas") cancellationEstimate = params[0];
        return standardResponse(method);
      }, []),
    });
    await cancellation.preflight.observeReplacement({
      replacementKind: "cancel",
      lineage: lineage(),
    });
    assert.deepEqual(cancellationEstimate, {
      from: signerAccount.address,
      to: signerAccount.address,
      value: "0x0",
      data: "0x",
      nonce: "0x7",
      type: "0x2",
      maxFeePerGas: "0x89",
      maxPriorityFeePerGas: "0xb",
      accessList: [],
    });

    const malformed = runtime({
      rpc: configuredRpc(
        (method) => (method === "eth_chainId" ? "1" : standardResponse(method)),
        [],
      ),
    });
    await assert.rejects(
      malformed.preflight.observeReplacement({
        replacementKind: "speed-up",
        lineage: lineage(),
      }),
      (error) =>
        error instanceof TransactionReplacementRuntimeError &&
        error.code === "rpc-invalid",
    );

    const failedEstimate = runtime({
      rpc: configuredRpc(
        (method) =>
          method === "eth_estimateGas" ? "0x5209" : standardResponse(method),
        [],
      ),
    });
    await assert.rejects(
      failedEstimate.preflight.observeReplacement({
        replacementKind: "speed-up",
        lineage: lineage(),
      }),
      (error) =>
        error instanceof TransactionReplacementRuntimeError &&
        error.code === "rpc-invalid",
    );
  });

  test("anchors exact Base L1 fees for the original and replacement bytes", async () => {
    const baseChain = createEvmChain({
      id: "eip155:8453",
      name: "Base",
      nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
      rpcEndpoints: [
        { id: "base", url: "https://base.example.test", enabled: true },
      ],
      source: "custom",
      enabled: true,
      testnet: false,
    });
    const baseFingerprint = computeRpcConfigFingerprint({
      chainId: baseChain.id,
      endpoints: baseChain.rpcEndpoints,
    });
    const baseOriginal = createEip1559Envelope({
      chainId: baseChain.id,
      nonce: 7n,
      to: original.to,
      value: 1n,
      data: "0x",
      gasLimit: 21_000n,
      maxFeePerGas: 100n,
      maxPriorityFeePerGas: 10n,
    });
    const baseLineage: TransactionReplacementLineage = Object.freeze({
      ...lineage(),
      chainId: baseChain.id,
      configFingerprint: baseFingerprint,
      original: baseOriginal,
      originalRawTransaction: baseOriginal.unsignedSerialized,
    });
    const calls: string[] = [];
    const rpc = configuredRpc(
      (method, params) => {
        if (method === "eth_chainId") return "0x2105";
        if (method === "eth_call") {
          const call = params[0] as {
            readonly to?: unknown;
            readonly data?: unknown;
          };
          const block = params[1] as {
            readonly blockHash?: unknown;
            readonly requireCanonical?: unknown;
          };
          assert.equal(call.to, "0x420000000000000000000000000000000000000F");
          assert.match(String(call.data), /^0x49948e0e/u);
          assert.deepEqual(block, { blockHash, requireCanonical: true });
          return `0x${"0".repeat(63)}7`;
        }
        if (method === "eth_getBlockByNumber")
          return { number: "0x14", hash: blockHash, baseFeePerGas: "0x64" };
        if (method === "eth_getTransactionReceipt") return null;
        if (method === "eth_getTransactionCount") return "0x7";
        if (method === "eth_getBalance") return "0xffffffffffff";
        if (method === "eth_feeHistory") return feeHistory();
        if (method === "eth_estimateGas") return "0x5208";
        throw new Error(`unexpected RPC method: ${method}`);
      },
      calls,
      baseChain,
    );
    const port = runtime({
      rpc,
      readAuthority: () =>
        Object.freeze({ account: signerAccount, chain: baseChain }),
    });
    const evidence = (await port.preflight.observeReplacement({
      replacementKind: "speed-up",
      lineage: baseLineage,
    })) as {
      readonly additionalFee: {
        readonly kind: string;
        readonly candidates: readonly { readonly l1Fee: bigint }[];
        readonly replacement: { readonly l1Fee: bigint };
      };
    };
    assert.equal(evidence.additionalFee.kind, "op-stack-l1-fee");
    assert.deepEqual(
      evidence.additionalFee.candidates.map((candidate) => candidate.l1Fee),
      [7n],
    );
    assert.equal(evidence.additionalFee.replacement.l1Fee, 7n);
    const cancellation = (await port.preflight.observeReplacement({
      replacementKind: "cancel",
      lineage: baseLineage,
    })) as {
      readonly additionalFee: {
        readonly kind: string;
        readonly replacement: {
          readonly unsignedTransaction: string;
          readonly l1Fee: bigint;
        };
      };
    };
    const cancellationTransaction = Transaction.from(
      cancellation.additionalFee.replacement.unsignedTransaction,
    );
    assert.equal(cancellation.additionalFee.kind, "op-stack-l1-fee");
    assert.equal(cancellation.additionalFee.replacement.l1Fee, 7n);
    assert.equal(cancellationTransaction.to, signerAccount.address);
    assert.equal(cancellationTransaction.value, 0n);
    assert.equal(cancellationTransaction.data, "0x");
    assert.equal(calls.filter((method) => method === "eth_call").length, 4);

    const malformedFee = runtime({
      rpc: configuredRpc(
        (method) => {
          if (method === "eth_chainId") return "0x2105";
          if (method === "eth_getBlockByNumber")
            return {
              number: "0x14",
              hash: blockHash,
              baseFeePerGas: "0x64",
            };
          if (method === "eth_getTransactionReceipt") return null;
          if (method === "eth_getTransactionCount") return "0x7";
          if (method === "eth_getBalance") return "0xffffffffffff";
          if (method === "eth_feeHistory") return feeHistory();
          if (method === "eth_estimateGas") return "0x5208";
          if (method === "eth_call") return "0x7";
          throw new Error(`unexpected RPC method: ${method}`);
        },
        [],
        baseChain,
      ),
      readAuthority: () =>
        Object.freeze({ account: signerAccount, chain: baseChain }),
    });
    await assert.rejects(
      malformedFee.preflight.observeReplacement({
        replacementKind: "speed-up",
        lineage: baseLineage,
      }),
      (error) =>
        error instanceof TransactionReplacementRuntimeError &&
        error.code === "rpc-invalid",
    );
  });

  test("cancels the exact native review and fences a late signed result", async () => {
    let release!: (value: unknown) => void;
    const delayed = new Promise<unknown>((resolve) => {
      release = resolve;
    });
    const cancellations: string[] = [];
    const port = runtime({
      native: {
        reviewReplacement: async () => delayed,
        cancelReplacement: async (attemptId) => {
          cancellations.push(attemptId);
        },
      },
    });
    const controller = new AbortController();
    const pending = port.nativeReview.reviewReplacement(
      reviewInput(controller.signal),
    );
    controller.abort();
    await assert.rejects(
      pending,
      (error) =>
        error instanceof TransactionReplacementRuntimeError &&
        error.code === "cancelled",
    );
    assert.deepEqual(cancellations, [`txra:${"55".repeat(16)}`]);
    release({
      outcome: "signed",
      identity: `txra:${"55".repeat(16)}`,
      rawTransaction: original.unsignedSerialized,
      broadcastable: false,
    });
    await Promise.resolve();
  });

  test("requires double configured-RPC receipt and canonical block evidence for status zero", async () => {
    const calls: string[] = [];
    const receipt = {
      transactionHash: hash,
      blockHash,
      blockNumber: "0x14",
      status: "0x0",
    };
    const port = runtime({
      rpc: configuredRpc((method, params) => {
        if (method === "eth_getTransactionReceipt")
          return params[0] === hash ? receipt : null;
        if (method === "eth_getBlockByNumber")
          return { number: receipt.blockNumber, hash: receipt.blockHash };
        throw new Error(`unexpected RPC method: ${method}`);
      }, calls),
    });
    const evidence = await port.receipt.getReplacementReceipt({
      chainId: chain.id,
      configFingerprint,
      replacementTransactionHash: hash,
      originalTransactionHash: `0x${"44".repeat(32)}`,
    });
    assert.equal(evidence.firstReplacementReceipt?.status, 0);
    assert.equal(evidence.finalReplacementReceipt?.status, 0);
  });

  test("keeps reorged, mixed, or malformed-safe receipt observations pending", async () => {
    const parentHash = `0x${"44".repeat(32)}`;
    const receipt = (transactionHash: string, hashValue = blockHash) => ({
      transactionHash,
      blockHash: hashValue,
      blockNumber: "0x14",
      status: "0x1",
    });
    let reads = 0;
    const port = runtime({
      rpc: configuredRpc((method, params) => {
        if (method === "eth_getTransactionReceipt") {
          reads += 1;
          // First pass shows the child, final pass shows the parent: neither
          // may settle a nonce race without matching double evidence.
          if (reads <= 2) return params[0] === hash ? receipt(hash) : null;
          return params[0] === parentHash ? receipt(parentHash) : null;
        }
        if (method === "eth_getBlockByNumber") {
          if (params[0] === "safe") return { number: "0x14", hash: blockHash };
          return { number: "0x14", hash: blockHash };
        }
        throw new Error(`unexpected RPC method: ${method}`);
      }, []),
    });
    const mixed = await port.receipt.getReplacementReceipt({
      chainId: chain.id,
      configFingerprint,
      replacementTransactionHash: hash,
      originalTransactionHash: parentHash,
    });
    assert.equal(mixed.firstReplacementReceipt?.transactionHash, hash);
    assert.equal(mixed.finalOriginalReceipt?.transactionHash, parentHash);

    const malformedSafe = runtime({
      rpc: configuredRpc((method, params) => {
        if (method === "eth_getTransactionReceipt")
          return params[0] === hash ? receipt(hash) : null;
        if (method === "eth_getBlockByNumber")
          return { number: "invalid", hash: blockHash };
        throw new Error(`unexpected RPC method: ${method}`);
      }, []),
    });
    const pending = await malformedSafe.receipt.getReplacementReceipt({
      chainId: chain.id,
      configFingerprint,
      replacementTransactionHash: hash,
      originalTransactionHash: parentHash,
    });
    assert.equal(pending.firstReplacementReceipt, null);
    assert.equal(pending.finalReplacementReceipt, null);
  });

  test("recovers through the lineage-configured enabled chain, never UI selection", async () => {
    const receipt = {
      transactionHash: hash,
      blockHash,
      blockNumber: "0x14",
      status: "0x1",
    };
    let configuredReads = 0;
    const port = runtime({
      readConfiguredChain: async (input) => {
        configuredReads += 1;
        assert.deepEqual(input, { chainId: chain.id, configFingerprint });
        // This is intentionally not a selected-chain read: the lineage's
        // independently enabled configured chain remains recoverable.
        return chain;
      },
      rpc: configuredRpc((method, params) => {
        if (method === "eth_getTransactionReceipt")
          return params[0] === hash ? receipt : null;
        if (method === "eth_getBlockByNumber")
          return { number: "0x14", hash: blockHash };
        throw new Error(`unexpected RPC method: ${method}`);
      }, []),
    });
    const evidence = await port.receipt.getReplacementReceipt({
      chainId: chain.id,
      configFingerprint,
      replacementTransactionHash: hash,
      originalTransactionHash: `0x${"44".repeat(32)}`,
    });
    assert.equal(evidence.finalReplacementReceipt?.transactionHash, hash);
    assert.equal(configuredReads, 2);

    const disabled = createEvmChain({ ...chain, enabled: false });
    const blocked = runtime({
      readConfiguredChain: async () => disabled,
      rpc: configuredRpc(standardResponse, []),
    });
    await assert.rejects(
      blocked.receipt.getReplacementReceipt({
        chainId: chain.id,
        configFingerprint,
        replacementTransactionHash: hash,
        originalTransactionHash: `0x${"44".repeat(32)}`,
      }),
      (error) =>
        error instanceof TransactionReplacementRuntimeError &&
        error.code === "authority-changed",
    );
  });
});
