import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";

test("dormant ERC-20 review is evidence-only and transfer-shaped", async () => {
  const source = await readFile(
    fileURLToPath(new URL("./DormantErc20TransferReview.tsx", import.meta.url)),
    "utf8",
  );
  for (const label of [
    "Token",
    "Token contract",
    "Network",
    "From",
    "Send to",
    "Amount",
    "Maximum native fee",
    "Token balance after",
    "Native balance after maximum fee",
    "Valid until",
    "Token Max uses the exact fresh token balance",
    "metadata not verified by Wren",
  ]) {
    assert.match(source, new RegExp(label));
  }
  assert.doesNotMatch(
    source,
    /RpcRouter|build.*Preflight|executeProduction|router\.|WrenButton/,
  );
});
