import assert from "node:assert/strict";
import test from "node:test";
import type { SQLiteDatabase } from "expo-sqlite";

import { createSecretAccount } from "../domain/account";
import { createEvmChain } from "../domain/chain";
import {
  createPendingWalletCallStatus,
  walletCallStatusResult,
} from "../domain/walletCallStatus";
import type { SessionGrant } from "../domain/walletConnect";
import type { RpcPort } from "../ports/rpc";
import type { NativeTransferSigningFlowPort } from "../ports/vault";
import type { WalletCallNativeFlowPort } from "../domain/walletCallNative";
import type {
  WalletCallExecutionRequest,
  WalletCallExecutionRuntime,
} from "./walletCallExecution";
import {
  createWalletCallQualifiedRuntimeDependencies,
  executeQualifiedWalletCallsWithNativeSession,
  type WalletCallQualifiedRuntimeDependencies,
} from "./walletCallQualifiedRuntime.native";

const account = createSecretAccount({
  type: "private-key",
  address: "0x1111111111111111111111111111111111111111",
  vaultId: "0123456789abcdef0123456789abcdef",
  derivationPath: null,
});
const recipient = "0x2222222222222222222222222222222222222222";
const chain = createEvmChain({
  id: "eip155:1",
  name: "Mainnet",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcEndpoints: [{ id: "main", url: "https://rpc.example", enabled: true }],
  source: "builtin",
  enabled: true,
  testnet: false,
});

function rpc(): RpcPort {
  return {
    getChainId: () => chain.id,
    getConfigFingerprint: () => "0x" + "ab".repeat(32),
    probe: async () => [],
    getHealth: () => [],
    getActiveEndpointId: () => "main",
    cancelPending: () => undefined,
    openReadSession: async () => ({
      request: async () => undefined,
      close: () => undefined,
    }),
    request: async () => undefined,
  };
}

function request(
  calls: readonly Record<string, unknown>[],
): WalletCallExecutionRequest {
  return {
    topic: "a".repeat(64),
    id: 7,
    chainId: chain.id,
    method: "wallet_sendCalls",
    expiresAt: 1_050,
    params: [
      { version: "2.0.0", chainId: "0x1", atomicRequired: false, calls },
    ],
  };
}

function runtime(): WalletCallExecutionRuntime {
  const grant: SessionGrant = {
    topic: "a".repeat(64),
    expiresAt: 1_100,
    chains: [chain.id],
    accounts: [`${chain.id}:${account.address}`],
    methods: ["wallet_sendCalls"],
    chainApprovals: [
      {
        chainId: chain.id,
        accounts: [`${chain.id}:${account.address}`],
        methods: ["wallet_sendCalls"],
      },
    ],
  };
  return {
    grant,
    account,
    requester: { label: "Example", url: "https://example.test" },
  };
}

function statusStore(callCount: number) {
  const record = createPendingWalletCallStatus(
    {
      topic: "a".repeat(64),
      account: account.address,
      chainId: chain.id,
      authorityExpiresAt: 1_100,
    },
    "bundle-1",
    callCount,
    1_000,
  );
  return {
    admit: async () => ({
      state: "admitted" as const,
      status: walletCallStatusResult(record),
    }),
    settle: async () => ({
      state: "updated" as const,
      status: walletCallStatusResult(record),
    }),
  };
}

