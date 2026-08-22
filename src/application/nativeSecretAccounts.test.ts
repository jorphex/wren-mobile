import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

import type { SQLiteDatabase } from "expo-sqlite";

import { computeRpcConfigFingerprint } from "../adapters/rpc/router";
import type { VaultReconciliationSnapshot, VaultStatus } from "../ports/vault";
import {
  admitNativeCreatedAccount,
  admitNativeCreatedAccountAndRefresh,
  NativeSecretAccountSettlementPendingError,
  readPersistedVaultReconciliationSnapshot,
  runNativeAuthoritySnapshotOperation,
  runNativeSecretAccountMutation,
  verifyNativeSeedBackupAndRefresh,
} from "./nativeSecretAccountAdmission";
import { NativeAuthorityCoordinator } from "./nativeAuthorityCoordinator";
import { classifyNativeSecretFlowFailure } from "./nativeSecretFlowFailure";
import { subscribeToAccountRegistry } from "./accountRegistryEvents";

const MAINNET_ENDPOINT = Object.freeze({
  id: "mainnet-primary",
  url: "https://mainnet.example",
  enabled: true,
});
const SELECTED_CHAIN_AUTHORITY = Object.freeze({
  chainId: "eip155:1" as const,
  configFingerprint: computeRpcConfigFingerprint({
    chainId: "eip155:1",
    endpoints: [MAINNET_ENDPOINT],
  }),
});

function persistedChainRows(query: string): readonly unknown[] | undefined {
  if (query.includes("FROM chains ORDER BY id ASC")) {
    return [
      {
        id: "eip155:1",
        name: "Ethereum",
        native_currency_name: "Ether",
        native_currency_symbol: "ETH",
        native_currency_decimals: 18,
        explorer_url: "https://etherscan.io",
        source: "builtin",
        enabled: 1,
        testnet: 0,
      },
    ];
  }
  if (query.includes("FROM rpc_endpoints ORDER BY")) {
    return [
      {
        chain_id: "eip155:1",
        endpoint_id: MAINNET_ENDPOINT.id,
        position: 0,
        url: MAINNET_ENDPOINT.url,
        enabled: 1,
      },
    ];
  }
  if (query.includes("FROM wallet_settings")) {
    return [{ singleton: 1, selected_chain_id: "eip155:1" }];
  }
  return undefined;
}

