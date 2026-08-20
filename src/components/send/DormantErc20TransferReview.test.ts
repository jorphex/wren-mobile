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

test("disabled token sending is an honest boundary state rather than an error", async () => {
  const source = await readFile(
    fileURLToPath(new URL("../../../app/send/index.tsx", import.meta.url)),
    "utf8",
  );
  const boundary = source.slice(
    source.indexOf('if (routeAsset.kind !== "native")'),
    source.indexOf(
      "return (",
      source.indexOf('if (routeAsset.kind !== "native")') + 1,
    ),
  );
  assert.match(source, /Token sending is unavailable in this build/u);
  assert.match(source, /This token route is invalid/u);
  assert.match(source, /No transfer was created/u);
  assert.match(source, /kind="empty"/u);
  assert.doesNotMatch(boundary, /execute|preflight/u);
});
