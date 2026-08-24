import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, test } from "node:test";

import type { SQLiteDatabase } from "expo-sqlite";

import { migratePublicDatabase } from "../adapters/sqlite/migrations";
import {
  admitSecretAccount,
  listAdmittedSigners,
  listPendingVaultDeletions,
  readManagedVaultAccountSnapshot,
} from "../adapters/sqlite/secretAccounts";
import { createSecretAccount, type SecretAccount } from "../domain/account";
import type { VaultReconciliationSnapshot } from "../ports/vault";
import {
  createAccountRemovalPersistence,
  deleteManagedVault,
  removeSeedChild,
  type AccountRemovalDependencies,
  type AccountRemovalPersistence,
} from "./accountRemoval";

const vaultId = "0123456789abcdef0123456789abcdef";
const first = createSecretAccount({
  type: "seed",
  address: "0x000000000000000000000000000000000000dEaD",
  vaultId,
  derivationPath: "m/44'/60'/0'/0/0",
});
const second = createSecretAccount({
  type: "seed",
  address: "0x0000000000000000000000000000000000000001",
  vaultId,
  derivationPath: "m/44'/60'/0'/0/1",
});

function sqliteAdapter(database: DatabaseSync): SQLiteDatabase {
  const adapter = {
    async execAsync(sql: string) {
      database.exec(sql);
    },
    async getFirstAsync(
      sql: string,
      parameters?: Record<string, string | number | null>,
    ) {
      return database.prepare(sql).get(parameters ?? {});
    },
    async getAllAsync(
      sql: string,
      parameters?: Record<string, string | number | null>,
    ) {
      return database.prepare(sql).all(parameters ?? {});
    },
    async runAsync(
      sql: string,
      parameters?: Record<string, string | number | null>,
    ) {
      return database.prepare(sql).run(parameters ?? {});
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

function persistentDependencies(
  database: SQLiteDatabase,
  deleteAuthorizedVault: () => Promise<{ readonly outcome: "completed" }>,
): AccountRemovalDependencies {
  return {
    persistence: createAccountRemovalPersistence(database),
    notifyCommitted() {},
    authority: {
      async readSelectedAccountId() {
        return null;
      },
      async withdrawAccount(account) {
        return {
          scope: "account",
          accountId: account.id,
          withdrawn: true,
        };
      },
      async withdrawVault(vault, accounts, selectedAccount) {
        return {
          scope: "vault",
          vaultId: vault.vaultId,
          accountIds: accounts.map((account) => account.id).sort(),
          selectedAccountId: selectedAccount.id,
          withdrawn: true,
        };
      },
      async restoreAccount() {},
    },
    native: {
      async beginTransition() {
        let active = true;
        return {
          async mutate<Result>(operation: () => Promise<Result>) {
            if (!active) throw new Error("inactive transition");
            return operation();
          },
          async reconcileCommitted(readSnapshot) {
            if (!active) throw new Error("inactive transition");
            await readSnapshot();
          },
          async finish() {
            if (!active) throw new Error("inactive transition");
            active = false;
          },
          async abort() {
            active = false;
          },
        };
      },
      async authorizeVaultDeletion() {
        return { outcome: "authorized" };
      },
      deleteAuthorizedVault,
    },
  };
}

type Boundary =
  | "withdraw-account"
  | "withdraw-vault"
  | "remove"
  | "lock"
  | "reconcile"
  | "authorize"
  | "delete"
  | "finalize";

function fixture(
  options: {
    readonly fail?: Boundary;
    readonly failDeletingReconcile?: boolean;
    readonly failFinalReconcile?: boolean;
    readonly supersedeDuringIntent?: boolean;
    readonly supersedeDuringAuthorize?: boolean;
    readonly selectedAccountId?: string | null;
    readonly failRestore?: boolean;
  } = {},
) {
  let failure = options.fail;
  let accounts: SecretAccount[] = [first, second];
  let pending = false;
  let exists = true;
  let selectedAccountId: string | null = options.selectedAccountId ?? first.id;
  let reconcileCount = 0;
  let supersedeTransition: (() => void) | undefined;
  const calls: string[] = [];
  const snapshot = (): VaultReconciliationSnapshot =>
    Object.freeze({
      managedVaults: exists
        ? [
            {
              vaultId,
              accountType: "seed" as const,
              deleting: pending,
              admittedSigners: accounts.map((account) => ({
                vaultId: account.vaultId,
                accountType: account.type,
                address: account.address.toLowerCase(),
                derivationPath: account.derivationPath,
              })),
            },
          ]
        : [],
      operationalSigners: pending
        ? []
        : accounts.map((account) => ({
            vaultId: account.vaultId,
            accountType: account.type,
            address: account.address.toLowerCase(),
            derivationPath: account.derivationPath,
          })),
      selectedSigner:
        pending || !accounts[0]
          ? null
          : {
              vaultId: accounts[0].vaultId,
              accountType: accounts[0].type,
              address: accounts[0].address.toLowerCase(),
              derivationPath: accounts[0].derivationPath,
            },
      preservedVaultIds: exists ? [vaultId] : [],
      deletingVaultIds: pending ? [vaultId] : [],
      occupiedAddresses: accounts
        .map((account) => account.address.toLowerCase())
        .sort(),
      selectedChainAuthority: {
        chainId: "eip155:1" as const,
        configFingerprint: `0x${"12".repeat(32)}` as const,
      },
    });
  const persistence: AccountRemovalPersistence = {
    async readManagedVault(id) {
      if (id !== vaultId) throw new Error("missing vault");
      if (!exists) return undefined;
      if (accounts.length === 0) throw new Error("empty vault");
      return Object.freeze({
        vault: Object.freeze({
          vaultId,
          type: "seed" as const,
          deletionRequestedAt: pending ? 1 : null,
        }),
        accounts: Object.freeze([...accounts]),
      });
    },
    async removeSeedDerivedSigner(account) {
      calls.push("remove");
      if (options.fail === "remove") throw new Error("remove failed");
      const current = accounts.find((item) => item.id === account.id);
      if (!current)
        return Object.freeze({ outcome: "already-removed" as const });
      if (accounts.length <= 1) throw new Error("final signer");
      accounts = accounts.filter((item) => item.id !== account.id);
      if (selectedAccountId === account.id) {
        selectedAccountId = accounts[0]?.id ?? null;
      }
      return Object.freeze({ outcome: "removed" as const });
    },
    async requestVaultDeletion(id) {
      calls.push("intent");
      if (id !== vaultId) throw new Error("wrong vault");
      const outcome = pending ? "already-requested" : "requested";
      pending = true;
      return Object.freeze({
        outcome,
        vault: Object.freeze({
          vaultId,
          type: "seed" as const,
          deletionRequestedAt: 1,
        }),
      });
    },
    async finalizeVaultDeletion(id) {
      calls.push("finalize");
      if (options.fail === "finalize") throw new Error("finalize failed");
      if (id !== vaultId || !pending) throw new Error("not pending");
      if (!exists)
        return Object.freeze({ outcome: "already-deleted" as const });
      exists = false;
      accounts = [];
      return Object.freeze({ outcome: "deleted" as const });
    },
    async readReconciliationSnapshot() {
      calls.push("snapshot");
      return snapshot();
    },
  };
  const dependencies: AccountRemovalDependencies = {
    persistence,
    notifyCommitted() {
      calls.push("notify");
    },
    authority: {
      async readSelectedAccountId() {
        calls.push("read-selected");
        return selectedAccountId;
      },
      async withdrawAccount(account) {
        calls.push("withdraw-account");
        if (options.fail === "withdraw-account")
          throw new Error("withdraw failed");
        return Object.freeze({
          scope: "account" as const,
          accountId: account.id,
          withdrawn: true as const,
        });
      },
      async withdrawVault(vault, scopedAccounts, selectedAccount) {
        calls.push("withdraw-vault");
        if (options.fail === "withdraw-vault")
          throw new Error("withdraw failed");
        return Object.freeze({
          scope: "vault" as const,
          vaultId: vault.vaultId,
          accountIds: Object.freeze(
            scopedAccounts.map((account) => account.id).sort(),
          ),
          selectedAccountId: selectedAccount.id,
          withdrawn: true as const,
        });
      },
      async restoreAccount(account) {
        calls.push(`restore:${account.id}`);
        if (options.failRestore) throw new Error("restore failed");
      },
    },
    native: {
      async beginTransition() {
        calls.push("lock");
        if (failure === "lock") throw new Error("lock failed");
        let active = true;
        supersedeTransition = () => {
          active = false;
        };
        return {
          async mutate<Result>(operation: () => Promise<Result>) {
            if (!active) throw new Error("inactive transition");
            const value = await operation();
            if (options.supersedeDuringIntent && calls.at(-1) === "intent") {
              active = false;
              throw new Error("transition superseded");
            }
            return value;
          },
          async reconcileCommitted(
            readSnapshot: () => Promise<VaultReconciliationSnapshot>,
          ) {
            if (!active) throw new Error("inactive transition");
            await readSnapshot();
            calls.push("reconcile");
            reconcileCount += 1;
            if (
              failure === "reconcile" &&
              (!options.failDeletingReconcile || reconcileCount === 2) &&
              (!options.failFinalReconcile || reconcileCount === 3)
            ) {
              throw new Error("reconcile failed");
            }
          },
          async finish() {
            if (!active) throw new Error("inactive transition");
            active = false;
          },
          async abort() {
            calls.push("abort");
            active = false;
          },
        };
      },
      async authorizeVaultDeletion() {
        calls.push("authorize");
        if (options.supersedeDuringAuthorize) {
          supersedeTransition?.();
          throw new Error("transition superseded");
        }
        if (options.fail === "authorize") throw new Error("authorize failed");
        return Object.freeze({ outcome: "authorized" as const });
      },
      async deleteAuthorizedVault() {
        calls.push("delete");
        if (options.fail === "delete") throw new Error("delete failed");
        return Object.freeze({ outcome: "completed" as const });
      },
    },
  };
  return {
    dependencies,
    calls,
    get pending() {
      return pending;
    },
    get exists() {
      return exists;
    },
    get reconcileCount() {
      return reconcileCount;
    },
    setPending(value: boolean) {
      pending = value;
    },
    clearFailure() {
      failure = undefined;
    },
  };
}

describe("account removal orchestration", () => {
  test("locks, withdraws, removes one seed child, and reconciles idempotent repeats", async () => {
    const state = fixture();

    assert.deepEqual(await removeSeedChild(state.dependencies, first), {
      outcome: "removed",
    });
    assert.deepEqual(await removeSeedChild(state.dependencies, first), {
      outcome: "already-removed",
    });
    assert.equal(state.reconcileCount, 2);
    await assert.rejects(() => removeSeedChild(state.dependencies, second));
    assert.deepEqual(state.calls.slice(0, 12), [
      "lock",
      "read-selected",
      "withdraw-account",
      "remove",
      "snapshot",
      "reconcile",
      "notify",
      "lock",
      "read-selected",
      "remove",
      "snapshot",
      "reconcile",
    ]);
  });

  test("returns initial authorization cancellation before persisting deletion intent", async () => {
    const state = fixture();
    state.dependencies.native.authorizeVaultDeletion = async () =>
      Object.freeze({ outcome: "cancelled" as const });

    assert.deepEqual(await deleteManagedVault(state.dependencies, vaultId), {
      outcome: "cancelled",
      deletionPending: false,
    });
    assert.equal(state.pending, false);
    assert.equal(state.calls.includes("intent"), false);
    assert.equal(state.calls.includes("delete"), false);
    assert.equal(state.calls.includes("notify"), false);
    assert.deepEqual(
      state.calls.filter((call) => call.startsWith("restore:")),
      [`restore:${first.id}`],
    );
  });

  test("keeps a prior deletion intent pending when retry authorization cancels", async () => {
    const state = fixture();
    state.setPending(true);
    state.dependencies.native.authorizeVaultDeletion = async () =>
      Object.freeze({ outcome: "cancelled" as const });

    assert.deepEqual(await deleteManagedVault(state.dependencies, vaultId), {
      outcome: "cancelled",
      deletionPending: true,
    });
    assert.equal(state.pending, true);
    assert.equal(state.calls.includes("intent"), false);
    assert.equal(state.reconcileCount, 2);
    assert.equal(
      state.calls.some((call) => call.startsWith("restore:")),
      false,
    );
  });

  test("background supersession after intent keeps deletion pending and never reaches phase two", async () => {
    const state = fixture({ supersedeDuringIntent: true });

    await assert.rejects(() => deleteManagedVault(state.dependencies, vaultId));

    assert.equal(state.pending, true);
    assert.equal(state.exists, true);
    assert.equal(state.calls.includes("delete"), false);
    assert.equal(state.calls.includes("finalize"), false);
    assert.equal(state.calls.includes("abort"), true);
    assert.ok(state.calls.indexOf("notify") > state.calls.indexOf("abort"));
  });

  test("keeps intent pending across every post-intent failure and retries finalization", async () => {
    for (const options of [
      { fail: "reconcile" as const, failDeletingReconcile: true },
      { fail: "delete" as const },
      { fail: "finalize" as const },
    ]) {
      const failed = fixture(options);
      await assert.rejects(() =>
        deleteManagedVault(failed.dependencies, vaultId),
      );
      assert.equal(failed.pending, true, options.fail);
      assert.equal(failed.exists, true, options.fail);
      assert.equal(failed.calls.includes("notify"), true, options.fail);
      assert.equal(
        failed.calls.some((call) => call.startsWith("restore:")),
        false,
        options.fail,
      );
    }

    const retry = fixture({ fail: "finalize" });
    await assert.rejects(() => deleteManagedVault(retry.dependencies, vaultId));
    assert.equal(retry.pending, true);
    retry.dependencies.persistence.finalizeVaultDeletion = async () =>
      Object.freeze({ outcome: "deleted" as const });
    assert.deepEqual(await deleteManagedVault(retry.dependencies, vaultId), {
      outcome: "deleted",
      finalized: "deleted",
    });
    assert.equal(retry.calls.includes("notify"), true);
  });

  test("stops before intent when authority, lock, reconciliation, or authorization fails", async () => {
    for (const boundary of [
      "withdraw-vault",
      "lock",
      "reconcile",
      "authorize",
    ] as const) {
      const state = fixture({ fail: boundary });
      await assert.rejects(() =>
        deleteManagedVault(state.dependencies, vaultId),
      );
      assert.equal(state.pending, false, boundary);
      if (boundary === "lock") {
        assert.deepEqual(state.calls, ["lock"]);
      } else if (boundary === "withdraw-vault") {
        assert.equal(
          state.calls.some((call) => call.startsWith("restore:")),
          false,
        );
      } else {
        assert.deepEqual(
          state.calls.filter((call) => call.startsWith("restore:")),
          [`restore:${first.id}`],
        );
      }
    }
  });

  test("does not withdraw or restore WalletConnect for nonselected removal targets", async () => {
    const state = fixture({ selectedAccountId: second.id });

    assert.deepEqual(await removeSeedChild(state.dependencies, first), {
      outcome: "removed",
    });
    assert.equal(state.calls.includes("withdraw-account"), false);
    assert.equal(
      state.calls.some((call) => call.startsWith("restore:")),
      false,
    );
  });

  test("restores selected authority when seed-child removal fails before commit", async () => {
    const state = fixture({ fail: "remove" });

    await assert.rejects(
      () => removeSeedChild(state.dependencies, first),
      /remove failed/u,
    );
    assert.deepEqual(
      state.calls.filter((call) => call.startsWith("restore:")),
      [`restore:${first.id}`],
    );
  });

  test("does not withdraw or restore WalletConnect for a vault without the selected account", async () => {
    const state = fixture({
      selectedAccountId: "watch:0x0000000000000000000000000000000000000002",
    });
    state.dependencies.native.authorizeVaultDeletion = async () =>
      Object.freeze({ outcome: "cancelled" as const });

    assert.deepEqual(await deleteManagedVault(state.dependencies, vaultId), {
      outcome: "cancelled",
      deletionPending: false,
    });
    assert.equal(state.calls.includes("withdraw-vault"), false);
    assert.equal(
      state.calls.some((call) => call.startsWith("restore:")),
      false,
    );
  });

  test("preserves the native authorization failure when selected-authority restoration fails", async () => {
    const state = fixture({ fail: "authorize", failRestore: true });

    await assert.rejects(
      () => deleteManagedVault(state.dependencies, vaultId),
      /authorize failed/u,
    );
    assert.equal(state.pending, false);
    assert.deepEqual(
      state.calls.filter((call) => call.startsWith("restore:")),
      [`restore:${first.id}`],
    );
  });

  test("does not restore selected authority after a pre-intent lifecycle supersession", async () => {
    const state = fixture({ supersedeDuringAuthorize: true });

    await assert.rejects(
      () => deleteManagedVault(state.dependencies, vaultId),
      /superseded/u,
    );
    assert.equal(state.pending, false);
    assert.equal(
      state.calls.some((call) => call.startsWith("restore:")),
      false,
    );
  });

  test("accepts only the native deleted-or-missing abstraction as completed", async () => {
    const state = fixture();
    state.dependencies.native.deleteAuthorizedVault = async () =>
      ({ outcome: "missing" }) as never;
    await assert.rejects(() => deleteManagedVault(state.dependencies, vaultId));
    assert.equal(state.pending, true);
    assert.equal(state.exists, true);
  });

  test("repairs final reconciliation after public finalization through an absent-vault retry", async () => {
    const state = fixture({ fail: "reconcile", failFinalReconcile: true });
    await assert.rejects(() => deleteManagedVault(state.dependencies, vaultId));
    assert.equal(state.exists, false);
    assert.equal(state.pending, true);

    state.clearFailure();
    assert.deepEqual(await deleteManagedVault(state.dependencies, vaultId), {
      outcome: "deleted",
      finalized: "already-deleted",
    });
  });

  test("recovers a durable deletion intent after a real SQLite restart", async () => {
    const directory = mkdtempSync(join(tmpdir(), "wren-removal-restart-"));
    const databasePath = join(directory, "wallet.db");
    let sqlite: DatabaseSync | undefined;
    try {
      sqlite = new DatabaseSync(databasePath);
      let database = sqliteAdapter(sqlite);
      await migratePublicDatabase(database);
      await admitSecretAccount(database, first);

      await assert.rejects(
        () =>
          deleteManagedVault(
            persistentDependencies(database, async () => {
              throw new Error("native process interrupted");
            }),
            vaultId,
          ),
        /native process interrupted/u,
      );
      assert.equal((await listPendingVaultDeletions(database)).length, 1);
      sqlite.close();
      sqlite = undefined;

      sqlite = new DatabaseSync(databasePath);
      database = sqliteAdapter(sqlite);
      await migratePublicDatabase(database);
      const pendingAfterRestart = await listPendingVaultDeletions(database);
      assert.equal(pendingAfterRestart.length, 1);
      assert.equal(pendingAfterRestart[0]?.vaultId, vaultId);
      assert.equal(pendingAfterRestart[0]?.type, "seed");
      assert.equal(
        typeof pendingAfterRestart[0]?.deletionRequestedAt,
        "number",
      );
      assert.deepEqual(await listAdmittedSigners(database), []);
      assert.deepEqual(
        await deleteManagedVault(
          persistentDependencies(database, async () => ({
            outcome: "completed",
          })),
          vaultId,
        ),
        { outcome: "deleted", finalized: "deleted" },
      );
      sqlite.close();
      sqlite = undefined;

      sqlite = new DatabaseSync(databasePath);
      database = sqliteAdapter(sqlite);
      await migratePublicDatabase(database);
      assert.deepEqual(await listPendingVaultDeletions(database), []);
      assert.equal(
        await readManagedVaultAccountSnapshot(database, vaultId),
        undefined,
      );
    } finally {
      sqlite?.close();
      rmSync(directory, { force: true, recursive: true });
    }
  });
});
