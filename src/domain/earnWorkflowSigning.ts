import { CONTRACT_CALL_PREFLIGHT_PROFILE } from "./contractCallPreflight";
import {
  verifyContractCallSigningResult,
  type ContractCallSigningAuthorization,
  type ContractCallSigningRequest,
} from "./contractCallExecution";
import {
  EARN_WORKFLOW_POLICY_VERSION,
  deriveEarnWorkflowStep,
  isEarnWorkflowChainId,
  type EarnWorkflowChainId,
  type EarnWorkflowProfile,
  type EarnWorkflowRequest,
} from "./earnWorkflow";
import { getEarnVariant, getEarnVault } from "./earn";

const WORKFLOW_ID = /^earnwf:[0-9a-f]{32}$/;
const HASH = /^0x[0-9a-f]{64}$/;
const DECIMAL = /^(?:0|[1-9][0-9]*)$/;
/** reset allowance, exact allowance, then fixed action — no other legs exist. */
export const MAX_EARN_WORKFLOW_STEPS = 3;

/**
 * Outer Earn metadata never replaces the full contract-call review contract.
 * Native implementations receive and finalize `contractCall` unchanged, then
 * return its existing result inside the small correlation wrapper below.
 */
export interface EarnWorkflowSigningRequest {
  readonly kind: "earnWorkflow";
  readonly phase: "earn-workflow-signing-request";
  readonly workflow: Readonly<{
    readonly workflowId: `earnwf:${string}`;
    readonly stepIndex: number;
    readonly stepProfile: EarnWorkflowProfile;
    readonly policyVersion: typeof EARN_WORKFLOW_POLICY_VERSION;
    readonly request: Readonly<EarnWorkflowRequest>;
    readonly authority: Readonly<{
      readonly accountId: string;
      readonly accountAddress: string;
      readonly chainId: EarnWorkflowChainId;
      readonly rpcConfigFingerprint: `0x${string}`;
    }>;
    /** Decimal number exactly as the nested contract-call review uses it. */
    readonly anchor: Readonly<{
      readonly number: string;
      readonly hash: `0x${string}`;
    }>;
  }>;
  /** The complete, existing native-review request: never a trimmed surrogate. */
  readonly contractCall: ContractCallSigningRequest;
}

export interface EarnWorkflowReviewDescriptor {
  readonly vaultName: string;
  readonly variantName: string;
  readonly actionLabel:
    | "Deposit"
    | "Withdraw"
    | "Stake"
    | "Start cooldown"
    | "Cancel cooldown"
    | "Reset allowance"
    | "Approve exact allowance";
  readonly amountBaseUnits: string;
  readonly symbol: string;
  readonly decimals: number;
  readonly targetRole: "asset-token" | "vault" | "companion" | "periphery";
}

export interface EarnWorkflowNativeResult {
  readonly workflowId: `earnwf:${string}`;
  readonly stepIndex: number;
  readonly contractCall: unknown;
}

export class EarnWorkflowSigningError extends Error {
  constructor(readonly code: "invalid-request" | "invalid-result") {
    super(`Earn workflow signing failed: ${code}`);
    this.name = "EarnWorkflowSigningError";
  }
}

function fail(code: EarnWorkflowSigningError["code"]): never {
  throw new EarnWorkflowSigningError(code);
}

function exactRecord(candidate: unknown, keys: readonly string[]) {
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate))
    fail("invalid-result");
  const prototype = Object.getPrototypeOf(candidate);
  const ownKeys = Reflect.ownKeys(candidate);
  if (
    (prototype !== Object.prototype && prototype !== null) ||
    ownKeys.length !== keys.length ||
    ownKeys.some((key) => typeof key !== "string" || !keys.includes(key))
  ) {
    fail("invalid-result");
  }
  const output = Object.create(null) as Record<string, unknown>;
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(candidate, key);
    if (!descriptor?.enumerable || !("value" in descriptor))
      fail("invalid-result");
    output[key] = descriptor.value;
  }
  return output;
}

function actionLabel(profile: EarnWorkflowProfile, action: string) {
  if (profile === "approval-reset") return "Reset allowance" as const;
  if (profile === "approval-exact") return "Approve exact allowance" as const;
  switch (action) {
    case "deposit":
      return "Deposit" as const;
    case "withdraw":
      return "Withdraw" as const;
    case "stake":
      return "Stake" as const;
    case "start-cooldown":
      return "Start cooldown" as const;
    case "cancel-cooldown":
      return "Cancel cooldown" as const;
    default:
      fail("invalid-request");
  }
}

