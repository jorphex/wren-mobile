import assert from "node:assert/strict";
import test from "node:test";

import { createWatchOnlyAccount } from "../domain/account";
import type { WatchAccountRemovalDependencies } from "./watchAccountRemoval";
import { removeWatchAccount } from "./watchAccountRemoval";

function harness(options: { selected: boolean; failRemoval?: boolean }) {
  const account = createWatchOnlyAccount(
    "0x0000000000000000000000000000000000000001",
  );
  const events: string[] = [];
  const dependencies: WatchAccountRemovalDependencies = {
    authority: {
      readSelectedAccountId: async () => (options.selected ? account.id : null),
      async withdrawAccount(candidate) {
        events.push(`withdraw:${candidate.id}`);
        return { scope: "account", accountId: candidate.id, withdrawn: true };
      },
      async withdrawVault() {
        throw new Error("not used");
      },
      async restoreAccount(candidate) {
        events.push(`restore:${candidate.id}`);
      },
    },
    async beginTransition() {
      events.push("begin");
      return {
        async mutate(operation) {
          events.push("mutate");
          return operation();
        },
        async reconcileCommitted(read) {
          events.push("reconcile");
          await read();
        },
        async finish() {
          events.push("finish");
        },
        async abort() {
          events.push("abort");
        },
      };
    },
    async remove() {
      events.push("remove");
      if (options.failRemoval) throw new Error("remove failed");
      return { outcome: "removed" };
    },
    async readReconciliationSnapshot() {
      return {
        managedVaults: [],
        operationalSigners: [],
        selectedSigner: null,
        preservedVaultIds: [],
        deletingVaultIds: [],
        occupiedAddresses: [account.address.toLowerCase()],
        selectedChainAuthority: {
          chainId: "eip155:1",
          configFingerprint: `0x${"00".repeat(32)}`,
        },
      };
    },
    notifyCommitted() {
      events.push("notify");
    },
  };
  return { account, dependencies, events };
}

test("withdraws selected authority before watch removal and reconciles", async () => {
  const { account, dependencies, events } = harness({ selected: true });
  assert.equal(
    (await removeWatchAccount(dependencies, account)).outcome,
    "removed",
  );
  assert.deepEqual(events, [
    "begin",
    `withdraw:${account.id}`,
    "mutate",
    "remove",
    "reconcile",
    "finish",
    "notify",
  ]);
});

test("restores selected authority when persistence fails before commit", async () => {
  const { account, dependencies, events } = harness({
    selected: true,
    failRemoval: true,
  });
  await assert.rejects(() => removeWatchAccount(dependencies, account));
  assert.deepEqual(events, [
    "begin",
    `withdraw:${account.id}`,
    "mutate",
    "remove",
    "mutate",
    `restore:${account.id}`,
    "abort",
  ]);
});
