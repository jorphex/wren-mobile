import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const port = readFileSync("src/ports/vault.ts", "utf8");
const moduleContract = readFileSync(
  "modules/wren-vault/src/WrenVaultModule.ts",
  "utf8",
);
const webModule = readFileSync(
  "modules/wren-vault/src/WrenVaultModule.web.ts",
  "utf8",
);
const adapter = readFileSync("src/adapters/nativeVault/vault.ts", "utf8");
const runtime = readFileSync(
  "src/application/earnWorkflowRuntime.native.ts",
  "utf8",
);
const coordinator = readFileSync(
  "src/application/earnWorkflowExecutionCoordinator.ts",
  "utf8",
);

test("Earn exposes only exact operation-scoped native review cancellation", () => {
  assert.match(
    port,
    /cancelEarnWorkflow\(operationId: string\): Promise<void>/u,
  );
  assert.match(
    moduleContract,
    /cancelEarnWorkflowSigningFlowAsync\(operationId: string\): Promise<void>/u,
  );
  assert.match(webModule, /cancelEarnWorkflowSigningFlowAsync/u);
  assert.match(adapter, /\^txop:\[0-9a-f\]\{32\}\$/u);
  assert.match(adapter, /cancelEarnWorkflowSigningFlowAsync\(operationId\)/u);
  assert.doesNotMatch(adapter, /cancelEarnWorkflow[\s\S]{0,300}lockAsync/u);
});

test("Earn runtime withdraws RPC and the exact admitted native review on every lifecycle abort", () => {
  assert.match(runtime, /AppState\.addEventListener\("change"/u);
  assert.match(runtime, /state !== "active"/u);
  assert.match(runtime, /options\.signal\?\.addEventListener\("abort"/u);
  assert.match(runtime, /request\.contractCall\.operationId/u);
  assert.match(runtime, /rpc\.cancelPending\(\)/u);
  assert.match(runtime, /nativeVault\.cancelEarnWorkflow\(operationId\)/u);
  assert.match(runtime, /cancelNativeReview: cancel/u);
  assert.doesNotMatch(runtime, /nativeVault\.lock|lockAsync/u);
  assert.match(coordinator, /Promise\.race\(\[work, aborted\]\)/u);
  assert.match(coordinator, /void work\.catch\(\(\) => undefined\)/u);
});
