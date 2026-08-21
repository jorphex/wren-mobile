import { getAddress } from "ethers";

import {
  EARN_WORKFLOW_POLICY_VERSION,
  earnWorkflowObservedAsset,
  EarnWorkflowPolicyError,
  deriveEarnWorkflowStep,
  isEarnWorkflowChainId,
  type EarnWorkflowChainId,
  type EarnWorkflowProfile,
  type EarnWorkflowRequest,
  type EarnWorkflowStep,
} from "../domain/earnWorkflow";

export const MAX_EARN_WORKFLOW_EVIDENCE_TTL_MS = 60_000;

export type EarnWorkflowPreflightErrorCode =
  "invalid-request" | "expired" | "authority-changed" | "evidence-mismatch";

export class EarnWorkflowPreflightError extends Error {
  constructor(readonly code: EarnWorkflowPreflightErrorCode) {
    super(`Earn workflow preflight failed: ${code}`);
    this.name = "EarnWorkflowPreflightError";
  }
}

export interface EarnWorkflowFreshEvidence {
  readonly phase: "earn-workflow-fresh-evidence";
  readonly observedAtMs: number;
  readonly expiresAtMs: number;
  readonly authority: Readonly<{
    readonly accountId: string;
    readonly accountAddress: string;
    readonly chainId: EarnWorkflowChainId;
    readonly rpcConfigFingerprint: `0x${string}`;
  }>;
  /** A separate final reread, exact-equal to the producing authority. */
  readonly finalAuthority: Readonly<{
    readonly accountId: string;
    readonly accountAddress: string;
    readonly chainId: EarnWorkflowChainId;
    readonly rpcConfigFingerprint: `0x${string}`;
  }>;
  readonly anchor: Readonly<{
    readonly number: string;
    readonly hash: `0x${string}`;
  }>;
  /** Present only when this exact step consumes or changes an allowance. */
  readonly allowance: Readonly<{
    readonly token: string;
    readonly spender: string;
    readonly owner: string;
    readonly valueBaseUnits: string;
  }> | null;
  /** Fixed-policy ERC-20 identity observed at the same canonical block. */
  readonly asset: Readonly<{
    readonly token: string;
    readonly decimals: number;
    readonly codeHash: `0x${string}`;
  }>;
  readonly position: Readonly<{
    /** Exact token consumed by a deposit/stake step, when that route has one. */
    readonly assetBalanceBaseUnits: string;
    readonly variantSharesBaseUnits: string;
    readonly cooldownSharesBaseUnits: string;
    readonly cooldownStatus:
      "none" | "cooling-down" | "withdrawal-window" | "expired";
  }>;
  readonly capacity: Readonly<{
    readonly maxDepositBaseUnits: string;
    readonly maxWithdrawBaseUnits: string;
    readonly maxRedeemBaseUnits: string;
  }>;
  readonly simulation: Readonly<{
    readonly from: string;
    readonly target: string;
    readonly data: `0x${string}`;
    readonly blockHash: `0x${string}`;
    readonly succeeded: true;
  }>;
}

export interface EarnWorkflowPreflight {
  readonly kind: "earn-workflow-preflight";
  readonly confirmable: false;
  readonly policyVersion: typeof EARN_WORKFLOW_POLICY_VERSION;
  readonly chainId: EarnWorkflowChainId;
  readonly profile: EarnWorkflowProfile;
  readonly request: Readonly<EarnWorkflowRequest>;
  readonly step: Readonly<EarnWorkflowStep>;
  readonly anchor: Readonly<{
    readonly number: string;
    readonly hash: `0x${string}`;
  }>;
  readonly observedAtMs: number;
  readonly expiresAtMs: number;
}

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const HASH = /^0x[0-9a-f]{64}$/;
const QUANTITY = /^0x(?:0|[1-9a-f][0-9a-f]*)$/;
const AMOUNT = /^(?:0|[1-9][0-9]{0,77})$/;
const MAX_DATE_MILLISECONDS = 8_640_000_000_000_000;
const UINT256_MAX = (1n << 256n) - 1n;

function fail(code: EarnWorkflowPreflightErrorCode): never {
  throw new EarnWorkflowPreflightError(code);
}

