import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

import type { SQLiteDatabase } from "expo-sqlite";

import { computeRpcConfigFingerprint } from "../adapters/rpc/router";
import {
  admitNativeCreatedAccount,
  admitNativeCreatedAccountAndRefresh,
  readPersistedVaultReconciliationSnapshot,
  verifyNativeSeedBackupAndRefresh,
} from "./nativeSecretAccountAdmission";
import { classifyNativeSecretFlowFailure } from "./nativeSecretFlowFailure";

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
      source.match(/database,\n    "create-or-import"/gu)?.length,
      5,
      "each native create/import entry must use the recovery boundary",
    );
    assert.match(
      source,
      /recoverInterruptedSecretAccount[\s\S]*?"recover-interrupted"/u,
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
          getFirstAsync: () => Promise<unknown>;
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
          async getFirstAsync() {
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
});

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
