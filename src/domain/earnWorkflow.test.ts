import assert from "node:assert/strict";
import test from "node:test";

import {
  EARN_WORKFLOW_CHAIN_ID,
  EARN_WORKFLOW_CATALOG,
  EARN_WORKFLOW_POLICY_VERSION,
  EarnWorkflowPolicyError,
  deriveEarnWorkflowStep,
} from "./earnWorkflow";

const owner = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";

function request(
  overrides: Partial<{
    vaultId: string;
    variantId: string;
    action: string;
    stage: string;
    amountBaseUnits: string;
  }> = {},
) {
  return {
    vaultId: "ethereum-yvusds-1",
    variantId: "direct",
    action: "deposit",
    stage: "single",
    amountBaseUnits: "7",
    ...overrides,
  };
}

function policyCode(code: EarnWorkflowPolicyError["code"]) {
  return (error: unknown) =>
    error instanceof EarnWorkflowPolicyError && error.code === code;
}

test("derives only pinned Ethereum-mainnet route calldata", () => {
  assert.deepEqual(
    EARN_WORKFLOW_CATALOG.map(({ id, chainId }) => [id, chainId]),
    [
      ["ethereum-yvusd", "eip155:1"],
      ["ethereum-yvusds-1", "eip155:1"],
      ["ethereum-yvweth-1", "eip155:1"],
      ["ethereum-ybold", "eip155:1"],
    ],
  );
  assert.equal(Object.isFrozen(EARN_WORKFLOW_CATALOG), true);
  const direct = deriveEarnWorkflowStep(request(), owner, "action");
  assert.equal(direct.chainId, EARN_WORKFLOW_CHAIN_ID);
  assert.equal(direct.policyVersion, EARN_WORKFLOW_POLICY_VERSION);
  assert.equal(direct.target, "0x182863131F9a4630fF9E27830d945B1413e347E8");
  assert.match(direct.data, /^0x6e553f65/u); // ERC-4626 deposit
  assert.deepEqual(direct.approval, {
    token: "0xdC035D45d973E3EC169d2276DDab16f1e407384F",
    spender: direct.target,
    amountBaseUnits: 7n,
  });

  const reset = deriveEarnWorkflowStep(request(), owner, "approval-reset");
  const exact = deriveEarnWorkflowStep(request(), owner, "approval-exact");
  assert.equal(reset.target, direct.approval?.token);
  assert.match(reset.data, /^0x095ea7b3/u);
  assert.notEqual(reset.data, exact.data);
  assert.equal(exact.target, direct.approval?.token);
});

test("models yvUSD and yBOLD routes without caller-controlled targets or loss", () => {
  const lockedDeposit = deriveEarnWorkflowStep(
    request({ vaultId: "ethereum-yvusd", variantId: "locked" }),
    owner,
    "action",
  );
  assert.equal(
    lockedDeposit.target,
    "0x7ba61c8e19414dcB8fe769a7Be63B508C8062bbA",
  );
  assert.match(lockedDeposit.data, /^0xdabeaecf/u); // zapIn

  const cooldown = deriveEarnWorkflowStep(
    request({
      vaultId: "ethereum-yvusd",
      variantId: "locked",
      action: "start-cooldown",
    }),
    owner,
    "action",
  );
  assert.match(cooldown.data, /^0x672e1fd8/u);

  const cancel = deriveEarnWorkflowStep(
    request({
      vaultId: "ethereum-yvusd",
      variantId: "locked",
      action: "cancel-cooldown",
      amountBaseUnits: "0",
    }),
    owner,
    "action",
  );
  assert.match(cancel.data, /^0x7674e44e$/u);

  const yBoldExit = deriveEarnWorkflowStep(
    request({
      vaultId: "ethereum-ybold",
      variantId: "staked",
      action: "withdraw",
    }),
    owner,
    "action",
  );
  assert.equal(yBoldExit.target, "0xE7099092533A3FB693Bb123cD96B8e53b4d83C58");
  assert.match(yBoldExit.data, /^0x77960e39/u); // zapOut
  assert.match(yBoldExit.data, /0{64}$/u); // fixed maxLoss = 0
});

test("admits locked unlock only and defers asset exit pending verified evidence", () => {
  const unlock = deriveEarnWorkflowStep(
    request({
      vaultId: "ethereum-yvusd",
      variantId: "locked",
      action: "withdraw",
      stage: "locked-unlock",
    }),
    owner,
    "action",
  );
  assert.match(unlock.data, /^0xb460af94/u);
  // The asset leg requires authoritative predecessor receipt evidence and a
  // newly quoted secondary amount; neither exists in this dormant foundation.
  assert.throws(
    () =>
      deriveEarnWorkflowStep(
        request({
          vaultId: "ethereum-yvusd",
          variantId: "locked",
          action: "withdraw",
          stage: "locked-asset-exit",
        }),
        owner,
        "action",
      ),
    policyCode("unsupported-route"),
  );
  assert.throws(
    () =>
      deriveEarnWorkflowStep(
        request({
          vaultId: "ethereum-yvusd",
          variantId: "locked",
          action: "withdraw",
        }),
        owner,
        "action",
      ),
    policyCode("unsupported-route"),
  );
});

test("rejects non-mainnet catalog entries and arbitrary or unsafe shapes", () => {
  for (const invalid of [
    request({ vaultId: "base-yvusdc-h" }),
    request({ vaultId: "katana-yvvbusdc" }),
    request({
      vaultId: "ethereum-ybold",
      variantId: "direct",
      action: "deposit",
    }),
    request({
      vaultId: "ethereum-ybold",
      variantId: "staked",
      action: "stake",
    }),
    request({
      vaultId: "ethereum-yvusd",
      variantId: "unlocked",
      action: "start-cooldown",
    }),
    request({ amountBaseUnits: "0" }),
    request({ amountBaseUnits: "01" }),
    request({ amountBaseUnits: (1n << 256n).toString() }),
    { ...request(), target: "0x0000000000000000000000000000000000000001" },
    { ...request(), data: "0x12345678" },
  ]) {
    assert.throws(
      () => deriveEarnWorkflowStep(invalid, owner, "action"),
      (error: unknown) => error instanceof EarnWorkflowPolicyError,
    );
  }
  assert.throws(
    () => deriveEarnWorkflowStep(request(), owner.toLowerCase(), "action"),
    policyCode("invalid-request"),
  );
});
