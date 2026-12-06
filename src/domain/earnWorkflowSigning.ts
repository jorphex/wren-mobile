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
import { captureExactRecord } from "./exactRecord";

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
  return captureExactRecord(candidate, keys, () => fail("invalid-result"));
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
