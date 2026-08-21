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

test("token sending is qualification-only and distribution stays an honest boundary", async () => {
  const source = await readFile(
    fileURLToPath(new URL("../../../app/send/index.tsx", import.meta.url)),
    "utf8",
  );
  const boundary = source.slice(
    source.indexOf('if (routeAsset.kind === "erc20")'),
    source.indexOf(
      "<Erc20SendScreen",
      source.indexOf('if (routeAsset.kind === "erc20")') + 1,
    ),
  );
  assert.match(source, /Token sending is unavailable in this build/u);
  assert.match(source, /This token route is invalid/u);
  assert.match(source, /No transfer was created/u);
  assert.match(source, /kind="empty"/u);
  assert.match(boundary, /vault\.status\.qualificationBuild !== true/u);
  assert.match(boundary, /vault\.status\.canTransferErc20 !== true/u);
  assert.doesNotMatch(boundary, /executeAndSubmitErc20Transfer|RpcRouter/u);
});

test("qualification token flow re-resolves ENS and uses exact preflight and durable execution", async () => {
  const source = await readFile(
    fileURLToPath(new URL("../../../app/send/index.tsx", import.meta.url)),
    "utf8",
  );
  const flow = source.slice(
    source.indexOf("function Erc20SendScreen"),
    source.indexOf("function SendCanvas"),
  );
  assert.match(flow, /reResolveEnsObservation/u);
  assert.match(flow, /buildProductionErc20TransferPreflight/u);
  assert.match(flow, /executeAndSubmitErc20Transfer/u);
  assert.match(flow, /preflight\.tokenBalance\.after/u);
  assert.match(flow, /preflight\.nativeFeeCoverage\.maximumFee/u);
  assert.match(flow, /preflight\.nativeFeeCoverage\.remainingMinimum/u);
  assert.match(flow, /preflight\.rail\.evidence\.expiresAtMs/u);
  assert.match(flow, /AppState\.addEventListener\("change"/u);
  assert.match(flow, /cancelProductionTransactionExecution/u);
  assert.match(flow, /appIsActive\.current/u);
  assert.doesNotMatch(flow, /executeAndSubmitNativeTransfer/u);
});
