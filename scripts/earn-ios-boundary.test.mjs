import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

function read(path) {
  return readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
}

describe("iOS dormant Earn signing boundary", () => {
  const module = read("modules/wren-vault/ios/WrenVaultModule.swift");

  it("keeps the independent literal-false gate before outer parsing", () => {
    assert.match(
      module,
      /private static let distributionEarnWorkflowSigningFlowsEnabled = false/,
    );
    assert.match(
      module,
      /private static let qualificationEarnWorkflowSigningFlowsEnabled = false/,
    );
    assert.match(
      module,
      /private static let earnWorkflowSigningFlowsEnabled =\s*distributionEarnWorkflowSigningFlowsEnabled \|\| qualificationEarnWorkflowSigningFlowsEnabled/,
    );
    const entry = module.indexOf('AsyncFunction("earnWorkflow")');
    const gate = module.indexOf(
      "guard Self.earnWorkflowSigningFlowsEnabled else",
      entry,
    );
    const parse = module.indexOf(
      "IOSEarnWorkflowRequestParser.parse(request)",
      entry,
    );
    assert.ok(entry >= 0 && gate > entry && parse > gate);
    assert.match(module, /E_EARN_WORKFLOW_UNAVAILABLE/);
  });
});
