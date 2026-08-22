import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

import { getAddress } from "ethers";

import type { SQLiteDatabase } from "expo-sqlite";

import type { ManagedVaultAccountSnapshot } from "../adapters/sqlite/secretAccounts";
import { createSecretAccount } from "../domain/account";
import { NativeAuthorityCoordinator } from "./nativeAuthorityCoordinator";
import {
  DERIVED_SEED_ACCOUNT_DERIVATION_ENABLED,
  DerivedSeedAccountSettlementPendingError,
  deriveAdmittedSeedAccount,
  deriveSeedAccount,
  selectSeedAccountDerivation,
  type AdmittedSeedAccountDerivationRuntime,
} from "./nativeSeedAccountDerivation";

const vaultId = "01".repeat(16);
const address = `0x${"ab".repeat(20)}`;

function snapshot(
  accounts = [
    createSecretAccount({
      type: "seed",
      vaultId,
      address,
      derivationPath: "m/44'/60'/0'/0/0",
    }),
  ],
): ManagedVaultAccountSnapshot {
  return Object.freeze({
    vault: Object.freeze({
      vaultId,
      type: "seed" as const,
      deletionRequestedAt: null,
    }),
    accounts: Object.freeze(accounts),
  });
}

describe("native seed account derivation", () => {
  test("production derivation uses the shared locked authority operation", () => {
    const source = readFileSync(
      "src/application/nativeSeedAccountDerivation.ts",
      "utf8",
    );
    assert.match(source, /runWithNativeAuthority: <Result>/u);
    assert.match(source, /runNativeAuthoritySnapshotOperation\(/u);
    assert.match(
      source,
      /transition\.mutate\(\(\) => runtime\.native\.deriveSeedAccount/u,
    );
  });

  test("the production false gate touches neither database nor native", async () => {
    let accessed = false;
    const database = new Proxy(
      {},
      {
        get() {
          accessed = true;
          throw new Error("database access");
        },
      },
    ) as SQLiteDatabase;

    assert.equal(DERIVED_SEED_ACCOUNT_DERIVATION_ENABLED, false);
    assert.equal(accessed, false);
    await assert.rejects(() => deriveSeedAccount(database, { vaultId }));
    assert.equal(accessed, false);
  });

  test("uses the numeric lowest unused account number and admits only after exact native metadata", async () => {
    const existing = [
      createSecretAccount({
        type: "seed",
        vaultId,
        address,
        derivationPath: "m/44'/60'/0'/0/0",
      }),
      createSecretAccount({
        type: "seed",
        vaultId,
        address: `0x${"cd".repeat(20)}`,
        derivationPath: "m/44'/60'/0'/0/2",
      }),
    ];
    const admitted: string[] = [];
    const calls: unknown[] = [];
    const runtime: AdmittedSeedAccountDerivationRuntime = {
      native: {
        async deriveSeedAccount(request) {
          calls.push(request);
          return {
            outcome: "derived",
            vaultId: request.vaultId,
            index: request.index,
            derivationPath: `m/44'/60'/0'/0/${request.index}`,
            address: getAddress(`0x${"ef".repeat(20)}`),
          };
        },
      },
      async readActiveSeedVault() {
        return snapshot(existing);
      },
      async admitDerivedSeedAccount(account) {
        admitted.push(account.id);
      },
      async reconcile() {
        return { recoverableVaultIds: [], pendingBackupVaultIds: [] };
      },
      notifyAccountRegistryChanged() {},
    };

    const result = await deriveAdmittedSeedAccount(runtime, { vaultId });
    assert.equal(result.outcome, "derived");
    assert.equal(result.accountNumber, 2);
    assert.deepEqual(calls, [{ vaultId, index: 1 }]);
    assert.equal(admitted.length, 1);
  });

  test("cancellation after preflight reconciliation does not admit or publish", async () => {
    let mutations = 0;
    let reconciliations = 0;
    const runtime: AdmittedSeedAccountDerivationRuntime = {
      native: {
        async deriveSeedAccount() {
          return { outcome: "cancelled" };
        },
      },
      async readActiveSeedVault() {
        return snapshot();
      },
      async admitDerivedSeedAccount() {
        mutations += 1;
      },
      async reconcile() {
        reconciliations += 1;
        return { recoverableVaultIds: [], pendingBackupVaultIds: [] };
      },
      notifyAccountRegistryChanged() {
        mutations += 1;
      },
    };
    assert.deepEqual(await deriveAdmittedSeedAccount(runtime, { vaultId }), {
      outcome: "cancelled",
    });
    assert.equal(mutations, 0);
    assert.equal(reconciliations, 1);
  });

  test("serializes reconcile, native derive, admission, and refresh", async () => {
    let firstNativeStarted: (() => void) | undefined;
    let releaseFirstNative: (() => void) | undefined;
    const firstStarted = new Promise<void>((resolve) => {
      firstNativeStarted = resolve;
    });
    const releaseFirst = new Promise<void>((resolve) => {
      releaseFirstNative = resolve;
    });
    const events: string[] = [];
    const runtime: AdmittedSeedAccountDerivationRuntime = {
      native: {
        async deriveSeedAccount(request) {
          events.push(`native:${request.index}`);
          if (request.index === 0) {
            firstNativeStarted?.();
            await releaseFirst;
          }
          return {
            outcome: "derived",
            vaultId: request.vaultId,
            index: request.index,
            derivationPath: `m/44'/60'/0'/0/${request.index}`,
            address: getAddress(
              `0x${(request.index === 0 ? "ef" : "12").repeat(20)}`,
            ),
          };
        },
      },
      async readActiveSeedVault() {
        events.push("read");
        return snapshot([]);
      },
      async admitDerivedSeedAccount(account) {
        events.push(`admit:${account.derivationPath}`);
      },
      async reconcile() {
        events.push("reconcile");
        return { recoverableVaultIds: [], pendingBackupVaultIds: [] };
      },
      notifyAccountRegistryChanged() {
        events.push("notify");
      },
    };

    const first = deriveAdmittedSeedAccount(runtime, {
      vaultId,
      accountNumber: 1,
    });
    await firstStarted;
    const second = deriveAdmittedSeedAccount(runtime, {
      vaultId,
      accountNumber: 2,
    });
    await Promise.resolve();
    assert.deepEqual(events, ["reconcile", "read", "native:0"]);

    releaseFirstNative?.();
    await Promise.all([first, second]);
    assert.deepEqual(events, [
      "reconcile",
      "read",
      "native:0",
      "admit:m/44'/60'/0'/0/0",
      "reconcile",
      "notify",
      "reconcile",
      "read",
      "native:1",
      "admit:m/44'/60'/0'/0/1",
      "reconcile",
      "notify",
    ]);
  });

  test("publishes a committed admission even when native refresh fails", async () => {
    let admitted = false;
    let notified = false;
    let reconciliations = 0;
    const runtime: AdmittedSeedAccountDerivationRuntime = {
      native: {
        async deriveSeedAccount(request) {
          return {
            outcome: "derived",
            vaultId: request.vaultId,
            index: request.index,
            derivationPath: `m/44'/60'/0'/0/${request.index}`,
            address: getAddress(`0x${"ef".repeat(20)}`),
          };
        },
      },
      async readActiveSeedVault() {
        return snapshot([]);
      },
      async admitDerivedSeedAccount() {
        admitted = true;
      },
      async reconcile() {
        reconciliations += 1;
        if (reconciliations === 2) {
          throw new Error("native refresh unavailable");
        }
        return { recoverableVaultIds: [], pendingBackupVaultIds: [] };
      },
      notifyAccountRegistryChanged() {
        notified = true;
      },
    };

    await assert.rejects(
      () => deriveAdmittedSeedAccount(runtime, { vaultId, accountNumber: 1 }),
      (error) => {
        assert.ok(error instanceof DerivedSeedAccountSettlementPendingError);
        assert.equal(error.account.id.includes(address.toLowerCase()), false);
        assert.equal(error.account.type, "seed");
        return true;
      },
    );
    assert.equal(admitted, true);
    assert.equal(notified, true);
  });

  test("reports a locked post-commit settlement failure without repeating derivation", async () => {
    let nativeCalls = 0;
    let admissions = 0;
    let notifications = 0;
    const runtime: AdmittedSeedAccountDerivationRuntime = {
      native: {
        async deriveSeedAccount(request) {
          nativeCalls += 1;
          return {
            outcome: "derived",
            vaultId: request.vaultId,
            index: request.index,
            derivationPath: `m/44'/60'/0'/0/${request.index}`,
            address: getAddress(`0x${"ef".repeat(20)}`),
          };
        },
      },
      async readActiveSeedVault() {
        return snapshot([]);
      },
      async admitDerivedSeedAccount() {
        admissions += 1;
      },
      async reconcile() {
        return { recoverableVaultIds: [], pendingBackupVaultIds: [] };
      },
      async runWithNativeAuthority(operation) {
        const coordinator = new NativeAuthorityCoordinator({
          async lock() {},
          async reconcile() {
            return { recoverableVaultIds: [], pendingBackupVaultIds: [] };
          },
          async getStatus() {
            throw new Error("status unavailable");
          },
        });
        const transition = await coordinator.beginLockedTransition();
        await operation(transition);
        await transition.abort();
        throw new Error("post-commit settlement failed");
      },
      notifyAccountRegistryChanged() {
        notifications += 1;
      },
    };

    let committedAccountId: string | undefined;
    await assert.rejects(
      deriveAdmittedSeedAccount(runtime, { vaultId, accountNumber: 1 }),
      (error) => {
        assert.ok(error instanceof DerivedSeedAccountSettlementPendingError);
        committedAccountId = error.account.id;
        return true;
      },
    );
    assert.match(committedAccountId ?? "", /^local:/u);
    assert.equal(nativeCalls, 1);
    assert.equal(admissions, 1);
    assert.equal(notifications, 1);
  });

  test("rejects an unresolved activation before native derivation", async () => {
    let nativeCalls = 0;
    const runtime: AdmittedSeedAccountDerivationRuntime = {
      native: {
        async deriveSeedAccount() {
          nativeCalls += 1;
          return { outcome: "cancelled" };
        },
      },
      async readActiveSeedVault() {
        throw new Error("must not read");
      },
      async admitDerivedSeedAccount() {
        throw new Error("must not admit");
      },
      async reconcile() {
        throw new Error("must not reconcile");
      },
      async requireNoPendingActivation() {
        throw new Error("activation pending");
      },
      notifyAccountRegistryChanged() {},
    };
    await assert.rejects(
      deriveAdmittedSeedAccount(runtime, { vaultId }),
      /activation pending/u,
    );
    assert.equal(nativeCalls, 0);
  });

  test("fails closed for malformed native output, duplicate commands, and authority drift", async () => {
    const runtime: AdmittedSeedAccountDerivationRuntime = {
      native: {
        async deriveSeedAccount(request) {
          return {
            outcome: "derived",
            vaultId: request.vaultId,
            index: request.index + 1,
            derivationPath: "m/44'/60'/0'/0/1",
            address,
          };
        },
      },
      async readActiveSeedVault() {
        return snapshot();
      },
      async admitDerivedSeedAccount() {
        throw new Error("authority drift");
      },
      async reconcile() {
        return { recoverableVaultIds: [], pendingBackupVaultIds: [] };
      },
      notifyAccountRegistryChanged() {},
    };
    await assert.rejects(() => deriveAdmittedSeedAccount(runtime, { vaultId }));
    assert.throws(() => selectSeedAccountDerivation(snapshot(), 1));
  });
});