function exactRecord(
  candidate: unknown,
  keys: readonly string[],
): Record<string, unknown> {
  try {
    if (
      !candidate ||
      typeof candidate !== "object" ||
      Array.isArray(candidate)
    ) {
      fail("invalid-request");
    }
    const prototype = Object.getPrototypeOf(candidate);
    const ownKeys = Reflect.ownKeys(candidate);
    if (
      (prototype !== Object.prototype && prototype !== null) ||
      ownKeys.length !== keys.length ||
      ownKeys.some((key) => typeof key !== "string" || !keys.includes(key))
    ) {
      fail("invalid-request");
    }
    const result = Object.create(null) as Record<string, unknown>;
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(candidate, key);
      if (!descriptor?.enumerable || !("value" in descriptor))
        fail("invalid-request");
      result[key] = descriptor.value;
    }
    return result;
  } catch (error) {
    if (error instanceof EarnWorkflowPreflightError) throw error;
    fail("invalid-request");
  }
}

function address(value: unknown): `0x${string}` {
  if (typeof value !== "string" || !ADDRESS.test(value))
    fail("invalid-request");
  try {
    const parsed = getAddress(value);
    if (parsed !== value) fail("invalid-request");
    return parsed as `0x${string}`;
  } catch (error) {
    if (error instanceof EarnWorkflowPreflightError) throw error;
    fail("invalid-request");
  }
}

function amount(value: unknown): bigint {
  if (typeof value !== "string" || !AMOUNT.test(value)) fail("invalid-request");
  const parsed = BigInt(value);
  if (parsed > UINT256_MAX) fail("invalid-request");
  return parsed;
}

function timestamp(value: unknown): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value <= 0 ||
    value > MAX_DATE_MILLISECONDS
  ) {
    fail("invalid-request");
  }
  return value;
}

function authority(value: unknown) {
  const record = exactRecord(value, [
    "accountId",
    "accountAddress",
    "chainId",
    "rpcConfigFingerprint",
  ]);
  if (
    typeof record.accountId !== "string" ||
    record.accountId.length < 1 ||
    record.accountId.length > 256 ||
    !isEarnWorkflowChainId(record.chainId) ||
    typeof record.rpcConfigFingerprint !== "string" ||
    !HASH.test(record.rpcConfigFingerprint)
  ) {
    fail("invalid-request");
  }
  return Object.freeze({
    accountId: record.accountId,
    accountAddress: address(record.accountAddress),
    chainId: record.chainId,
    rpcConfigFingerprint: record.rpcConfigFingerprint as `0x${string}`,
  });
}