describe("native secret account admission", () => {
  test("blocks every create/import boundary while preserving the exact recovery operation", () => {
    const source = readFileSync(
      "src/application/nativeSecretAccounts.ts",
      "utf8",
    );

    assert.match(source, /NativeSecretAccountRecoveryRequiredError/u);
    assert.match(source, /code: NativeSecretAccountRecoveryRequiredErrorCode/u);
    assert.match(source, /"recovery-required"/u);
    assert.match(source, /requireNoRecoverableNativeVault\(reconciliation\)/u);
    assert.equal(
      source.match(
        /return mutateNativeSecretAccount\(\s*database,\s*"create-or-import"/gu,
      )?.length,
      5,
      "each native create/import entry must use the recovery boundary",
    );
    assert.match(
      source,
      /recoverInterruptedSecretAccount[\s\S]*?"recover-interrupted"/u,
    );
    assert.match(
      source,
      /revealRecoveryPhrase[\s\S]*?runNativeAuthoritySnapshotOperation/u,
    );
    assert.match(
      source,
      /revealPrivateKey[\s\S]*?runNativeAuthoritySnapshotOperation/u,
    );
    assert.match(
      source,
      /verifySeedBackup[\s\S]*?runNativeAuthoritySnapshotOperation/u,
    );
  });

  test("classifies only reviewed native secret-flow failures", () => {
    assert.equal(
      classifyNativeSecretFlowFailure({
        code: "E_SECRET_FLOW_DEVICE_LOCK_REQUIRED",
      }),
      "device-lock-required",
    );
    assert.equal(
      classifyNativeSecretFlowFailure({ code: "E_SECRET_FLOW_BUSY" }),
      "busy",
    );
    for (const code of ["E_SECRET_FLOW_DUPLICATE", "E_KEYSTORE_DUPLICATE"]) {
      assert.equal(classifyNativeSecretFlowFailure({ code }), "duplicate");
    }
    for (const code of [
      "E_SECRET_FLOW_RECOVERY_REQUIRED",
      "recovery-required",
    ]) {
      assert.equal(
        classifyNativeSecretFlowFailure({ code }),
        "recovery-required",
      );
    }
    for (const code of [
      "E_SECRET_FLOW_AUTHENTICATION",
      "E_SECRET_FLOW_CAPTURED",
      "E_SECRET_FLOW_INTERRUPTED",
    ]) {
      assert.equal(classifyNativeSecretFlowFailure({ code }), "interrupted");
    }
    assert.equal(
      classifyNativeSecretFlowFailure({ code: "E_SECRET_FLOW_UNAVAILABLE" }),
      "failed",
    );
    assert.equal(
      classifyNativeSecretFlowFailure(new Error("failure")),
      "failed",
    );
    assert.equal(classifyNativeSecretFlowFailure(null), "failed");
  });

  test("publishes only the selected local signer while preserving the full inventory", async () => {
    const firstVaultId = "01".repeat(16);
    const secondVaultId = "02".repeat(16);
    const firstAddress = `0x${"ab".repeat(20)}`;
    const secondAddress = `0x${"cd".repeat(20)}`;
    const selectedId = `local:${secondVaultId}:${secondAddress}`;
    const accounts = [
      persistedSecretAccount(firstVaultId, firstAddress),
      persistedSecretAccount(secondVaultId, secondAddress),
    ];
    const database = persistedReconciliationDatabase(
      accounts,
      selectedId,
    ) as unknown as SQLiteDatabase;

    const snapshot = await readPersistedVaultReconciliationSnapshot(database);

    assert.equal(snapshot.operationalSigners.length, 2);
    assert.deepEqual(snapshot.selectedSigner, {
      vaultId: secondVaultId,
      accountType: "seed",
      address: secondAddress,
      derivationPath: "m/44'/60'/0'/0/0",
    });
  });

  test("publishes null signer authority when a watch account is selected", async () => {
    const vaultId = "01".repeat(16);
    const address = `0x${"ab".repeat(20)}`;
    const watchAddress = `0x${"ef".repeat(20)}`;
    const watchId = `watch:${watchAddress}`;
    const database = persistedReconciliationDatabase(
      [
        {
          id: watchId,
          type: "watch",
          address: watchAddress,
          vault_id: null,
          derivation_path: null,
          registry_vault_id: null,
          registry_kind: null,
        },
        persistedSecretAccount(vaultId, address),
      ],
      watchId,
    ) as unknown as SQLiteDatabase;

    const snapshot = await readPersistedVaultReconciliationSnapshot(database);

    assert.equal(snapshot.operationalSigners.length, 1);
    assert.equal(snapshot.selectedSigner, null);
  });

  test("does not write public state when the native flow is cancelled", async () => {
    let transactionStarted = false;
    const database = {
      async withExclusiveTransactionAsync() {
        transactionStarted = true;
      },
    } as unknown as SQLiteDatabase;

    assert.deepEqual(
      await admitNativeCreatedAccount(database, { outcome: "cancelled" }),
      { outcome: "cancelled" },
    );
    assert.equal(transactionStarted, false);
  });

  test("rejects a non-creation terminal result without writing", async () => {
    let transactionStarted = false;
    const database = {
      async withExclusiveTransactionAsync() {
        transactionStarted = true;
      },
    } as unknown as SQLiteDatabase;

    await assert.rejects(() =>
      admitNativeCreatedAccount(database, { outcome: "completed" }),
    );
    assert.equal(transactionStarted, false);
  });

  test("admits native seed and private-key results, but never admits an invalid terminal result", async () => {
    const database = mutableAdmissionDatabase() as unknown as SQLiteDatabase;
    const coordinator = new NativeAuthorityCoordinator({
      async lock() {},
      async reconcile() {
        return { recoverableVaultIds: [], pendingBackupVaultIds: [] };
      },
      async getStatus() {
        return nativeStatus();
      },
    });
    const created = [
      {
        vaultId: "08".repeat(16),
        accountType: "seed" as const,
        address: `0x${"18".repeat(20)}`,
        derivationPath: "m/44'/60'/0'/0/0",
      },
      {
        vaultId: "09".repeat(16),
        accountType: "private-key" as const,
        address: `0x${"29".repeat(20)}`,
        derivationPath: null,
      },
    ];

    for (const candidate of created) {
      const result = await runNativeSecretAccountMutation(
        database,
        "create-or-import",
        (transition) =>
          transition.mutate(async () => ({ outcome: "created", ...candidate })),
        coordinator,
        () => {},
      );
      assert.equal(result.outcome, "admitted");
      if (result.outcome === "admitted") {
        assert.equal(result.account.vaultId, candidate.vaultId);
        assert.equal(result.account.type, candidate.accountType);
      }
    }

    const beforeInvalidResult =
      await readPersistedVaultReconciliationSnapshot(database);
    assert.equal(beforeInvalidResult.operationalSigners.length, 2);

    await assert.rejects(() =>
      runNativeSecretAccountMutation(
        database,
        "create-or-import",
        (transition) =>
          transition.mutate(async () => ({ outcome: "completed" })),
        coordinator,
        () => {},
      ),
    );

    const afterInvalidResult =
      await readPersistedVaultReconciliationSnapshot(database);
    assert.deepEqual(
      afterInvalidResult.operationalSigners,
      beforeInvalidResult.operationalSigners,
    );
  });

  test("does not refresh native admission provenance after cancellation", async () => {
    let reconciled = false;
    const database = {
      async withExclusiveTransactionAsync() {
        throw new Error("transaction must not start");
      },
      async getAllAsync() {
        throw new Error("registry must not be read");
      },
    } as unknown as SQLiteDatabase;

    assert.deepEqual(
      await admitNativeCreatedAccountAndRefresh(
        database,
        { outcome: "cancelled" },
        async () => {
          reconciled = true;
          return { recoverableVaultIds: [], pendingBackupVaultIds: [] };
        },
      ),
      { outcome: "cancelled" },
    );
    assert.equal(reconciled, false);
  });

  test("reports a committed account distinctly when native settlement still needs retry", async () => {
    const vaultId = "04".repeat(16);
    const address = `0x${"12".repeat(20)}`;
    const database = mutableAdmissionDatabase() as unknown as SQLiteDatabase;

    await assert.rejects(
      () =>
        admitNativeCreatedAccountAndRefresh(
          database,
          {
            outcome: "created",
            vaultId,
            accountType: "private-key",
            address,
            derivationPath: null,
          },
          async () => {
            throw new Error("native settlement unavailable");
          },
        ),
      (error) => {
        assert.ok(error instanceof NativeSecretAccountSettlementPendingError);
        assert.equal(error.account.address.toLowerCase(), address);
        assert.match(error.message, /saved/u);
        return true;
      },
    );

    const persisted = await readPersistedVaultReconciliationSnapshot(database);
    assert.equal(persisted.operationalSigners.length, 1);
    assert.equal(
      persisted.operationalSigners[0]?.address.toLowerCase(),
      address,
    );
  });

  test("retains a committed account when transition currentness changes after its database commit", async () => {
    const vaultId = "05".repeat(16);
    const address = `0x${"34".repeat(20)}`;
    const coordinator = new NativeAuthorityCoordinator({
      async lock() {},
      async reconcile() {
        return { recoverableVaultIds: [], pendingBackupVaultIds: [] };
      },
      async getStatus() {
        return nativeStatus();
      },
    });
    const base = mutableAdmissionDatabase();
    const database = {
      ...base,
      async withExclusiveTransactionAsync(
        operation: (transaction: SQLiteDatabase) => Promise<void>,
      ) {
        await base.withExclusiveTransactionAsync(
          operation as (transaction: unknown) => Promise<void>,
        );
        coordinator.invalidate();
      },
    } as unknown as SQLiteDatabase;
    const transition = await coordinator.beginLockedTransition();
    let notifications = 0;
    const unsubscribe = subscribeToAccountRegistry(() => {
      notifications += 1;
    });
    try {
      await assert.rejects(
        admitNativeCreatedAccountAndRefresh(
          database,
          {
            outcome: "created",
            vaultId,
            accountType: "private-key",
            address,
            derivationPath: null,
          },
          transition,
        ),
        (error) => {
          assert.ok(error instanceof NativeSecretAccountSettlementPendingError);
          assert.equal(error.account.address.toLowerCase(), address);
          return true;
        },
      );
    } finally {
      unsubscribe();
      await transition.abort();
    }
    assert.equal(notifications, 1);
    const persisted = await readPersistedVaultReconciliationSnapshot(database);
    assert.equal(persisted.operationalSigners.length, 1);
  });

  test("refreshes native reveal provenance after public admission commits", async () => {
    const vaultId = "01".repeat(16);
    const address = `0x${"ab".repeat(20)}`;
    const accountId = `local:${vaultId}:${address}`;
    let reconciled: unknown;
    let selectedAccountId: string | null = null;
    const rows = (query: string): readonly unknown[] => {
      const chainRows = persistedChainRows(query);
      if (chainRows) return chainRows;
      if (query.includes("FROM account_settings")) {
        return [{ singleton: 1, selected_account_id: selectedAccountId }];
      }
      if (query.includes("WHERE deletion_requested_at IS NOT NULL")) return [];
      if (query.includes("SELECT id, kind, deletion_requested_at")) {
        return [{ id: vaultId, kind: "seed", deletion_requested_at: null }];
      }
      return [
        {
          id: accountId,
          type: "seed",
          address,
          vault_id: vaultId,
          derivation_path: "m/44'/60'/0'/0/0",
          registry_vault_id: vaultId,
          registry_kind: "seed",
        },
      ];
    };
    const database = {
      async withExclusiveTransactionAsync(
        callback: (transaction: {
          runAsync: (
            query: string,
            parameters?: Record<string, unknown>,
          ) => Promise<{ changes: number }>;
          getFirstAsync: (query: string) => Promise<unknown>;
          getAllAsync: (query: string) => Promise<readonly unknown[]>;
        }) => Promise<void>,
      ) {
        await callback({
          async runAsync(query, parameters) {
            if (query.includes("UPDATE account_settings")) {
              selectedAccountId = parameters?.$accountId as string;
            }
            return { changes: 1 };
          },
          async getFirstAsync(query) {
            if (query.includes("pending_account_activation")) return null;
            return {
              id: accountId,
              type: "seed",
              address,
              vault_id: vaultId,
              derivation_path: "m/44'/60'/0'/0/0",
              registry_vault_id: vaultId,
              registry_kind: "seed",
              registry_deletion_requested_at: null,
            };
          },
          async getAllAsync(query) {
            return rows(query);
          },
        });
      },
      async getAllAsync(query: string) {
        return rows(query);
      },
    } as unknown as SQLiteDatabase;

    const admission = await admitNativeCreatedAccountAndRefresh(
      database,
      {
        outcome: "created",
        vaultId,
        accountType: "seed",
        address,
        derivationPath: "m/44'/60'/0'/0/0",
      },
      async (snapshot) => {
        reconciled = snapshot;
        return { recoverableVaultIds: [], pendingBackupVaultIds: [vaultId] };
      },
    );

    assert.equal(admission.outcome, "admitted");
    assert.deepEqual(reconciled, {
      managedVaults: [
        {
          vaultId,
          accountType: "seed",
          deleting: false,
          admittedSigners: [
            {
              vaultId,
              accountType: "seed",
              address,
              derivationPath: "m/44'/60'/0'/0/0",
            },
          ],
        },
      ],
      operationalSigners: [
        {
          vaultId,
          accountType: "seed",
          address,
          derivationPath: "m/44'/60'/0'/0/0",
        },
      ],
      selectedSigner: {
        vaultId,
        accountType: "seed",
        address,
        derivationPath: "m/44'/60'/0'/0/0",
      },
      preservedVaultIds: [vaultId],
      deletingVaultIds: [],
      selectedChainAuthority: SELECTED_CHAIN_AUTHORITY,
      occupiedAddresses: [address],
    });
  });

  test("accepts backup verification only after native durability is re-read", async () => {
    const vaultId = "01".repeat(16);
    const address = `0x${"ab".repeat(20)}`;
    const database = {
      async getAllAsync(query: string) {
        const chainRows = persistedChainRows(query);
        if (chainRows) return chainRows;
        if (query.includes("FROM account_settings")) {
          return [
            {
              singleton: 1,
              selected_account_id: `local:${vaultId}:${address}`,
            },
          ];
        }
        if (query.includes("WHERE deletion_requested_at IS NOT NULL")) {
          return [];
        }
        if (query.includes("SELECT id, kind, deletion_requested_at")) {
          return [
            {
              id: vaultId,
              kind: "seed",
              deletion_requested_at: null,
            },
          ];
        }
        return [
          {
            id: `local:${vaultId}:${address}`,
            type: "seed",
            address,
            vault_id: vaultId,
            derivation_path: "m/44'/60'/0'/0/0",
            registry_vault_id: vaultId,
            registry_kind: "seed",
          },
        ];
      },
    } as unknown as SQLiteDatabase;

    assert.deepEqual(
      await verifyNativeSeedBackupAndRefresh(
        database,
        vaultId,
        async () => ({ outcome: "completed" }),
        async () => ({
          recoverableVaultIds: [],
          pendingBackupVaultIds: [],
        }),
      ),
      { outcome: "verified" },
    );
    await assert.rejects(() =>
      verifyNativeSeedBackupAndRefresh(
        database,
        vaultId,
        async () => ({ outcome: "completed" }),
        async () => ({
          recoverableVaultIds: [],
          pendingBackupVaultIds: [vaultId],
        }),
      ),
    );
  });

  test("does not reconcile a cancelled backup verification", async () => {
    let reconciled = false;
    const database = {
      async getAllAsync() {
        throw new Error("registry must not be read");
      },
    } as unknown as SQLiteDatabase;

    assert.deepEqual(
      await verifyNativeSeedBackupAndRefresh(
        database,
        "01".repeat(16),
        async () => ({ outcome: "cancelled" }),
        async () => {
          reconciled = true;
          return { recoverableVaultIds: [], pendingBackupVaultIds: [] };
        },
      ),
      { outcome: "cancelled" },
    );
    assert.equal(reconciled, false);
  });

  test("keeps create, import, and recovery flows authoritative while lifecycle work arrives", async () => {
    for (const [label, operation] of [
      ["create", "create-or-import"],
      ["import", "create-or-import"],
      ["recover", "recover-interrupted"],
    ] as const) {
      const vaultId =
        `${label === "create" ? "01" : label === "import" ? "02" : "03"}`.repeat(
          16,
        );
      const address = `0x${(label === "create"
        ? "ab"
        : label === "import"
          ? "cd"
          : "ef"
      ).repeat(20)}`;
      const database = mutableAdmissionDatabase() as unknown as SQLiteDatabase;
      const flowEntered = deferred<void>();
      const releaseFlow = deferred<void>();
      const reconciled: VaultReconciliationSnapshot[] = [];
      let statusReads = 0;
      let lifecycleReads = 0;
      const coordinator = new NativeAuthorityCoordinator({
        async lock() {},
        async reconcile(snapshot) {
          reconciled.push(snapshot);
          return { recoverableVaultIds: [], pendingBackupVaultIds: [] };
        },
        async getStatus() {
          statusReads += 1;
          return nativeStatus();
        },
      });

      const mutation = runNativeSecretAccountMutation(
        database,
        operation,
        (transition) =>
          transition.mutate(async () => {
            flowEntered.resolve();
            await releaseFlow.promise;
            return {
              outcome: "created" as const,
              vaultId,
              accountType: "private-key" as const,
              address,
              derivationPath: null,
            };
          }),
        coordinator,
        () => {},
      );
      await flowEntered.promise;

      const lifecycleReconcile = await coordinator.reconcileIfCurrent(
        async () => {
          lifecycleReads += 1;
          return emptyReconciliationSnapshot();
        },
      );
      const lifecycleStatus = coordinator.statusIfCurrent(1);
      assert.deepEqual(lifecycleReconcile, { outcome: "stale", epoch: 1 });
      assert.equal(
        lifecycleReads,
        0,
        `${label} must fence stale lifecycle snapshots`,
      );
      assert.equal(
        statusReads,
        0,
        `${label} must fence status reads during native UI`,
      );

      releaseFlow.resolve();
      const admission = await mutation;
      assert.equal(admission.outcome, "admitted");
      assert.equal(admission.account.address.toLowerCase(), address);
      assert.equal(await lifecycleStatus, undefined);
      assert.equal(statusReads, 0);
      assert.equal(reconciled.length, 2);
      assert.equal(reconciled[0]?.operationalSigners.length, 0);
      assert.equal(
        reconciled[1]?.operationalSigners[0]?.address.toLowerCase(),
        address,
      );
    }
  });

  test("retains the admitted account when terminal transition finish fails", async () => {
    const vaultId = "06".repeat(16);
    const address = `0x${"56".repeat(20)}`;
    const database = mutableAdmissionDatabase() as unknown as SQLiteDatabase;
    let reconciliations = 0;
    const coordinator = new NativeAuthorityCoordinator({
      async lock() {},
      async reconcile() {
        reconciliations += 1;
        return { recoverableVaultIds: [], pendingBackupVaultIds: [] };
      },
      async getStatus() {
        return nativeStatus();
      },
    });
    const begin = coordinator.beginLockedTransition.bind(coordinator);
    coordinator.beginLockedTransition = async () => {
      const transition = await begin();
      transition.finish = async () => {
        throw new Error("terminal transition rejected");
      };
      return transition;
    };

    await assert.rejects(
      () =>
        runNativeSecretAccountMutation(
          database,
          "create-or-import",
          (transition) =>
            transition.mutate(async () => ({
              outcome: "created",
              vaultId,
              accountType: "private-key",
              address,
              derivationPath: null,
            })),
          coordinator,
          () => {},
        ),
      (error) => {
        assert.ok(error instanceof NativeSecretAccountSettlementPendingError);
        assert.equal(error.account.address.toLowerCase(), address);
        return true;
      },
    );
    assert.equal(reconciliations, 2);
  });

  test("picker lifecycle lock settles before automatic admitted-account activation", async () => {
    const vaultId = "07".repeat(16);
    const address = `0x${"78".repeat(20)}`;
    const database = mutableAdmissionDatabase() as unknown as SQLiteDatabase;
    const flowEntered = deferred<void>();
    const releaseFlow = deferred<void>();
    let locks = 0;
    const coordinator = new NativeAuthorityCoordinator({
      async lock() {
        locks += 1;
      },
      async reconcile() {
        return { recoverableVaultIds: [], pendingBackupVaultIds: [] };
      },
      async getStatus() {
        return nativeStatus();
      },
    });
    const mutation = runNativeSecretAccountMutation(
      database,
      "create-or-import",
      (transition) =>
        transition.mutate(async () => {
          flowEntered.resolve();
          await releaseFlow.promise;
          return {
            outcome: "created",
            vaultId,
            accountType: "private-key",
            address,
            derivationPath: null,
          };
        }),
      coordinator,
      () => {},
    );
    await flowEntered.promise;
    const lifecycleLock = coordinator.lockForLifecycle();
    releaseFlow.resolve();
    const admission = await mutation;
    assert.equal(admission.outcome, "admitted");

    await coordinator.waitForLifecycleLock();
    await lifecycleLock;
    const activation = await coordinator.beginLockedTransition();
    await activation.reconcileCommitted(() =>
      readPersistedVaultReconciliationSnapshot(database),
    );
    await activation.finish();

    assert.equal(locks, 3);
  });

  test("reconciles a cancelled interrupted-recovery flow before reopening lifecycle authority", async () => {
    const database = mutableAdmissionDatabase() as unknown as SQLiteDatabase;
    let reconciliations = 0;
    const coordinator = new NativeAuthorityCoordinator({
      async lock() {},
      async reconcile() {
        reconciliations += 1;
        return { recoverableVaultIds: [], pendingBackupVaultIds: [] };
      },
      async getStatus() {
        return nativeStatus();
      },
    });

    assert.deepEqual(
      await runNativeSecretAccountMutation(
        database,
        "recover-interrupted",
        (transition) =>
          transition.mutate(async () => ({ outcome: "cancelled" })),
        coordinator,
        () => {},
      ),
      { outcome: "cancelled" },
    );
    assert.equal(reconciliations, 2);
  });

  test("fences a reveal-style native UI operation through its terminal reconciliation", async () => {
    const database = mutableAdmissionDatabase() as unknown as SQLiteDatabase;
    const nativeEntered = deferred<void>();
    const releaseNative = deferred<void>();
    let lifecycleReads = 0;
    let statusReads = 0;
    let reconciliations = 0;
    const coordinator = new NativeAuthorityCoordinator({
      async lock() {},
      async reconcile() {
        reconciliations += 1;
        return { recoverableVaultIds: [], pendingBackupVaultIds: [] };
      },
      async getStatus() {
        statusReads += 1;
        return nativeStatus();
      },
    });

    const outcome = runNativeAuthoritySnapshotOperation(
      database,
      coordinator,
      (transition) =>
        transition.mutate(async () => {
          nativeEntered.resolve();
          await releaseNative.promise;
          return { outcome: "completed" as const };
        }),
    );
    await nativeEntered.promise;
    assert.deepEqual(
      await coordinator.reconcileIfCurrent(async () => {
        lifecycleReads += 1;
        return emptyReconciliationSnapshot();
      }),
      { outcome: "stale", epoch: 1 },
    );
    const lifecycleStatus = coordinator.statusIfCurrent(1);
    assert.equal(lifecycleReads, 0);
    assert.equal(statusReads, 0);

    releaseNative.resolve();
    assert.deepEqual(await outcome, { outcome: "completed" });
    assert.equal(await lifecycleStatus, undefined);
    assert.equal(statusReads, 0);
    assert.equal(reconciliations, 2);
  });
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((next) => {
    resolve = next;
  });
  return { promise, resolve };
}

function nativeStatus(): VaultStatus {
  return {
    schemaVersion: 8,
    implementation: "foundation-core-canary",
    coreAbiVersion: 1,
    coreSelfTestPassed: true,
    locked: true,
    walletCount: 0,
    qualificationBuild: false,
    canStoreSecrets: false,
    canImportKeystore: false,
    canDeriveSeedAccounts: false,
    canSignPersonalMessage: false,
    canSignEip712V3: false,
    canSignEip712V4: false,
    canSignNativeTransfer: false,
    canEditEip1559Fees: false,
    canSignContractCall: false,
    canTransferErc20: false,
    canRevokeEip7702: false,
    canSignEip1559Replacement: false,
    canSignSweepCall: false,
    canExecuteWalletCalls: false,
    canExecuteEarnWorkflow: false,
  };
}

function emptyReconciliationSnapshot(): VaultReconciliationSnapshot {
  return {
    managedVaults: [],
    operationalSigners: [],
    selectedSigner: null,
    preservedVaultIds: [],
    deletingVaultIds: [],
    occupiedAddresses: [],
    selectedChainAuthority: {
      ...SELECTED_CHAIN_AUTHORITY,
      configFingerprint:
        SELECTED_CHAIN_AUTHORITY.configFingerprint as `0x${string}`,
    },
  };
}

function persistedSecretAccount(vaultId: string, address: string) {
  return {
    id: `local:${vaultId}:${address}`,
    type: "seed",
    address,
    vault_id: vaultId,
    derivation_path: "m/44'/60'/0'/0/0",
    registry_vault_id: vaultId,
    registry_kind: "seed",
  };
}

function persistedReconciliationDatabase(
  accounts:
    readonly ReturnType<typeof persistedSecretAccount>[] | readonly object[],
  selectedAccountId: string,
) {
  const secretAccounts = accounts.filter(
    (account) => (account as { type?: string }).type !== "watch",
  ) as readonly ReturnType<typeof persistedSecretAccount>[];
  return {
    async getAllAsync(query: string, parameters?: Record<string, unknown>) {
      const chainRows = persistedChainRows(query);
      if (chainRows) return chainRows;
      if (query.includes("FROM account_settings")) {
        return [{ singleton: 1, selected_account_id: selectedAccountId }];
      }
      if (query.includes("WHERE deletion_requested_at IS NOT NULL")) return [];
      if (query.includes("SELECT id, kind, deletion_requested_at")) {
        return [
          ...new Map(
            secretAccounts.map(({ vault_id, type }) => [
              vault_id,
              {
                id: vault_id,
                kind: type,
                deletion_requested_at: null,
              },
            ]),
          ).values(),
        ];
      }
      if (query.includes("FROM accounts\n     LEFT JOIN vaults"))
        return accounts;
      if (query.includes("WHERE accounts.vault_id = $vaultId")) {
        return secretAccounts.filter(
          (account) => account.vault_id === parameters?.$vaultId,
        );
      }
      return secretAccounts;
    },
  };
}

function mutableAdmissionDatabase() {
  const accounts: {
    id: string;
    type: "seed" | "private-key";
    address: string;
    vault_id: string;
    derivation_path: string | null;
    registry_vault_id: string;
    registry_kind: "seed" | "private-key";
  }[] = [];
  const vaults: {
    id: string;
    kind: "seed" | "private-key";
    deletion_requested_at: null;
  }[] = [];
  let selectedAccountId: string | null = null;

  const rows = (query: string, parameters?: Record<string, unknown>) => {
    const chainRows = persistedChainRows(query);
    if (chainRows) return chainRows;
    if (query.includes("FROM account_settings")) {
      return [{ singleton: 1, selected_account_id: selectedAccountId }];
    }
    if (query.includes("WHERE deletion_requested_at IS NOT NULL")) return [];
    if (query.includes("SELECT id, kind, deletion_requested_at")) return vaults;
    const liveAccounts = accounts.map((account) => ({
      ...account,
      registry_deletion_requested_at: null,
    }));
    if (query.includes("WHERE accounts.vault_id = $vaultId")) {
      return liveAccounts.filter(
        (account) => account.vault_id === parameters?.$vaultId,
      );
    }
    if (query.includes("FROM accounts")) return liveAccounts;
    return [];
  };

  const transaction = {
    async runAsync(query: string, parameters?: Record<string, unknown>) {
      if (query.includes("INSERT INTO vaults")) {
        const id = parameters?.$vaultId as string;
        if (!vaults.some((vault) => vault.id === id)) {
          vaults.push({
            id,
            kind: parameters?.$kind as "seed" | "private-key",
            deletion_requested_at: null,
          });
        }
      }
      if (query.includes("INSERT INTO accounts")) {
        const id = parameters?.$id as string;
        if (!accounts.some((account) => account.id === id)) {
          accounts.push({
            id,
            type: parameters?.$type as "seed" | "private-key",
            address: parameters?.$address as string,
            vault_id: parameters?.$vaultId as string,
            derivation_path: parameters?.$derivationPath as string | null,
            registry_vault_id: parameters?.$vaultId as string,
            registry_kind: parameters?.$type as "seed" | "private-key",
          });
        }
      }
      if (query.includes("UPDATE account_settings")) {
        selectedAccountId = (parameters?.$accountId ?? null) as string | null;
      }
      return { changes: 1 };
    },
    async getFirstAsync(query: string, parameters?: Record<string, unknown>) {
      if (query.includes("WHERE accounts.id = $id")) {
        const account = accounts.find(
          (candidate) => candidate.id === parameters?.$id,
        );
        return account
          ? { ...account, registry_deletion_requested_at: null }
          : null;
      }
      return null;
    },
    async getAllAsync(query: string, parameters?: Record<string, unknown>) {
      return rows(query, parameters);
    },
  };

  return {
    async withExclusiveTransactionAsync(
      callback: (transaction: unknown) => Promise<void>,
    ) {
      await callback(transaction);
    },
    async getAllAsync(query: string, parameters?: Record<string, unknown>) {
      return rows(query, parameters);
    },
  };
}
