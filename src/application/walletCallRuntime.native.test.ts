import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const source = readFileSync(
  "src/application/walletCallRuntime.native.ts",
  "utf8",
);

test("production wallet-call composition remains qualification-only and SQLite-backed", () => {
  const qualification = source.indexOf("status.qualificationBuild !== true");
  const capability = source.indexOf("status.canExecuteWalletCalls !== true");
  const durableStore = source.indexOf(
    "const durableStatusStore = createSqliteWalletCallStatusAdapter",
    capability,
  );
  const execution = source.indexOf(
    "return await executeQualifiedWalletCallsWithNativeSession",
    capability,
  );
  assert.ok(qualification >= 0);
  assert.ok(capability > qualification);
  assert.ok(durableStore > capability);
  assert.ok(execution > durableStore);
  assert.doesNotMatch(source, /AsyncStorage|WalletCallStatusStore/u);
});

test("durably associates before submission and cancels all active work", () => {
  const association = source.indexOf(
    "const result = await attachWalletCallOperation",
  );
  const submission = source.indexOf(
    "const result = await submitProductionSignedTransaction",
  );
  assert.ok(association >= 0);
  assert.ok(submission > association);
  assert.match(source, /activeControllers/u);
  assert.match(source, /controller\.abort\(\)/u);
  assert.match(source, /router\.cancelPending\(\)/u);
  assert.match(source, /cancelProductionTransactionExecution/u);
});

test("ordinary transaction execution admits exact Mainnet, Base, and Sepolia chains", () => {
  const transactionHandler = source.slice(
    source.indexOf("createProductionWalletConnectTransactionHandler"),
  );
  assert.match(transactionHandler, /chainId === "eip155:1"/u);
  assert.match(transactionHandler, /chainId === "eip155:8453"/u);
  assert.match(transactionHandler, /chainId === "eip155:11155111"/u);
});

test("WalletConnect fee pairs use the independent exact-source fee-edit rail", () => {
  const transactionHandler = source.slice(
    source.indexOf("createProductionWalletConnectTransactionHandler"),
  );
  assert.match(source, /"maxFeePerGas"/u);
  assert.match(source, /"maxPriorityFeePerGas"/u);
  assert.match(source, /if \(hasMaximum !== hasPriority\) return/u);
  assert.match(source, /maxPriorityFeePerGas > maxFeePerGas/u);
  assert.match(transactionHandler, /status\.canEditEip1559Fees !== true/u);
  assert.match(transactionHandler, /prepareNativeTransferFeeEditSource/u);
  assert.match(transactionHandler, /prepareContractCallFeeEditSource/u);
  assert.match(source, /createCurrentEip1559FeeEditPreparation/u);
  assert.match(transactionHandler, /executeAndSubmitContractCallFeeEdit/u);
  assert.match(transactionHandler, /discardEip1559FeeEditSource/u);
});