/** Pure, fixed-catalog presentation facts; no caller display input is accepted. */
export function createEarnWorkflowReviewDescriptor(
  request: EarnWorkflowRequest,
  profile: EarnWorkflowProfile,
  accountAddress: string,
): EarnWorkflowReviewDescriptor {
  const step = deriveEarnWorkflowStep(request, accountAddress, profile);
  const variant = getEarnVariant(step.vaultId, step.variantId);
  const vault = getEarnVault(step.vaultId);
  if (!variant || !vault) fail("invalid-request");
  const targetRole =
    step.target === vault.address
      ? "vault"
      : step.target === vault.asset.address
        ? "asset-token"
        : vault.companions?.some((item) => item.address === step.target)
          ? "companion"
          : "periphery";
  const unit = (() => {
    if (profile !== "action") {
      if (step.target === vault.asset.address) return vault.asset;
      if (step.target === vault.address)
        return { symbol: vault.symbol, decimals: vault.decimals };
      const companion = vault.companions?.find(
        (item) => item.address === step.target,
      );
      if (companion)
        return { symbol: companion.symbol, decimals: companion.decimals };
      fail("invalid-request");
    }
    if (step.action === "deposit") {
      // Both fixed zap deposits consume the root vault's underlying asset,
      // whereas ordinary ERC-4626 deposits consume the selected variant asset.
      return targetRole === "periphery" ? vault.asset : variant.asset;
    }
    if (
      step.action === "withdraw" &&
      (step.stage === "redeem" || step.stage === "locked-unlock-redeem")
    ) {
      // ERC-4626 redeem parameters are shares, including locked yvUSD shares.
      return { symbol: variant.symbol, decimals: variant.decimals };
    }
    if (
      step.action === "withdraw" &&
      !(vault.kind === "yBOLD" && step.variantId === "staked")
    )
      return variant.asset;
    return { symbol: variant.symbol, decimals: variant.decimals };
  })();
  return Object.freeze({
    vaultName: vault.name,
    variantName: variant.name,
    actionLabel: actionLabel(profile, step.action),
    amountBaseUnits: step.amountBaseUnits.toString(),
    symbol: unit.symbol,
    decimals: unit.decimals,
    targetRole,
  });
}

/**
 * Binds the immutable fixed-catalog step to a full generic contract-call
 * review.  It is intentionally post-gate only; production never calls it
 * while the independent Earn literal-false gate is disabled.
 */
export function createEarnWorkflowSigningRequest(input: {
  readonly workflowId: string;
  readonly stepIndex: number;
  readonly request: EarnWorkflowRequest;
  readonly profile: EarnWorkflowProfile;
  readonly authority: Readonly<{
    readonly accountId: string;
    readonly accountAddress: string;
    readonly chainId: EarnWorkflowChainId;
    readonly rpcConfigFingerprint: `0x${string}`;
  }>;
  readonly anchor: Readonly<{
    readonly number: string;
    readonly hash: `0x${string}`;
  }>;
  readonly contractCall: ContractCallSigningRequest;
}): EarnWorkflowSigningRequest {
  if (
    !WORKFLOW_ID.test(input.workflowId) ||
    !Number.isSafeInteger(input.stepIndex) ||
    input.stepIndex < 0 ||
    input.stepIndex >= MAX_EARN_WORKFLOW_STEPS ||
    !isEarnWorkflowChainId(input.authority.chainId) ||
    typeof input.authority.accountId !== "string" ||
    input.authority.accountId.length < 1 ||
    !HASH.test(input.authority.rpcConfigFingerprint) ||
    typeof input.anchor.number !== "string" ||
    !DECIMAL.test(input.anchor.number) ||
    !HASH.test(input.anchor.hash)
  ) {
    fail("invalid-request");
  }
  let step;
  try {
    step = deriveEarnWorkflowStep(
      input.request,
      input.authority.accountAddress,
      input.profile,
    );
  } catch {
    fail("invalid-request");
  }
  const call = input.contractCall;
  if (
    call.profile !== CONTRACT_CALL_PREFLIGHT_PROFILE ||
    call.confirmable !== false ||
    input.authority.chainId !== step.chainId ||
    call.chain.id !== step.chainId ||
    call.signer.id !== input.authority.accountId ||
    call.signer.address !== input.authority.accountAddress ||
    call.configFingerprint !== input.authority.rpcConfigFingerprint ||
    call.intent.account !== input.authority.accountAddress ||
    call.intent.chainId !== step.chainId ||
    call.intent.call.to !== step.target ||
    call.intent.call.value !== "0" ||
    call.intent.call.data !== step.data ||
    call.transaction.to !== step.target ||
    call.transaction.value !== "0" ||
    call.transaction.data !== step.data ||
    call.reviewEvidence.anchor.number !== input.anchor.number ||
    call.reviewEvidence.anchor.hash !== input.anchor.hash
  ) {
    fail("invalid-request");
  }
  return Object.freeze({
    kind: "earnWorkflow" as const,
    phase: "earn-workflow-signing-request" as const,
    workflow: Object.freeze({
      workflowId: input.workflowId as `earnwf:${string}`,
      stepIndex: input.stepIndex,
      stepProfile: input.profile,
      policyVersion: EARN_WORKFLOW_POLICY_VERSION,
      request: Object.freeze({
        vaultId: step.vaultId,
        variantId: step.variantId,
        action: step.action,
        stage: step.stage,
        amountBaseUnits: step.amountBaseUnits.toString(),
      }),
      authority: Object.freeze({ ...input.authority }),
      anchor: Object.freeze({ ...input.anchor }),
    }),
    contractCall: call,
  });
}

/** Only the fixed outer correlation is added; signature validation stays shared. */
export function verifyEarnWorkflowNativeResult(
  request: EarnWorkflowSigningRequest,
  candidate: unknown,
  nowMs: () => number = Date.now,
): ContractCallSigningAuthorization {
  const result = exactRecord(candidate, [
    "workflowId",
    "stepIndex",
    "contractCall",
  ]);
  if (
    result.workflowId !== request.workflow.workflowId ||
    result.stepIndex !== request.workflow.stepIndex
  ) {
    fail("invalid-result");
  }
  try {
    return verifyContractCallSigningResult(
      request.contractCall,
      result.contractCall,
      nowMs,
    );
  } catch {
    fail("invalid-result");
  }
}
