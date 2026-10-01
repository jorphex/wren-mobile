import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const source = async (path) =>
  readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("passive product routes do not import signing or submission authority", async () => {
  const paths = [
    "app/assets/index.tsx",
    "app/assets/add.tsx",
    "app/assets/manage.tsx",
    "app/assets/[contractAddress].tsx",
    "app/earn/index.tsx",
    "app/earn/[id].tsx",
  ];
  const forbidden =
    /adapters\/nativeVault|nativeTransferExecution|contractCallExecution|nativeTransferSubmission|contractCallSubmission|rawTransactionSubmission|eth_sendRawTransaction|eth_sendTransaction/u;
  for (const path of paths) {
    assert.doesNotMatch(await source(path), forbidden, path);
  }
});
