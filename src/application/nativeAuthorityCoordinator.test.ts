import assert from "node:assert/strict";
import { describe, test } from "node:test";

import type { VaultReconciliationSnapshot, VaultStatus } from "../ports/vault";
import { NativeAuthorityCoordinator } from "./nativeAuthorityCoordinator";

const snapshot = (deleting = false): VaultReconciliationSnapshot => ({
  managedVaults: [
    {
      vaultId: "0123456789abcdef0123456789abcdef",
      accountType: "seed",
      deleting,
      admittedSigners: [],
    },
  ],
  operationalSigners: [],
  selectedSigner: null,
  preservedVaultIds: ["0123456789abcdef0123456789abcdef"],
  deletingVaultIds: deleting ? ["0123456789abcdef0123456789abcdef"] : [],
  occupiedAddresses: [],
  selectedChainAuthority: {
    chainId: "eip155:1",
    configFingerprint: `0x${"12".repeat(32)}`,
  },
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((next) => {
    resolve = next;
  });
  return { promise, resolve };
}

const status: VaultStatus = {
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

describe("native authority coordinator", () => {
  test("does not let a delayed active snapshot reconcile after deleting state invalidates it", async () => {
    const delayed = deferred<VaultReconciliationSnapshot>();
    const reconciled: VaultReconciliationSnapshot[] = [];
    const coordinator = new NativeAuthorityCoordinator({
      async lock() {},
      async reconcile(value) {
        reconciled.push(value);
        return { recoverableVaultIds: [], pendingBackupVaultIds: [] };
      },
      async getStatus() {
        return status;
      },
    });

    const stale = coordinator.reconcileIfCurrent(() => delayed.promise);
    const lock = coordinator.lockAndInvalidate();
    delayed.resolve(snapshot(false));
    await lock;
    const deleting = await coordinator.reconcileIfCurrent(async () =>
      snapshot(true),
    );

    assert.equal(deleting.outcome, "reconciled");
    assert.deepEqual(await stale, { outcome: "stale", epoch: 0 });
    assert.deepEqual(reconciled, [snapshot(true)]);
  });

  test("locks and invalidates authority when a snapshot read is corrupt", async () => {
    let locks = 0;
    const coordinator = new NativeAuthorityCoordinator({
      async lock() {
        locks += 1;
      },
      async reconcile() {
        return { recoverableVaultIds: [], pendingBackupVaultIds: [] };
      },
      async getStatus() {
        return status;
      },
    });
    await assert.rejects(() =>
      coordinator.reconcileIfCurrent(async () => {
        throw new Error("corrupt snapshot");
      }),
    );
    assert.equal(locks, 1);
    assert.deepEqual(
      await coordinator.reconcileIfCurrent(async () => snapshot()),
      {
        outcome: "reconciled",
        epoch: 1,
        reconciliation: { recoverableVaultIds: [], pendingBackupVaultIds: [] },
      },
    );
  });

  test("fences lifecycle reconciliation until a committed transition finishes", async () => {
    let reads = 0;
    const reconciled: VaultReconciliationSnapshot[] = [];
    const coordinator = new NativeAuthorityCoordinator({
      async lock() {},
      async reconcile(value) {
        reconciled.push(value);
        return { recoverableVaultIds: [], pendingBackupVaultIds: [] };
      },
      async getStatus() {
        return status;
      },
    });

    const transition = await coordinator.beginLockedTransition();
    assert.deepEqual(
      await coordinator.reconcileIfCurrent(async () => {
        reads += 1;
        return snapshot(false);
      }),
      { outcome: "stale", epoch: 1 },
    );
    await transition.reconcileCommitted(async () => snapshot(true));
    await transition.finish();

    assert.equal(reads, 0);
    assert.deepEqual(reconciled, [snapshot(true)]);
  });

  test("background invalidation supersedes an in-flight committed mutation", async () => {
    const mutation = deferred<void>();
    let committed = false;
    let locks = 0;
    const reconciled: VaultReconciliationSnapshot[] = [];
    const coordinator = new NativeAuthorityCoordinator({
      async lock() {
        locks += 1;
      },
      async reconcile(value) {
        reconciled.push(value);
        return { recoverableVaultIds: [], pendingBackupVaultIds: [] };
      },
      async getStatus() {
        return status;
      },
    });
    const transition = await coordinator.beginLockedTransition();
    const pendingMutation = transition.mutate(async () => {
      committed = true;
      await mutation.promise;
    });
    await Promise.resolve();

    const backgroundLock = coordinator.lockAndInvalidate();
    mutation.resolve();
    await assert.rejects(() => pendingMutation);
    await backgroundLock;
    await transition.abort();

    assert.equal(committed, true);
    assert.equal(locks, 2);
    assert.deepEqual(reconciled, []);
  });

  test("lifecycle lock waits for a suspended native transition to settle", async () => {
    const mutation = deferred<void>();
    let locks = 0;
    const reconciled: VaultReconciliationSnapshot[] = [];
    const coordinator = new NativeAuthorityCoordinator({
      async lock() {
        locks += 1;
      },
      async reconcile(value) {
        reconciled.push(value);
        return { recoverableVaultIds: [], pendingBackupVaultIds: [] };
      },
      async getStatus() {
        return status;
      },
    });
    const transition = await coordinator.beginLockedTransition();
    const pendingMutation = transition.mutate(async () => mutation.promise);
    await Promise.resolve();

    const backgroundLock = coordinator.lockForLifecycle();
    await assert.rejects(() => coordinator.beginLockedTransition());
    assert.equal(locks, 1);

    mutation.resolve();
    await pendingMutation;
    await transition.reconcileCommitted(async () => snapshot(true));
    await transition.finish();
    await backgroundLock;

    assert.equal(locks, 2);
    assert.deepEqual(reconciled, [snapshot(true)]);
    assert.equal(
      (await coordinator.reconcileIfCurrent(async () => snapshot(false)))
        .outcome,
      "reconciled",
    );
  });

  test("lifecycle lock is immediate and blocks transitions without an owner", async () => {
    const locked = deferred<void>();
    let locks = 0;
    const coordinator = new NativeAuthorityCoordinator({
      async lock() {
        locks += 1;
        await locked.promise;
      },
      async reconcile() {
        return { recoverableVaultIds: [], pendingBackupVaultIds: [] };
      },
      async getStatus() {
        return status;
      },
    });

    const backgroundLock = coordinator.lockForLifecycle();
    await Promise.resolve();
    assert.equal(locks, 1);
    await assert.rejects(() => coordinator.beginLockedTransition());
    locked.resolve();
    await backgroundLock;
    assert.equal(locks, 1);
  });

  test("explicit post-auth reconciliation republishes authority cleared by lifecycle lock", async () => {
    let admitted: VaultReconciliationSnapshot | undefined = snapshot();
    const coordinator = new NativeAuthorityCoordinator({
      async lock() {
        admitted = undefined;
      },
      async reconcile(value) {
        admitted = value;
        return { recoverableVaultIds: [], pendingBackupVaultIds: [] };
      },
      async getStatus() {
        return status;
      },
    });

    await coordinator.lockForLifecycle();
    assert.equal(admitted, undefined);
    await coordinator.reconcileCurrent(async () => snapshot());

    assert.deepEqual(admitted, snapshot());
  });

  test("notifies lifecycle consumers only after the lifecycle lock is withdrawn", async () => {
    const locked = deferred<void>();
    const coordinator = new NativeAuthorityCoordinator({
      async lock() {
        await locked.promise;
      },
      async reconcile() {
        return { recoverableVaultIds: [], pendingBackupVaultIds: [] };
      },
      async getStatus() {
        return status;
      },
    });
    let reconcileOutcome: string | undefined;
    const reconciled = deferred<void>();
    coordinator.subscribeStatus(() => {
      void coordinator
        .reconcileIfCurrent(async () => snapshot())
        .then((result) => {
          reconcileOutcome = result.outcome;
          reconciled.resolve();
        });
    });

    const backgroundLock = coordinator.lockForLifecycle();
    locked.resolve();
    await backgroundLock;
    await reconciled.promise;

    assert.equal(reconcileOutcome, "reconciled");
  });

  test("waits without spinning when admission reconciliation meets a transition", async () => {
    let reads = 0;
    let settled = false;
    const coordinator = new NativeAuthorityCoordinator({
      async lock() {},
      async reconcile() {
        return { recoverableVaultIds: [], pendingBackupVaultIds: [] };
      },
      async getStatus() {
        return status;
      },
    });
    const transition = await coordinator.beginLockedTransition();
    const pending = coordinator
      .reconcileCurrent(async () => {
        reads += 1;
        return snapshot();
      })
      .then((result) => {
        settled = true;
        return result;
      });

    await Promise.resolve();
    assert.equal(settled, false);
    assert.equal(reads, 0);
    await transition.finish();
    await pending;

    assert.equal(settled, true);
    assert.equal(reads, 1);
  });

  test("publishes status invalidation after transition settlement", async () => {
    const coordinator = new NativeAuthorityCoordinator({
      async lock() {},
      async reconcile() {
        return { recoverableVaultIds: [], pendingBackupVaultIds: [] };
      },
      async getStatus() {
        return status;
      },
    });
    let events = 0;
    const unsubscribe = coordinator.subscribeStatus(() => {
      events += 1;
    });

    const transition = await coordinator.beginLockedTransition();
    assert.equal(events, 0);
    await transition.finish();
    assert.equal(events, 1);
    await coordinator.lockAndInvalidate();
    assert.equal(events, 2);
    unsubscribe();
    await coordinator.lockAndInvalidate();
    assert.equal(events, 2);
  });

  test("can defer transition status until a native presenter has settled", async () => {
    const coordinator = new NativeAuthorityCoordinator({
      async lock() {},
      async reconcile() {
        return { recoverableVaultIds: [], pendingBackupVaultIds: [] };
      },
      async getStatus() {
        return status;
      },
    });
    let events = 0;
    coordinator.subscribeStatus(() => {
      events += 1;
    });

    const finished = await coordinator.beginLockedTransition({
      publishStatus: false,
    });
    await finished.finish();
    assert.equal(events, 0);
    coordinator.publishStatusChanged();
    assert.equal(events, 1);

    const aborted = await coordinator.beginLockedTransition({
      publishStatus: false,
    });
    await aborted.abort();
    assert.equal(events, 1);
    coordinator.publishStatusChanged();
    assert.equal(events, 2);

    const failed = await coordinator.beginLockedTransition({
      publishStatus: false,
    });
    await assert.rejects(() =>
      failed.reconcileCommitted(async () => {
        throw new Error("snapshot failed");
      }),
    );
    assert.equal(events, 2);
    coordinator.publishStatusChanged();
    assert.equal(events, 3);
  });

  test("publishes locked status when committed reconciliation fails", async () => {
    const coordinator = new NativeAuthorityCoordinator({
      async lock() {},
      async reconcile() {
        throw new Error("reconcile failed");
      },
      async getStatus() {
        return status;
      },
    });
    let events = 0;
    coordinator.subscribeStatus(() => {
      events += 1;
    });

    const transition = await coordinator.beginLockedTransition();
    await assert.rejects(() =>
      transition.reconcileCommitted(async () => snapshot()),
    );
    assert.equal(events, 1);
    await transition.abort();
    assert.equal(events, 1);
  });
});
