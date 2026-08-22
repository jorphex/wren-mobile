import assert from "node:assert/strict";
import { test } from "node:test";

import { createWatchOnlyAccount } from "../domain/account";
import type { VaultReconciliationSnapshot } from "../ports/vault";
import {
  AccountSelectionSettlementPendingError,
  coordinateAccountSelection,
  type AccountSelectionDependencies,
} from "./accountRegistry";
import { PendingAccountActivationRequiredError } from "./pendingAccountActivationError";

const first = createWatchOnlyAccount(
  "0x0000000000000000000000000000000000000001",
);
const second = createWatchOnlyAccount(
  "0x0000000000000000000000000000000000000002",
);
const reconciliation = Object.freeze({
  managedVaults: Object.freeze([]),
  deletingVaultIds: Object.freeze([]),
  operationalSigners: Object.freeze([]),
  preservedVaultIds: Object.freeze([]),
  occupiedAddresses: Object.freeze([
    first.address.toLowerCase(),
    second.address.toLowerCase(),
  ]),
  selectedSigner: null,
  selectedChainAuthority: Object.freeze({
    chainId: "eip155:1" as const,
    configFingerprint: `0x${"11".repeat(32)}` as `0x${string}`,
  }),
}) satisfies VaultReconciliationSnapshot;

function fixture() {
  const events: string[] = [];
  let selected = first;
  const dependencies: AccountSelectionDependencies = {
    async readRegistry() {
      events.push("read");
      return Object.freeze({
        accounts: Object.freeze([first, second]),
        selected,
      });
    },
    async persistSelection(expected, next) {
      events.push(`persist:${expected}:${next}`);
      if (selected.id !== expected) throw new Error("stale");
      selected = next === second.id ? second : first;
    },
    async beginNativeTransition() {
      events.push("lock");
      return {
        async mutate(operation) {
          events.push("mutate");
          return operation();
        },
        async reconcileCommitted(readSnapshot) {
          events.push("reconcile");
          await readSnapshot();
        },
        async finish() {
          events.push("finish");
        },
        async abort() {
          events.push("abort");
        },
      };
    },
    async withdrawWalletConnect(expected) {
      events.push(`withdraw:${expected}`);
      return Object.freeze({
        accountId: expected,
        localAuthorityDenied: true,
        topics: Object.freeze(["topic"]),
        remoteDisconnect: "scheduled",
      });
    },
    async restoreWalletConnect(expected) {
      events.push(`restore:${expected}`);
    },
    async readReconciliationSnapshot() {
      events.push("snapshot");
      return reconciliation;
    },
    async readPendingActivation() {
      return null;
    },
    async clearPendingActivation(accountId) {
      events.push(`clear:${accountId}`);
    },
    notifyCommitted() {
      events.push("notify");
    },
  };
  return { dependencies, events };
}

test("account selection fences old authority before its atomic commit", async () => {
  const { dependencies, events } = fixture();
  const result = await coordinateAccountSelection(dependencies, second.id);
  assert.equal(result.selected?.id, second.id);
  assert.deepEqual(events, [
    "read",
    "lock",
    `withdraw:${first.id}`,
    "mutate",
    `persist:${first.id}:${second.id}`,
    "reconcile",
    "snapshot",
    "finish",
    "read",
    `clear:${second.id}`,
    "notify",
  ]);
});

test("first Watch activation reconciles locked native authority without WalletConnect withdrawal", async () => {
  const { dependencies, events } = fixture();
  dependencies.readRegistry = async () => {
    events.push("read");
    return Object.freeze({ accounts: Object.freeze([first]), selected: first });
  };

  const result = await coordinateAccountSelection(dependencies, first.id);
  assert.equal(result.selected?.id, first.id);
  assert.deepEqual(events, [
    "read",
    "lock",
    "reconcile",
    "snapshot",
    "finish",
    "read",
    `clear:${first.id}`,
  ]);
});