function dependencies(
  calls: readonly Record<string, unknown>[],
  native: WalletCallNativeFlowPort,
  overrides: Partial<WalletCallQualifiedRuntimeDependencies> = {},
): WalletCallQualifiedRuntimeDependencies {
  return {
    database: {} as SQLiteDatabase,
    nowSeconds: () => 1_000,
    nowMs: () => 1_000_000,
    randomBytes: async (length) => new Uint8Array(length),
    readRuntime: () => runtime(),
    statusStore: statusStore(calls.length),
    readSelectedAuthority: () => ({ account, chain }),
    createRpc: () => rpc(),
    walletCallNative: native,
    associatePreparedCall: async () => true,
    submitPreparedCall: async () => ({ outcome: "submitted" as const }),
    executeNativeTransfer: (async (
      _database: SQLiteDatabase,
      _rpc: RpcPort,
      signingFlow: NativeTransferSigningFlowPort,
    ) => {
      await signingFlow.nativeTransfer({ kind: "nativeTransfer" } as never);
      return {
        outcome: "signed",
        operationId: "txop:11111111111111111111111111111111",
      } as never;
    }) as unknown as NonNullable<
      WalletCallQualifiedRuntimeDependencies["executeNativeTransfer"]
    >,
    executeContractCall: (async () => ({
      outcome: "signed",
      operationId: "txop:22222222222222222222222222222222",
    })) as unknown as NonNullable<
      WalletCallQualifiedRuntimeDependencies["executeContractCall"]
    >,
    ...overrides,
  } as WalletCallQualifiedRuntimeDependencies;
}

test("opens one review session, uses signNext, associates, submits, and closes", async () => {
  const reviewed: unknown[] = [];
  const signed: unknown[] = [];
  let cancelled = 0;
  const native: WalletCallNativeFlowPort = {
    reviewWalletCallBundle: async (input) => {
      reviewed.push(input);
      return {
        outcome: "approved",
        identity: input.identity,
        sessionId: "wcs:11111111111111111111111111111111",
      };
    },
    signNextWalletCall: async (input) => {
      signed.push(input);
      return {
        outcome: "signed",
        operationId: "txop:11111111111111111111111111111111",
      } as never;
    },
    cancelWalletCallSession: async () => {
      cancelled += 1;
    },
  };
  const calls = [{ to: recipient, value: "0x1", data: "0x" }];
  const result = await executeQualifiedWalletCallsWithNativeSession(
    request(calls),
    dependencies(calls, native),
  );
  assert.equal(result.outcome, "accepted");
  assert.equal(reviewed.length, 1);
  assert.equal(signed.length, 1);
  assert.equal(cancelled, 1);
});

test("does not retry after an uncertain first submission", async () => {
  let submits = 0;
  let signs = 0;
  const native: WalletCallNativeFlowPort = {
    reviewWalletCallBundle: async (input) => ({
      outcome: "approved",
      identity: input.identity,
      sessionId: "wcs:22222222222222222222222222222222",
    }),
    signNextWalletCall: async () => {
      signs += 1;
      return {
        outcome: "signed",
        operationId: `txop:${String(signs).padStart(32, "0")}`,
      } as never;
    },
    cancelWalletCallSession: async () => undefined,
  };
  const calls = [
    { to: recipient, value: "0x1", data: "0x" },
    { to: recipient, value: "0x2", data: "0x" },
  ];
  const result = await executeQualifiedWalletCallsWithNativeSession(
    request(calls),
    dependencies(calls, native, {
      submitPreparedCall: async () => {
        submits += 1;
        return { outcome: "uncertain" };
      },
    }),
  );
  assert.deepEqual(result, {
    outcome: "accepted",
    execution: "uncertain",
    status: (result as { status: unknown }).status,
  });
  assert.equal(signs, 1);
  assert.equal(submits, 1);
});

test("reports partial after a later call is not sent", async () => {
  let executions = 0;
  let submits = 0;
  const native: WalletCallNativeFlowPort = {
    reviewWalletCallBundle: async (input) => ({
      outcome: "approved",
      identity: input.identity,
      sessionId: "wcs:55555555555555555555555555555555",
    }),
    signNextWalletCall: async () =>
      ({
        outcome: "signed",
        operationId: "txop:55555555555555555555555555555555",
      }) as never,
    cancelWalletCallSession: async () => undefined,
  };
  const calls = [
    { to: recipient, value: "0x1", data: "0x" },
    { to: recipient, value: "0x2", data: "0x" },
  ];
  const result = await executeQualifiedWalletCallsWithNativeSession(
    request(calls),
    dependencies(calls, native, {
      executeNativeTransfer: (async (
        _database: SQLiteDatabase,
        _rpc: RpcPort,
        signingFlow: NativeTransferSigningFlowPort,
      ) => {
        executions += 1;
        await signingFlow.nativeTransfer({ kind: "nativeTransfer" } as never);
        return {
          outcome: "signed",
          operationId: `txop:${String(executions).padStart(32, "0")}`,
        } as never;
      }) as unknown as NonNullable<
        WalletCallQualifiedRuntimeDependencies["executeNativeTransfer"]
      >,
      submitPreparedCall: async () => {
        submits += 1;
        return { outcome: submits === 1 ? "submitted" : "not-sent" };
      },
    }),
  );
  assert.equal(result.outcome, "accepted");
  assert.equal((result as { execution: string }).execution, "partial");
  assert.equal(executions, 2);
  assert.equal(submits, 2);
});

