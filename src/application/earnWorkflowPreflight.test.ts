import assert from "node:assert/strict";
import test from "node:test";

import {
  deriveEarnWorkflowStep,
  earnWorkflowObservedAsset,
  type EarnWorkflowProfile,
} from "../domain/earnWorkflow";
import {
  EarnWorkflowPreflightError,
  createEarnWorkflowPreflight,
} from "./earnWorkflowPreflight";

const owner = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
const fingerprint = `0x${"11".repeat(32)}` as const;
const blockHash = `0x${"22".repeat(32)}` as const;

function request(overrides: Record<string, unknown> = {}) {
  return {
    vaultId: "ethereum-yvusds-1",
    variantId: "direct",
    action: "deposit",
    stage: "single",
    amountBaseUnits: "7",
    ...overrides,
  };
}

function evidence(
  requestCandidate: ReturnType<typeof request>,
  profile: EarnWorkflowProfile,
  overrides: Record<string, unknown> = {},
) {
  const step = deriveEarnWorkflowStep(requestCandidate, owner, profile);
  const observedAsset = earnWorkflowObservedAsset(step);
  const allowance =
    profile === "approval-reset"
      ? "1"
      : profile === "approval-exact"
        ? "0"
        : (step.approval?.amountBaseUnits ?? 0n).toString();
  const root = {
    phase: "earn-workflow-fresh-evidence",
    observedAtMs: 1_000,
    expiresAtMs: 61_000,
    authority: {
      accountId: "local:account",
      accountAddress: owner,
      chainId: step.chainId,
      rpcConfigFingerprint: fingerprint,
    },
    finalAuthority: {
      accountId: "local:account",
      accountAddress: owner,
      chainId: step.chainId,
      rpcConfigFingerprint: fingerprint,
    },
    anchor: { number: "0x10", hash: blockHash },
    allowance: step.approval
      ? {
          token: step.approval.token,
          spender: step.approval.spender,
          owner,
          valueBaseUnits: allowance,
        }
      : null,
    asset: {
      token: observedAsset.address,
      decimals: observedAsset.decimals,
      codeHash: `0x${"44".repeat(32)}`,
    },
    position: {
      assetBalanceBaseUnits: "20",
      variantSharesBaseUnits: "20",
      cooldownSharesBaseUnits: "0",
      cooldownStatus: "none",
    },
    capacity: {
      maxDepositBaseUnits: "20",
      maxWithdrawBaseUnits: "20",
      maxRedeemBaseUnits: "20",
    },
    simulation: {
      from: owner,
      target: step.target,
      data: step.data,
      blockHash,
      succeeded: true,
    },
  };
  const position =
    overrides.position && typeof overrides.position === "object"
      ? { ...root.position, ...(overrides.position as Record<string, unknown>) }
      : root.position;
  const capacity =
    overrides.capacity && typeof overrides.capacity === "object"
      ? { ...root.capacity, ...(overrides.capacity as Record<string, unknown>) }
      : root.capacity;
  return { ...root, ...overrides, position, capacity };
}

function errorCode(code: EarnWorkflowPreflightError["code"]) {
  return (error: unknown) =>
    error instanceof EarnWorkflowPreflightError && error.code === code;
}

test("requires new serial reset, exact-approval, then action evidence", () => {
  const candidate = request();
  const reset = createEarnWorkflowPreflight(
    candidate,
    "approval-reset",
    evidence(candidate, "approval-reset"),
    () => 1_001,
  );
  const exact = createEarnWorkflowPreflight(
    candidate,
    "approval-exact",
    evidence(candidate, "approval-exact"),
    () => 1_002,
  );
  const action = createEarnWorkflowPreflight(
    candidate,
    "action",
    evidence(candidate, "action"),
    () => 1_003,
  );
  assert.equal(reset.confirmable, false);
  assert.equal(exact.step.profile, "approval-exact");
  assert.equal(action.step.profile, "action");
  assert.notEqual(reset.step.data, exact.step.data);
  assert.notEqual(exact.step.data, action.step.data);

  // A prior profile cannot be reused for a later step, even if it remains live.
  assert.throws(
    () =>
      createEarnWorkflowPreflight(
        candidate,
        "approval-exact",
        evidence(candidate, "approval-reset"),
        () => 1_004,
      ),
    errorCode("evidence-mismatch"),
  );
  assert.throws(
    () =>
      createEarnWorkflowPreflight(
        candidate,
        "action",
        evidence(candidate, "approval-exact"),
        () => 1_004,
      ),
    errorCode("evidence-mismatch"),
  );
});

test("fresh evidence binds both authority reads, anchor, simulation, and expiry", () => {
  const candidate = request();
  const base = evidence(candidate, "action");
  assert.throws(
    () =>
      createEarnWorkflowPreflight(
        candidate,
        "action",
        {
          ...base,
          finalAuthority: { ...base.finalAuthority, accountId: "other" },
        },
        () => 1_001,
      ),
    errorCode("authority-changed"),
  );
  assert.throws(
    () =>
      createEarnWorkflowPreflight(
        candidate,
        "action",
        { ...base, asset: { ...base.asset, decimals: 6 } },
        () => 1_001,
      ),
    errorCode("evidence-mismatch"),
  );
  assert.throws(
    () =>
      createEarnWorkflowPreflight(
        candidate,
        "action",
        {
          ...base,
          simulation: { ...base.simulation, blockHash: `0x${"33".repeat(32)}` },
        },
        () => 1_001,
      ),
    errorCode("evidence-mismatch"),
  );
  assert.throws(
    () => createEarnWorkflowPreflight(candidate, "action", base, () => 61_001),
    errorCode("expired"),
  );
  assert.throws(
    () =>
      createEarnWorkflowPreflight(
        candidate,
        "action",
        { ...base, expiresAtMs: 62_001 },
        () => 1_001,
      ),
    errorCode("invalid-request"),
  );
});