function evidence(value: unknown): EarnWorkflowFreshEvidence {
  const root = exactRecord(value, [
    "phase",
    "observedAtMs",
    "expiresAtMs",
    "authority",
    "finalAuthority",
    "anchor",
    "allowance",
    "asset",
    "position",
    "capacity",
    "simulation",
  ]);
  if (root.phase !== "earn-workflow-fresh-evidence") fail("invalid-request");
  const observedAtMs = timestamp(root.observedAtMs);
  const expiresAtMs = timestamp(root.expiresAtMs);
  if (
    expiresAtMs <= observedAtMs ||
    expiresAtMs - observedAtMs > MAX_EARN_WORKFLOW_EVIDENCE_TTL_MS
  ) {
    fail("invalid-request");
  }
  const initial = authority(root.authority);
  const final = authority(root.finalAuthority);
  if (JSON.stringify(initial) !== JSON.stringify(final))
    fail("authority-changed");
  const anchor = exactRecord(root.anchor, ["number", "hash"]);
  if (
    typeof anchor.number !== "string" ||
    !QUANTITY.test(anchor.number) ||
    BigInt(anchor.number) > UINT256_MAX ||
    typeof anchor.hash !== "string" ||
    !HASH.test(anchor.hash)
  ) {
    fail("invalid-request");
  }
  const allowance =
    root.allowance === null
      ? null
      : exactRecord(root.allowance, [
          "token",
          "spender",
          "owner",
          "valueBaseUnits",
        ]);
  const asset = exactRecord(root.asset, ["token", "decimals", "codeHash"]);
  const position = exactRecord(root.position, [
    "assetBalanceBaseUnits",
    "variantSharesBaseUnits",
    "cooldownSharesBaseUnits",
    "cooldownStatus",
  ]);
  const capacity = exactRecord(root.capacity, [
    "maxDepositBaseUnits",
    "maxWithdrawBaseUnits",
    "maxRedeemBaseUnits",
  ]);
  const simulation = exactRecord(root.simulation, [
    "from",
    "target",
    "data",
    "blockHash",
    "succeeded",
  ]);
  if (
    typeof position.cooldownStatus !== "string" ||
    !["none", "cooling-down", "withdrawal-window", "expired"].includes(
      position.cooldownStatus,
    ) ||
    typeof simulation.data !== "string" ||
    simulation.data.length > 2_050 ||
    !/^0x(?:[0-9a-f]{2})*$/u.test(simulation.data) ||
    simulation.succeeded !== true ||
    typeof simulation.blockHash !== "string" ||
    !HASH.test(simulation.blockHash) ||
    typeof asset.decimals !== "number" ||
    !Number.isSafeInteger(asset.decimals) ||
    asset.decimals < 0 ||
    asset.decimals > 255 ||
    typeof asset.codeHash !== "string" ||
    !HASH.test(asset.codeHash)
  ) {
    fail("invalid-request");
  }
  return Object.freeze({
    phase: "earn-workflow-fresh-evidence" as const,
    observedAtMs,
    expiresAtMs,
    authority: initial,
    finalAuthority: final,
    anchor: Object.freeze({
      number: anchor.number,
      hash: anchor.hash as `0x${string}`,
    }),
    allowance:
      allowance === null
        ? null
        : Object.freeze({
            token: address(allowance.token),
            spender: address(allowance.spender),
            owner: address(allowance.owner),
            valueBaseUnits: amount(allowance.valueBaseUnits).toString(),
          }),
    asset: Object.freeze({
      token: address(asset.token),
      decimals: asset.decimals,
      codeHash: asset.codeHash as `0x${string}`,
    }),
    position: Object.freeze({
      assetBalanceBaseUnits: amount(position.assetBalanceBaseUnits).toString(),
      variantSharesBaseUnits: amount(
        position.variantSharesBaseUnits,
      ).toString(),
      cooldownSharesBaseUnits: amount(
        position.cooldownSharesBaseUnits,
      ).toString(),
      cooldownStatus:
        position.cooldownStatus as EarnWorkflowFreshEvidence["position"]["cooldownStatus"],
    }),
    capacity: Object.freeze({
      maxDepositBaseUnits: amount(capacity.maxDepositBaseUnits).toString(),
      maxWithdrawBaseUnits: amount(capacity.maxWithdrawBaseUnits).toString(),
      maxRedeemBaseUnits: amount(capacity.maxRedeemBaseUnits).toString(),
    }),
    simulation: Object.freeze({
      from: address(simulation.from),
      target: address(simulation.target),
      data: simulation.data as `0x${string}`,
      blockHash: simulation.blockHash as `0x${string}`,
      succeeded: true as const,
    }),
  });
}

