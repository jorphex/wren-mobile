import type {
  WrenVaultSweepCallSigningRequest,
  WrenVaultSweepCallSigningResult,
} from "../../../modules/wren-vault/src/WrenVault.types";
import type { SweepNativeCallReviewRequest } from "../../application/sweepExecution";

function decimal(value: bigint): string {
  if (value < 0n) throw new Error("Invalid Sweep uint256");
  return value.toString();
}

/**
 * Removes the AbortSignal and converts bigint evidence to the sole public Expo
 * bridge representation. Native still parses and rebinds every field before
 * any profile-specific analyzer, UI, authentication, or signing operation.
 */
export function normalizeSweepCallSigningRequest(
  input: SweepNativeCallReviewRequest,
): WrenVaultSweepCallSigningRequest {
  const simulation = input.preflight.simulation;
  return Object.freeze({
    kind: "sweepCall",
    phase: "sweep-call-signing-request",
    confirmable: false,
    operationId: input.review.operationId,
    sweepId: input.sweepId,
    evidenceFingerprint: input.evidence.fingerprint,
    recipient: input.evidence.recipient,
    callIndex: input.callIndex,
    callCount: input.callCount,
    continuationSessionId: input.continuationSessionId,
    profile: input.profile,
    signer: Object.freeze({
      id: input.signer.id,
      address: input.signer.address,
    }),
    chain: Object.freeze({
      id: input.chain.id,
      configFingerprint: input.chain.configFingerprint,
    }),
    call: Object.freeze({
      index: input.call.index,
      kind: input.call.kind,
      to: input.call.to,
      data: input.call.data,
      value: decimal(input.call.value),
    }),
    preflight: Object.freeze({
      kind: input.preflight.kind,
      evidenceFingerprint: input.preflight.evidenceFingerprint,
      configFingerprint: input.preflight.configFingerprint,
      callIndex: input.preflight.callIndex,
      profile: input.preflight.profile,
      anchor: Object.freeze({
        number: decimal(input.preflight.anchor.number),
        hash: input.preflight.anchor.hash,
      }),
      nonce: decimal(input.preflight.nonce),
      nativeBalance: Object.freeze({
        anchored: decimal(input.preflight.nativeBalance.anchored),
        pending: decimal(input.preflight.nativeBalance.pending),
      }),
      code: Object.freeze({
        senderHash: input.preflight.code.senderHash,
        targetHash: input.preflight.code.targetHash,
      }),
      token:
        input.preflight.token === null
          ? null
          : Object.freeze({
              address: input.preflight.token.address,
              balance: decimal(input.preflight.token.balance),
              decimals: input.preflight.token.decimals,
              allowance: input.preflight.token.allowance,
            }),
      fee: Object.freeze({
        gasEstimate: decimal(input.preflight.fee.gasEstimate),
        gasLimit: decimal(input.preflight.fee.gasLimit),
        maxFeePerGas: decimal(input.preflight.fee.maxFeePerGas),
        maxPriorityFeePerGas: decimal(input.preflight.fee.maxPriorityFeePerGas),
        executionMaximumFee: decimal(input.preflight.fee.executionMaximumFee),
        l1Fee: decimal(input.preflight.fee.l1Fee),
      }),
      simulation: Object.freeze({
        source: simulation.source,
        blockNumber:
          simulation.blockNumber === null
            ? null
            : decimal(simulation.blockNumber),
        blockHash: simulation.blockHash,
        parentHash: simulation.parentHash,
        gasUsed:
          simulation.gasUsed === null ? null : decimal(simulation.gasUsed),
        succeeded: simulation.succeeded,
        returnData: simulation.returnData,
      }),
      unsignedTransaction: input.preflight.unsignedTransaction,
      observedAtMs: input.preflight.observedAtMs,
      expiresAtMs: input.preflight.expiresAtMs,
    }),
    review: Object.freeze({
      operationId: input.review.operationId,
      profile: input.review
        .profile as WrenVaultSweepCallSigningRequest["profile"],
      chainId: input.review.chainId,
      configFingerprint: input.review.configFingerprint,
      preflightFingerprint: input.review.preflightFingerprint,
      signerId: input.review.signerId,
      signerAddress: input.review.signerAddress,
      unsignedTransaction: input.review.unsignedTransaction as `0x02${string}`,
      state: "reviewing",
      rawTransaction: null,
      hash: null,
      createdAt: input.review.createdAt,
      updatedAt: input.review.updatedAt,
    }),
    evidenceExpiresAtMs: input.expiresAtMs,
    execution: input.execution,
    nonAtomicWarning: input.nonAtomicWarning,
    remainingCallsAutoRun: false,
  });
}

export function assertSweepCallSigningResult(
  value: unknown,
): WrenVaultSweepCallSigningResult {
  // The application coordinator owns the exact request-correlated decoder and
  // signed-transaction validation. This adapter deliberately adds no broader
  // result shape or broadcast authority.
  return value as WrenVaultSweepCallSigningResult;
}