test("requires action-specific capacity and cooldown evidence", () => {
  const locked = request({
    vaultId: "ethereum-yvusd",
    variantId: "locked",
    action: "withdraw",
    stage: "locked-unlock",
  });
  const lockedEvidence = evidence(locked, "action", {
    allowance: null,
    position: {
      variantSharesBaseUnits: "7",
      cooldownSharesBaseUnits: "7",
      cooldownStatus: "withdrawal-window",
    },
  });
  assert.doesNotThrow(() =>
    createEarnWorkflowPreflight(locked, "action", lockedEvidence, () => 1_001),
  );

  const start = request({
    vaultId: "ethereum-yvusd",
    variantId: "locked",
    action: "start-cooldown",
  });
  assert.doesNotThrow(() =>
    createEarnWorkflowPreflight(
      start,
      "action",
      evidence(start, "action", { allowance: null }),
      () => 1_001,
    ),
  );
  for (const position of [
    {
      variantSharesBaseUnits: "7",
      cooldownSharesBaseUnits: "7",
      cooldownStatus: "expired",
    },
    {
      variantSharesBaseUnits: "7",
      cooldownSharesBaseUnits: "7",
      cooldownStatus: "none",
    },
  ]) {
    assert.throws(
      () =>
        createEarnWorkflowPreflight(
          start,
          "action",
          evidence(start, "action", { allowance: null, position }),
          () => 1_001,
        ),
      errorCode("evidence-mismatch"),
    );
  }
  assert.throws(
    () =>
      createEarnWorkflowPreflight(
        locked,
        "action",
        {
          ...lockedEvidence,
          position: {
            ...lockedEvidence.position,
            cooldownStatus: "cooling-down",
          },
        },
        () => 1_001,
      ),
    errorCode("evidence-mismatch"),
  );

  const cancel = request({
    vaultId: "ethereum-yvusd",
    variantId: "locked",
    action: "cancel-cooldown",
    amountBaseUnits: "0",
  });
  assert.throws(
    () =>
      createEarnWorkflowPreflight(
        cancel,
        "action",
        evidence(cancel, "action"),
        () => 1_001,
      ),
    errorCode("evidence-mismatch"),
  );
  assert.doesNotThrow(() =>
    createEarnWorkflowPreflight(
      cancel,
      "action",
      evidence(cancel, "action", {
        allowance: null,
        position: {
          variantSharesBaseUnits: "0",
          cooldownSharesBaseUnits: "7",
          cooldownStatus: "cooling-down",
        },
      }),
      () => 1_001,
    ),
  );
});

test("binds Base/Katana route chain and uses share capacity only for redeem", () => {
  const base = request({
    vaultId: "base-yvusdc-h",
    action: "withdraw",
    stage: "redeem",
  });
  assert.doesNotThrow(() =>
    createEarnWorkflowPreflight(
      base,
      "action",
      evidence(base, "action"),
      () => 1_001,
    ),
  );
  const crossChain = evidence(base, "action");
  assert.throws(
    () =>
      createEarnWorkflowPreflight(
        base,
        "action",
        {
          ...crossChain,
          authority: { ...crossChain.authority, chainId: "eip155:747474" },
          finalAuthority: {
            ...crossChain.finalAuthority,
            chainId: "eip155:747474",
          },
        },
        () => 1_001,
      ),
    errorCode("evidence-mismatch"),
  );
  assert.throws(
    () =>
      createEarnWorkflowPreflight(
        base,
        "action",
        evidence(base, "action", {
          capacity: { maxRedeemBaseUnits: "6" },
        }),
        () => 1_001,
      ),
    errorCode("evidence-mismatch"),
  );
});

test("rejects the deferred locked asset exit even when a caller supplies invented proof", () => {
  const exit = request({
    vaultId: "ethereum-yvusd",
    variantId: "locked",
    action: "withdraw",
    stage: "locked-asset-exit",
  });
  const inventedProof = {
    phase: "earn-workflow-locked-unlock-predecessor",
    receipt: { status: "success" },
  };
  assert.throws(
    () =>
      createEarnWorkflowPreflight(
        exit,
        "action",
        evidence(request(), "action"),
        () => 1_001,
      ),
    errorCode("invalid-request"),
  );
  assert.throws(
    () =>
      createEarnWorkflowPreflight(
        exit,
        "action",
        evidence(request(), "action", { predecessor: inventedProof }),
        () => 1_001,
      ),
    errorCode("invalid-request"),
  );
});

test("rejects unpinned, malformed, and non-exact fresh evidence", () => {
  const candidate = request();
  const base = evidence(candidate, "action");
  for (const invalid of [
    { ...base, phase: "wrong" },
    { ...base, allowance: { ...base.allowance, valueBaseUnits: "08" } },
    { ...base, simulation: { ...base.simulation, target: owner } },
    { ...base, anchor: { ...base.anchor, hash: `0x${"GG".repeat(32)}` } },
    { ...base, extra: true },
  ]) {
    assert.throws(
      () =>
        createEarnWorkflowPreflight(candidate, "action", invalid, () => 1_001),
      (error: unknown) => error instanceof EarnWorkflowPreflightError,
    );
  }
});