function actionConditions(
  step: EarnWorkflowStep,
  current: EarnWorkflowFreshEvidence,
): void {
  if (step.profile !== "action") return;
  const shares = BigInt(current.position.variantSharesBaseUnits);
  const assetBalance = BigInt(current.position.assetBalanceBaseUnits);
  const cooldownShares = BigInt(current.position.cooldownSharesBaseUnits);
  const maxDeposit = BigInt(current.capacity.maxDepositBaseUnits);
  const maxWithdraw = BigInt(current.capacity.maxWithdrawBaseUnits);
  const amount = step.amountBaseUnits;
  if (step.action === "deposit") {
    if (maxDeposit < amount || assetBalance < amount) fail("evidence-mismatch");
  }
  if (step.action === "stake" && (shares < amount || maxDeposit < amount)) {
    fail("evidence-mismatch");
  }
  if (step.action === "withdraw") {
    if (
      step.stage === "locked-unlock" ||
      step.stage === "locked-unlock-redeem"
    ) {
      if (
        (step.stage === "locked-unlock-redeem"
          ? BigInt(current.capacity.maxRedeemBaseUnits) < amount
          : maxWithdraw < amount) ||
        current.position.cooldownStatus !== "withdrawal-window"
      ) {
        fail("evidence-mismatch");
      }
    } else if (step.variantId === "staked") {
      if (shares < amount) fail("evidence-mismatch");
    } else if (step.stage === "redeem") {
      if (
        shares < amount ||
        BigInt(current.capacity.maxRedeemBaseUnits) < amount
      ) {
        fail("evidence-mismatch");
      }
    } else if (maxWithdraw < amount) {
      fail("evidence-mismatch");
    }
  }
  if (
    step.action === "start-cooldown" &&
    (shares < amount ||
      current.position.cooldownSharesBaseUnits !== "0" ||
      current.position.cooldownStatus !== "none")
  ) {
    fail("evidence-mismatch");
  }
  const observedAsset = earnWorkflowObservedAsset(step);
  if (
    current.asset.token !== observedAsset.address ||
    current.asset.decimals !== observedAsset.decimals
  ) {
    fail("evidence-mismatch");
  }
  if (
    step.action === "cancel-cooldown" &&
    (cooldownShares === 0n || current.position.cooldownStatus === "none")
  ) {
    fail("evidence-mismatch");
  }
}

/**
 * Creates only an expiring, non-confirmable profile. It performs no I/O and
 * callers must discard it after a receipt, background event, or authority
 * change rather than promoting its calldata into a later step.
 */
export function createEarnWorkflowPreflight(
  requestCandidate: unknown,
  profile: EarnWorkflowProfile,
  evidenceCandidate: unknown,
  nowMs: () => number = Date.now,
): EarnWorkflowPreflight {
  const current = evidence(evidenceCandidate);
  let now: number;
  try {
    now = timestamp(nowMs());
  } catch (error) {
    if (error instanceof EarnWorkflowPreflightError) throw error;
    fail("invalid-request");
  }
  if (now < current.observedAtMs || now > current.expiresAtMs) fail("expired");
  let step: EarnWorkflowStep;
  try {
    step = deriveEarnWorkflowStep(
      requestCandidate,
      current.authority.accountAddress,
      profile,
    );
  } catch (error) {
    if (error instanceof EarnWorkflowPolicyError) fail("invalid-request");
    throw error;
  }
  if (
    current.authority.chainId !== step.chainId ||
    current.finalAuthority.chainId !== step.chainId ||
    (current.allowance !== null &&
      current.allowance.owner !== current.authority.accountAddress) ||
    current.simulation.from !== current.authority.accountAddress ||
    current.simulation.target !== step.target ||
    current.simulation.data !== step.data ||
    current.simulation.blockHash !== current.anchor.hash
  ) {
    fail("evidence-mismatch");
  }
  if (step.approval) {
    if (current.allowance === null) fail("evidence-mismatch");
    if (
      current.allowance.token !== step.approval.token ||
      current.allowance.spender !== step.approval.spender
    ) {
      fail("evidence-mismatch");
    }
    const allowance = BigInt(current.allowance.valueBaseUnits);
    if (profile === "approval-reset" && allowance === 0n)
      fail("evidence-mismatch");
    if (profile === "approval-exact" && allowance !== 0n)
      fail("evidence-mismatch");
    if (profile === "action" && allowance !== step.approval.amountBaseUnits) {
      fail("evidence-mismatch");
    }
  } else if (profile !== "action" || current.allowance !== null) {
    fail("evidence-mismatch");
  }
  actionConditions(step, current);
  return Object.freeze({
    kind: "earn-workflow-preflight" as const,
    confirmable: false as const,
    policyVersion: EARN_WORKFLOW_POLICY_VERSION,
    chainId: step.chainId,
    profile,
    request: Object.freeze({
      vaultId: step.vaultId,
      variantId: step.variantId,
      action: step.action,
      stage: step.stage,
      amountBaseUnits: step.amountBaseUnits.toString(),
    }),
    step,
    anchor: current.anchor,
    observedAtMs: current.observedAtMs,
    expiresAtMs: current.expiresAtMs,
  });
}
