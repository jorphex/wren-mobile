import assert from "node:assert/strict";
import test from "node:test";

import {
  EARN_WORKFLOW_CHAIN_IDS,
  EARN_WORKFLOW_CATALOG,
  EARN_WORKFLOW_POLICY_VERSION,
  EarnWorkflowPolicyError,
  deriveEarnWorkflowStep,
  earnWorkflowObservedAsset,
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

test("derives only the pinned Desktop catalog and exact direct-route calldata", () => {
  assert.deepEqual(EARN_WORKFLOW_CHAIN_IDS, [
    "eip155:1",
    "eip155:8453",
    "eip155:747474",
  ]);
  assert.deepEqual(
    EARN_WORKFLOW_CATALOG.map(({ id, chainId }) => [id, chainId]),
    [
      ["ethereum-yvusd", "eip155:1"],
      ["ethereum-yvusds-1", "eip155:1"],
      ["ethereum-yvweth-1", "eip155:1"],
      ["ethereum-ybold", "eip155:1"],
      ["base-yvusdc-h", "eip155:8453"],
      ["katana-yvvbusdc", "eip155:747474"],
      ["katana-yvvbeth", "eip155:747474"],
      ["katana-yvvbusdt", "eip155:747474"],
    ],
  );
  assert.equal(Object.isFrozen(EARN_WORKFLOW_CATALOG), true);
  const direct = deriveEarnWorkflowStep(request(), owner, "action");
  assert.equal(direct.chainId, "eip155:1");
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

test("pins Base and Katana direct approval, withdrawal, and max-redeem routes", () => {
  for (const [vaultId, chainId, token] of [
    [
      "base-yvusdc-h",
      "eip155:8453",
      "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    ],
    [
      "katana-yvvbusdc",
      "eip155:747474",
      "0x203A662b0BD271A6ed5a60EdFbd04bFce608FD36",
    ],
    [
      "katana-yvvbeth",
      "eip155:747474",
      "0xEE7D8BCFb72bC1880D0Cf19822eB0A2e6577aB62",
    ],
    [
      "katana-yvvbusdt",
      "eip155:747474",
      "0x2DCa96907fde857dd3D816880A0df407eeB2D2F2",
    ],
  ] as const) {
    const deposit = deriveEarnWorkflowStep(
      request({ vaultId }),
      owner,
      "action",
    );
    assert.equal(deposit.chainId, chainId);
    assert.equal(deposit.approval?.token, token);
    assert.match(deposit.data, /^0x6e553f65/u);
    const withdraw = deriveEarnWorkflowStep(
      request({ vaultId, action: "withdraw" }),
      owner,
      "action",
    );
    assert.match(withdraw.data, /^0xb460af94/u);
    const redeem = deriveEarnWorkflowStep(
      request({ vaultId, action: "withdraw", stage: "redeem" }),
      owner,
      "action",
    );
    assert.match(redeem.data, /^0xba087652/u);
  }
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
  assert.deepEqual(earnWorkflowObservedAsset(yBoldExit), {
    address: "0x23346B04a7f55b8760E5860AA5A77383D63491cD",
    decimals: 18,
  });
  const baseDeposit = deriveEarnWorkflowStep(
    request({ vaultId: "base-yvusdc-h" }),
    owner,
    "action",
  );
  assert.deepEqual(earnWorkflowObservedAsset(baseDeposit), {
    address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    decimals: 6,
  });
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
  const maxUnlock = deriveEarnWorkflowStep(
    request({
      vaultId: "ethereum-yvusd",
      variantId: "locked",
      action: "withdraw",
      stage: "locked-unlock-redeem",
    }),
    owner,
    "action",
  );
  assert.match(maxUnlock.data, /^0xba087652/u);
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

test("rejects routes outside the exact pinned matrix and unsafe shapes", () => {
  for (const invalid of [
    request({ vaultId: "base-yvusdc-h", variantId: "locked" }),
    request({ vaultId: "katana-yvvbusdc", stage: "locked-unlock" }),
    request({
      vaultId: "katana-yvvbusdc",
      action: "withdraw",
      stage: "locked-unlock-redeem",
    }),
    request({ vaultId: "base-yvusdc-h", stage: "redeem" }),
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
