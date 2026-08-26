import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const ADMITTED_FEE_EDIT_EXECUTION =
  /\bexecuteAdmitted(?:NativeTransfer|ContractCall|Erc20Transfer)FeeEdit\b/u;

function sourceFiles(root: string): readonly string[] {
  return readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    const path = join(root, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return entry.isFile() && /\.(?:ts|tsx)$/u.test(entry.name) ? [path] : [];
  });
}

test("fee-edit execution is activated only by the qualification runtime", () => {
  const productionSources = [
    ...sourceFiles("app"),
    ...sourceFiles("src/application"),
  ]
    .filter((path) => !/\.test\.tsx?$/u.test(path))
    .filter(
      (path) =>
        path !== "src/application/nativeTransferExecution.ts" &&
        path !== "src/application/contractCallExecution.ts" &&
        path !== "src/application/erc20TransferExecution.ts" &&
        path !== "src/application/transactionExecutionRuntime.native.ts",
    );
  for (const path of productionSources) {
    assert.doesNotMatch(
      readFileSync(path, "utf8"),
      ADMITTED_FEE_EDIT_EXECUTION,
      `${path} must not activate an admitted-only fee-edit rail`,
    );
  }
  const runtime = readFileSync(
    "src/application/transactionExecutionRuntime.native.ts",
    "utf8",
  );
  assert.match(runtime, ADMITTED_FEE_EDIT_EXECUTION);
  assert.match(runtime, /status\.qualificationBuild !== true/u);
  assert.match(runtime, /status\.canEditEip1559Fees !== true/u);
  const preparation = readFileSync(
    "src/application/eip1559FeeEditRuntime.native.ts",
    "utf8",
  );
  assert.match(preparation, /WrenVaultModule\.qualificationBuild !== true/u);
  assert.match(preparation, /status\.canEditEip1559Fees !== true/u);
});

test("native fee-edit activation requires an explicit parser implementation", () => {
  for (const path of [
    "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/AndroidVaultCoordinator.kt",
    "modules/wren-vault/ios/IOSVaultCoordinator.swift",
  ]) {
    assert.equal(statSync(path).isFile(), true);
    assert.doesNotMatch(
      readFileSync(path, "utf8"),
      /feeEdit/u,
      `${path} has no native fee-edit parser yet`,
    );
  }
});
