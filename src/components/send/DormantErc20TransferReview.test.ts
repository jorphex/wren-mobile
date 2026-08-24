import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";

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
  const [source, presentation] = await Promise.all([
    readFile(
      fileURLToPath(new URL("../../../app/send/index.tsx", import.meta.url)),
      "utf8",
    ),
    readFile(
      fileURLToPath(new URL("./Erc20SendPresentation.tsx", import.meta.url)),
      "utf8",
    ),
  ]);
  const flow = source.slice(source.indexOf("function Erc20SendScreen"));
  assert.match(flow, /reResolveEnsObservation/u);
  assert.match(flow, /buildProductionErc20TransferPreflight/u);
  assert.match(flow, /executeAndSubmitErc20Transfer/u);
  assert.match(presentation, /preflight\.nativeFeeCoverage\.maximumFee/u);
  assert.doesNotMatch(presentation, /preflight\.tokenBalance\.after/u);
  assert.doesNotMatch(
    presentation,
    /preflight\.nativeFeeCoverage\.remainingMinimum/u,
  );
  assert.doesNotMatch(presentation, /preflight\.rail\.evidence\.expiresAtMs/u);
  assert.match(flow, /AppState\.addEventListener\("change"/u);
  assert.match(flow, /cancelProductionTransactionExecution/u);
  assert.match(flow, /appIsActive\.current/u);
  assert.doesNotMatch(flow, /executeAndSubmitNativeTransfer/u);
});
