import assert from "node:assert/strict";
import test from "node:test";

import { createEarnWorkflowReviewDescriptor } from "./earnWorkflowSigning";

const OWNER = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";

test("Earn review descriptor uses the exact action parameter unit and fixed target role", () => {
  const cases = [
    [
      {
        vaultId: "ethereum-yvusds-1",
        variantId: "direct",
        action: "deposit",
        stage: "single",
        amountBaseUnits: "7",
      },
      "Deposit",
      "USDS",
      18,
      "vault",
    ],
    [
      {
        vaultId: "ethereum-yvusds-1",
        variantId: "direct",
        action: "withdraw",
        stage: "single",
        amountBaseUnits: "7",
      },
      "Withdraw",
      "USDS",
      18,
      "vault",
    ],
    [
      {
        vaultId: "ethereum-yvusd",
        variantId: "locked",
        action: "deposit",
        stage: "single",
        amountBaseUnits: "7",
      },
      "Deposit",
      "USDC",
      6,
      "periphery",
    ],
    [
      {
        vaultId: "ethereum-yvusd",
        variantId: "locked",
        action: "withdraw",
        stage: "locked-unlock",
        amountBaseUnits: "7",
      },
      "Withdraw",
      "yvUSD",
      6,
      "companion",
    ],
    [
      {
        vaultId: "ethereum-yvusd",
        variantId: "locked",
        action: "start-cooldown",
        stage: "single",
        amountBaseUnits: "7",
      },
      "Start cooldown",
      "Locked yvUSD",
      6,
      "companion",
    ],
    [
      {
        vaultId: "ethereum-ybold",
        variantId: "direct",
        action: "stake",
        stage: "single",
        amountBaseUnits: "7",
      },
      "Stake",
      "yBOLD",
      18,
      "companion",
    ],
    [
      {
        vaultId: "ethereum-ybold",
        variantId: "staked",
        action: "deposit",
        stage: "single",
        amountBaseUnits: "7",
      },
      "Deposit",
      "BOLD",
      18,
      "periphery",
    ],
    [
      {
        vaultId: "ethereum-ybold",
        variantId: "staked",
        action: "withdraw",
        stage: "single",
        amountBaseUnits: "7",
      },
      "Withdraw",
      "ysyBOLD",
      18,
      "periphery",
    ],
  ] as const;
  for (const [request, label, symbol, decimals, role] of cases) {
    const descriptor = createEarnWorkflowReviewDescriptor(
      request,
      "action",
      OWNER,
    );
    assert.equal(descriptor.actionLabel, label);
    assert.equal(descriptor.symbol, symbol);
    assert.equal(descriptor.decimals, decimals);
    assert.equal(descriptor.targetRole, role);
    assert.equal(descriptor.amountBaseUnits, "7");
  }
});

test("Earn approval descriptor follows the exact token whose allowance changes", () => {
  const stake = createEarnWorkflowReviewDescriptor(
    {
      vaultId: "ethereum-ybold",
      variantId: "direct",
      action: "stake",
      stage: "single",
      amountBaseUnits: "7",
    },
    "approval-exact",
    OWNER,
  );
  assert.deepEqual(
    { label: stake.actionLabel, symbol: stake.symbol, role: stake.targetRole },
    { label: "Approve exact allowance", symbol: "yBOLD", role: "vault" },
  );
  const exit = createEarnWorkflowReviewDescriptor(
    {
      vaultId: "ethereum-ybold",
      variantId: "staked",
      action: "withdraw",
      stage: "single",
      amountBaseUnits: "7",
    },
    "approval-reset",
    OWNER,
  );
  assert.deepEqual(
    { label: exit.actionLabel, symbol: exit.symbol, role: exit.targetRole },
    { label: "Reset allowance", symbol: "ysyBOLD", role: "companion" },
  );
});
