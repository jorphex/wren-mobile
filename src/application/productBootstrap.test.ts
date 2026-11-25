import assert from "node:assert/strict";
import test from "node:test";

import type { SQLiteDatabase } from "expo-sqlite";

import { bootstrapProductDatabase } from "./productBootstrap";

test("closes the connection before exposing initialization failure", async () => {
  const failure = new Error("migration failed");
  let closes = 0;
  const database = {
    async closeAsync() {
      closes += 1;
      throw new Error("close failed");
    },
  } as unknown as SQLiteDatabase;

  await assert.rejects(
    () =>
      bootstrapProductDatabase(database, async () => {
        throw failure;
      }),
    (error) => error === failure,
  );
  assert.equal(closes, 1);
});
