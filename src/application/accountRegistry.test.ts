import assert from "node:assert/strict";
import { test } from "node:test";

import { createWatchOnlyAccount } from "../domain/account";
import type { VaultReconciliationSnapshot } from "../ports/vault";
import {
  coordinateAccountSelection,
  type AccountSelectionDependencies,
} from "./accountRegistry";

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
    "notify",
  ]);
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
    /native snapshot unavailable/u,
  );
  assert.deepEqual(events.slice(-3), ["snapshot-failed", "abort", "notify"]);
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
