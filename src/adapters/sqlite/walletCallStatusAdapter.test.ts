import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import { migratePublicDatabase } from "./migrations";
import { readWalletCallOperationStatus } from "./walletCallOperations";
import { createSqliteWalletCallStatusAdapter } from "./walletCallStatusAdapter";
import { sqliteAdapter as sqlite } from "./testing/sqliteAdapter";

test("SQLite wallet-call adapter admits pending and settles only off-chain failure", async () => {
  const source = new DatabaseSync(":memory:");
  const database = sqlite(source);
  await migratePublicDatabase(database);
  let nowSeconds = 1;
  const store = createSqliteWalletCallStatusAdapter(database, {
    nowSeconds: () => nowSeconds,
    randomBytes: async () => new Uint8Array(32).fill(1),
  });
  const scope = {
    topic: "a".repeat(64),
    account: "0xCD2a3d9F938E13CD947Ec05AbC7FE734Df8DD826",
    chainId: "eip155:1" as const,
    authorityExpiresAt: 60,
  };
  const admitted = await store.admit(scope, 1, "bundle");
  assert.equal(admitted.state, "admitted");
  if (admitted.state === "admitted") assert.equal(admitted.status.status, 100);
  nowSeconds = 2;
  const settled = await store.settle(scope, "bundle", 400);
  assert.equal(settled.state, "updated");
  assert.equal(
    (await readWalletCallOperationStatus(database, scope, "bundle", 3))?.status,
    400,
  );
  source.close();
});
