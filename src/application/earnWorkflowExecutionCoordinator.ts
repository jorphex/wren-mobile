import type { SQLiteDatabase } from "expo-sqlite";

import {
  admitEarnWorkflowReviewAndStep,
  reconcileEarnWorkflowOutboxState,
} from "../adapters/sqlite/earnWorkflowOperations";
import {
  EARN_WORKFLOW_TRANSACTION_PROFILE,
  interruptTransactionReview,
  markTransactionSubmissionUncertain,
  readTransactionOperation,
  recordSignedTransaction,
  type TransactionOperation,
} from "../adapters/sqlite/transactionOperations";
import { verifyEarnWorkflowNativeResult } from "../domain/earnWorkflowSigning";
import type {
  EarnWorkflowProfile,
  EarnWorkflowRequest,
} from "../domain/earnWorkflow";
import type { RpcPort } from "../ports/rpc";
import type { EarnCatalogMetadataEvidence } from "../ports/earnCatalogMetadata";
import type { EarnWorkflowSigningFlowPort } from "../ports/vault";
import {
  buildAdmittedEarnWorkflowSigningRequest,
  EarnWorkflowExecutionError,
} from "./earnWorkflowExecution";

export interface EarnWorkflowExecutionCoordinatorDependencies {
  readonly randomBytes: (length: number) => Promise<Uint8Array>;
  readonly signingFlow: EarnWorkflowSigningFlowPort;
  /** Must make exactly one attempt and durably mark submitted/uncertain. */
  readonly submit: (
    operationId: `txop:${string}`,
    signal: AbortSignal,
  ) => Promise<"submitted" | "uncertain">;
  readonly nowMs?: () => number;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  /** Best-effort native UI cancellation; late results are always discarded. */
  readonly cancelNativeReview?: () => void;
  readonly build?: typeof buildAdmittedEarnWorkflowSigningRequest;
}

export type EarnWorkflowExecutionResult = Readonly<{
  readonly outcome:
    "submitted" | "uncertain" | "rejected" | "expired" | "interrupted";
  readonly operation: TransactionOperation;
}>;

function next(nowMs: () => number, after: number) {
  const value = nowMs();
  if (!Number.isSafeInteger(value) || value <= 0)
    throw new EarnWorkflowExecutionError("unavailable");
  return Math.max(value, after + 1);
}