test("already-selected activation retries committed reconciliation without WalletConnect withdrawal", async () => {
  const { dependencies, events } = fixture();
  let reconciliations = 0;
  dependencies.readReconciliationSnapshot = async () => {
    events.push("snapshot");
    reconciliations += 1;
    if (reconciliations === 1) throw new Error("settlement unavailable");
    return reconciliation;
  };

  await assert.rejects(
    coordinateAccountSelection(dependencies, first.id),
    /settlement unavailable/u,
  );
  assert.equal(events.includes(`withdraw:${first.id}`), false);
  await coordinateAccountSelection(dependencies, first.id);
  assert.equal(events.includes(`withdraw:${first.id}`), false);
  assert.equal(events.at(-1), `clear:${first.id}`);
});

test("a different pending activation rejects selection before authority side effects", async () => {
  const { dependencies, events } = fixture();
  dependencies.readPendingActivation = async () => second.id;
  await assert.rejects(
    coordinateAccountSelection(dependencies, first.id),
    (error) =>
      error instanceof PendingAccountActivationRequiredError &&
      error.accountId === second.id,
  );
  assert.deepEqual(events, ["read"]);
});

test("account selection rejects a proof for another account before mutation", async () => {
  const { dependencies, events } = fixture();
  dependencies.withdrawWalletConnect = async () => ({
    accountId: second.id,
    localAuthorityDenied: true,
    topics: [],
    remoteDisconnect: "not-needed",
  });
  await assert.rejects(
    coordinateAccountSelection(dependencies, second.id),
    /withdrawal proof/u,
  );
  assert.deepEqual(events, ["read", "lock", "abort", `restore:${first.id}`]);
});

test("a committed selection notifies even when native reconciliation fails", async () => {
  const { dependencies, events } = fixture();
  dependencies.readReconciliationSnapshot = async () => {
    events.push("snapshot-failed");
    throw new Error("native snapshot unavailable");
  };
  await assert.rejects(
    coordinateAccountSelection(dependencies, second.id),
    (error) => {
      assert.ok(error instanceof AccountSelectionSettlementPendingError);
      assert.equal(error.accountId, second.id);
      return true;
    },
  );
  assert.deepEqual(events.slice(-3), ["snapshot-failed", "abort", "notify"]);
});

test("a post-commit transition rejection reports the exact selected public account", async () => {
  const { dependencies, events } = fixture();
  dependencies.beginNativeTransition = async () => {
    events.push("lock");
    return {
      async mutate(operation) {
        events.push("mutate");
        await operation();
        throw new Error("transition superseded after commit");
      },
      async reconcileCommitted() {
        throw new Error("must not reconcile");
      },
      async finish() {},
      async abort() {
        events.push("abort");
      },
    };
  };
  await assert.rejects(
    coordinateAccountSelection(dependencies, second.id),
    (error) => {
      assert.ok(error instanceof AccountSelectionSettlementPendingError);
      assert.equal(error.accountId, second.id);
      return true;
    },
  );
  assert.equal(events.includes(`restore:${first.id}`), false);
  assert.deepEqual(events.slice(-2), ["abort", "notify"]);
});

test("a precommit failure restores the prior WalletConnect configuration", async () => {
  const { dependencies, events } = fixture();
  const persist = dependencies.persistSelection;
  dependencies.persistSelection = async (expected, next) => {
    events.push("persist-failed");
    throw new Error(`failed ${expected} ${next}`);
  };
  await assert.rejects(
    coordinateAccountSelection(dependencies, second.id),
    /failed/u,
  );
  assert.deepEqual(events.slice(-3), [
    "persist-failed",
    "abort",
    `restore:${first.id}`,
  ]);

  dependencies.persistSelection = persist;
  assert.equal(
    (await coordinateAccountSelection(dependencies, second.id)).selected?.id,
    second.id,
  );
});
