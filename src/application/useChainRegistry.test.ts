import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

test("chain registry view state always rereads focused database authority", async () => {
  const source = await readFile(
    new URL("./useChainRegistry.ts", import.meta.url),
    "utf8",
  );

  assert.match(source, /readChainRegistry\(database\)/u);
  assert.match(source, /subscribeToChainRegistry/u);
  assert.match(source, /requestGeneration !== generation\.current/u);
  assert.match(source, /focused\.current = false/u);
  assert.match(source, /generation\.current \+= 1/u);
  assert.match(source, /unsubscribe\(\)/u);
  assert.doesNotMatch(source, /setSelectedEvmChain|selectHomeChain/u);
});
