import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { createSecretAccount, type SecretAccount } from "../domain/account";
import type { VaultReconciliationSnapshot } from "../ports/vault";
import {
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

type Boundary =
  | "withdraw-account"
  | "withdraw-vault"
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
  } = {},
) {
  let failure = options.fail;
  let accounts: SecretAccount[] = [first, second];
  let pending = false;
  let exists = true;
  let reconcileCount = 0;
  const calls: string[] = [];
  const snapshot = (): VaultReconciliationSnapshot =>
    Object.freeze({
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
      const current = accounts.find((item) => item.id === account.id);
      if (!current)
        return Object.freeze({ outcome: "already-removed" as const });
      if (accounts.length <= 1) throw new Error("final signer");
      accounts = accounts.filter((item) => item.id !== account.id);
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
    authority: {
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
      async withdrawVault(vault, scopedAccounts) {
        calls.push("withdraw-vault");
        if (options.fail === "withdraw-vault")
          throw new Error("withdraw failed");
        return Object.freeze({
          scope: "vault" as const,
          vaultId: vault.vaultId,
          accountIds: Object.freeze(
            scopedAccounts.map((account) => account.id).sort(),
          ),
          withdrawn: true as const,
        });
      },
    },
    native: {
      async beginTransition() {
        calls.push("lock");
        if (failure === "lock") throw new Error("lock failed");
        let active = true;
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
    assert.deepEqual(state.calls.slice(0, 10), [
      "lock",
      "withdraw-account",
      "remove",
      "snapshot",
      "reconcile",
      "lock",
      "withdraw-account",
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
  });

  test("background supersession after intent keeps deletion pending and never reaches phase two", async () => {
    const state = fixture({ supersedeDuringIntent: true });

    await assert.rejects(() => deleteManagedVault(state.dependencies, vaultId));

    assert.equal(state.pending, true);
    assert.equal(state.exists, true);
    assert.equal(state.calls.includes("delete"), false);
    assert.equal(state.calls.includes("finalize"), false);
    assert.equal(state.calls.includes("abort"), true);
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
      }
    }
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
});