async function awaitNativeResult<T>(
  work: Promise<T>,
  signal: AbortSignal,
  cancel: (() => void) | undefined,
): Promise<T> {
  if (signal.aborted) throw new EarnWorkflowExecutionError("unavailable");
  let rejectAbort: ((reason: unknown) => void) | undefined;
  const aborted = new Promise<never>((_resolve, reject) => {
    rejectAbort = reject;
  });
  const onAbort = () => {
    try {
      cancel?.();
    } catch {
      // Cancellation cannot make a late native result authoritative.
    }
    rejectAbort?.(new EarnWorkflowExecutionError("unavailable"));
  };
  signal.addEventListener("abort", onAbort, { once: true });
  // Attach a handler before racing so an ignored native completion/rejection is
  // observed after deadline cancellation rather than becoming unhandled.
  void work.catch(() => undefined);
  try {
    return await Promise.race([work, aborted]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

async function awaitSubmission<T>(
  work: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  if (signal.aborted) throw new EarnWorkflowExecutionError("unavailable");
  let rejectAbort: ((reason: unknown) => void) | undefined;
  const aborted = new Promise<never>((_resolve, reject) => {
    rejectAbort = reject;
  });
  const onAbort = () =>
    rejectAbort?.(new EarnWorkflowExecutionError("unavailable"));
  signal.addEventListener("abort", onAbort, { once: true });
  void work.catch(() => undefined);
  try {
    return await Promise.race([work, aborted]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

async function settleTimedOutSubmission(
  database: SQLiteDatabase,
  operationId: `txop:${string}`,
  nowMs: () => number,
): Promise<TransactionOperation | null> {
  const current = await readTransactionOperation(database, operationId);
  if (!current || current.state !== "submitting") return current;
  return markTransactionSubmissionUncertain(database, {
    operationId,
    expectedUpdatedAt: current.updatedAt,
    updatedAt: next(nowMs, current.updatedAt),
  });
}

async function newOperationId(
  randomBytes: (length: number) => Promise<Uint8Array>,
) {
  const bytes = await randomBytes(16);
  if (!(bytes instanceof Uint8Array) || bytes.length !== 16)
    throw new EarnWorkflowExecutionError("unavailable");
  return `txop:${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}` as `txop:${string}`;
}

/**
 * Admitted-only qualification/test seam. It is not product authority: app and
 * runtime code must enter through executeProductionEarnWorkflowStep's literal
 * false gate, and this module owns no caller-controlled enable switch.
 */
export async function executeAdmittedEarnWorkflowStep(
  database: SQLiteDatabase,
  rpc: RpcPort,
  input: Readonly<{
    workflowId: string;
    stepIndex: number;
    request: EarnWorkflowRequest;
    profile: EarnWorkflowProfile;
    metadata?: EarnCatalogMetadataEvidence;
    /** Receipt-proof correlation for the separately quoted locked-exit leg. */
    lockedExitParentWorkflowId?: string;
  }>,
  dependencies: EarnWorkflowExecutionCoordinatorDependencies,
): Promise<EarnWorkflowExecutionResult> {
  const nowMs = dependencies.nowMs ?? Date.now;
  if (dependencies.signal?.aborted)
    throw new EarnWorkflowExecutionError("unavailable");
  const timeoutMs = dependencies.timeoutMs ?? 30_000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 30_000)
    throw new EarnWorkflowExecutionError("unavailable");
  const deadline = new AbortController();
  const relayAbort = () => deadline.abort();
  dependencies.signal?.addEventListener("abort", relayAbort, { once: true });
  const timer = setTimeout(() => deadline.abort(), timeoutMs);
  try {
    const operationId = await newOperationId(dependencies.randomBytes);
    const built = await (
      dependencies.build ?? buildAdmittedEarnWorkflowSigningRequest
    )(database, rpc, { ...input, operationId }, nowMs, {
      signal: deadline.signal,
      timeoutMs,
    });
    const createdAt = built.signingRequest.contractCall.createdAtMs;
    const admitted = await admitEarnWorkflowReviewAndStep(database, {
      workflow: {
        workflowId: input.workflowId,
        accountId: built.signingRequest.workflow.authority.accountId,
        accountAddress: built.signingRequest.workflow.authority.accountAddress,
        request: input.request,
        configFingerprint:
          built.signingRequest.workflow.authority.rpcConfigFingerprint,
        createdAt,
      },
      review: {
        operationId,
        profile: EARN_WORKFLOW_TRANSACTION_PROFILE,
        chainId: built.signingRequest.workflow.authority.chainId,
        configFingerprint: built.contractCall.configFingerprint,
        preflightFingerprint: built.contractCall.preflightFingerprint,
        signerId: built.contractCall.signer.id,
        signerAddress: built.contractCall.signer.address,
        unsignedTransaction: built.contractCall.transaction.unsignedSerialized,
        createdAt,
        updatedAt: createdAt,
      },
      step: {
        workflowId: input.workflowId,
        stepIndex: input.stepIndex,
        profile: input.profile,
        preflightFingerprint: built.contractCall.preflightFingerprint,
        anchor: built.earnPreflight.anchor,
        operationId,
        createdAt,
      },
      ...(input.lockedExitParentWorkflowId !== undefined
        ? { lockedExitParentWorkflowId: input.lockedExitParentWorkflowId }
        : {}),
    });
    const review = admitted.review;
    let result;
    let settledAt: number;
    try {
      if (deadline.signal.aborted)
        throw new EarnWorkflowExecutionError("unavailable");
      const raw = await awaitNativeResult(
        dependencies.signingFlow.earnWorkflow(built.signingRequest),
        deadline.signal,
        dependencies.cancelNativeReview,
      );
      settledAt = next(nowMs, review.updatedAt);
      result = verifyEarnWorkflowNativeResult(
        built.signingRequest,
        raw,
        () => settledAt,
      );
    } catch (error) {
      const interruptedAt = next(nowMs, review.updatedAt);
      await interruptTransactionReview(database, {
        operationId,
        expectedUpdatedAt: review.updatedAt,
        updatedAt: interruptedAt,
      });
      await reconcileEarnWorkflowOutboxState(
        database,
        input.workflowId,
        input.stepIndex,
        interruptedAt + 1,
      );
      throw error;
    }
    if (result.outcome !== "signed") {
      const operation = await interruptTransactionReview(database, {
        operationId,
        expectedUpdatedAt: review.updatedAt,
        updatedAt: settledAt,
      });
      await reconcileEarnWorkflowOutboxState(
        database,
        input.workflowId,
        input.stepIndex,
        settledAt + 1,
      );
      return Object.freeze({ outcome: result.outcome, operation });
    }
    await recordSignedTransaction(database, {
      operationId,
      expectedUpdatedAt: review.updatedAt,
      rawTransaction: result.rawTransaction,
      hash: result.transactionHash,
      updatedAt: settledAt,
    });
    await reconcileEarnWorkflowOutboxState(
      database,
      input.workflowId,
      input.stepIndex,
      settledAt + 1,
    );
    if (deadline.signal.aborted)
      throw new EarnWorkflowExecutionError("unavailable");
    let outcome: "submitted" | "uncertain";
    try {
      // Submission implementations must transition signed -> submitting before
      // any transport work and settle `submission-uncertain` on this signal.
      outcome = await awaitSubmission(
        dependencies.submit(operationId, deadline.signal),
        deadline.signal,
      );
    } catch (error) {
      const uncertain = await settleTimedOutSubmission(
        database,
        operationId,
        nowMs,
      );
      if (uncertain?.state === "submission-uncertain") {
        await reconcileEarnWorkflowOutboxState(
          database,
          input.workflowId,
          input.stepIndex,
          next(nowMs, uncertain.updatedAt),
        );
      }
      throw error;
    }
    const operation = await readTransactionOperation(database, operationId);
    if (!operation) throw new EarnWorkflowExecutionError("unavailable");
    if (
      deadline.signal.aborted ||
      operation.hash !== result.transactionHash ||
      (outcome === "submitted" && operation.state !== "submitted") ||
      (outcome === "uncertain" && operation.state !== "submission-uncertain")
    ) {
      throw new EarnWorkflowExecutionError("unavailable");
    }
    await reconcileEarnWorkflowOutboxState(
      database,
      input.workflowId,
      input.stepIndex,
      next(nowMs, operation.updatedAt),
    );
    return Object.freeze({ outcome, operation });
  } finally {
    clearTimeout(timer);
    dependencies.signal?.removeEventListener("abort", relayAbort);
  }
}