test("rejects an empty zero-value no-op without signing", async () => {
  let signs = 0;
  const native: WalletCallNativeFlowPort = {
    reviewWalletCallBundle: async (input) => ({
      outcome: "approved",
      identity: input.identity,
      sessionId: "wcs:33333333333333333333333333333333",
    }),
    signNextWalletCall: async () => {
      signs += 1;
      return {
        outcome: "signed",
        operationId: "txop:33333333333333333333333333333333",
      } as never;
    },
    cancelWalletCallSession: async () => undefined,
  };
  const calls = [{ to: recipient, value: "0x0", data: "0x" }];
  const result = await executeQualifiedWalletCallsWithNativeSession(
    request(calls),
    dependencies(calls, native),
  );
  assert.equal(result.outcome, "offchain-failure");
  assert.equal(signs, 0);
});

test("fresh preparation rereads selected authority and binds the call index", async () => {
  let reads = 0;
  let association: unknown;
  const native: WalletCallNativeFlowPort = {
    reviewWalletCallBundle: async (input) => ({
      outcome: "approved",
      identity: input.identity,
      sessionId: "wcs:44444444444444444444444444444444",
    }),
    signNextWalletCall: async () =>
      ({
        outcome: "signed",
        operationId: "txop:44444444444444444444444444444444",
      }) as never,
    cancelWalletCallSession: async () => undefined,
  };
  const calls = [{ to: recipient, value: "0x1", data: "0x" }];
  const deps = dependencies(calls, native, {
    readSelectedAuthority: () => {
      reads += 1;
      return { account, chain };
    },
    associatePreparedCall: async (input) => {
      association = input;
      return true;
    },
  });
  const adapted = createWalletCallQualifiedRuntimeDependencies(
    request(calls),
    deps,
  );
  const reviewed = await adapted.review({
    kind: "wallet-call-bundle-review",
    identity: `${"a".repeat(64)}:7`,
    id: "bundle-1",
    account: account.address,
    chainId: chain.id,
    calls: [
      { to: recipient, value: "0x1", data: "0x", ignoredCapabilities: [] },
    ],
    atomic: false,
    nonAtomicWarning: true,
    requesterLabel: "Example",
    requesterUrl: "https://example.test",
    expiresAt: 1_050,
  });
  assert.equal(reviewed.outcome, "approved");
  const prepared = await adapted.prepareCall({
    intent: {
      identity: `${"a".repeat(64)}:7`,
      chainId: chain.id,
      account: account.address,
      expiresAt: 1_050,
      calls: [],
      ignoredCapabilities: [],
      fingerprint: `0x${"11".repeat(32)}`,
      kind: "wallet-call-intent",
      schemaVersion: 1,
      confirmable: false,
      protocolVersion: "2.0.0",
      atomic: false,
    },
    call: {
      to: recipient,
      value: "0x1",
      data: "0x" as const,
      ignoredCapabilities: [],
    },
    callIndex: 0,
  });
  assert.equal(prepared.outcome, "ready");
  assert.equal(reads, 2);
  assert.deepEqual(association, {
    bundleId: "bundle-1",
    callIndex: 0,
    operationId: "txop:11111111111111111111111111111111",
  });
});
