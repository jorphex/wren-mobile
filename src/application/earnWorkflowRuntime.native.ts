import { getRandomBytesAsync } from "expo-crypto";
import type { SQLiteDatabase } from "expo-sqlite";
import { AppState } from "react-native";

import { nativeVault } from "../adapters/nativeVault/vault";
import { createRawTransactionSubmissionAdapter } from "../adapters/rpc/rawTransactionSubmission";
import { RpcRouter } from "../adapters/rpc/router";
import { readEvmChainRegistry } from "../adapters/sqlite/chains";
import { readAccountRegistry } from "../adapters/sqlite/accountRegistry";
import { readTransactionOperation } from "../adapters/sqlite/transactionOperations";
import type { EvmChainConfig } from "../domain/chain";
import type { EarnCatalogMetadataEvidence } from "../ports/earnCatalogMetadata";
import {
  isEarnWorkflowChainId,
  type EarnWorkflowProfile,
  type EarnWorkflowRequest,
} from "../domain/earnWorkflow";
import { deriveEarnWorkflowStep } from "../domain/earnWorkflow";
import {
  submitSignedTransaction,
  type NativeTransferSubmissionPorts,
} from "./nativeTransferSubmission";
import {
  executeAdmittedEarnWorkflowStep,
  type EarnWorkflowExecutionResult,
} from "./earnWorkflowExecutionCoordinator";
import { EarnWorkflowExecutionError } from "./earnWorkflowExecution";
import { buildAdmittedEarnWorkflowPreflight } from "./earnWorkflowCoordinator";
import { EarnWorkflowPreflightError } from "./earnWorkflowPreflight";
import { notifyEarnWorkflowChanged } from "./earnWorkflowEvents";

function submissionPorts(): NativeTransferSubmissionPorts {
  return Object.freeze<NativeTransferSubmissionPorts>({
    createReadPort: (chain: EvmChainConfig) =>
      new RpcRouter({ chainId: chain.id, endpoints: chain.rpcEndpoints }),
    createSubmissionPort: (chain, referenceBlock) =>
      createRawTransactionSubmissionAdapter({
        chainId: chain.id,
        endpoints: chain.rpcEndpoints,
        referenceBlock,
      }),
  });
}

/**
 * The sole product-facing Earn executor. It is qualification-only and keeps
 * the ordinary `executeProductionEarnWorkflowStep` literal-false boundary
 * intact. Each call admits, reviews, signs, and submits exactly one step.
 */
export async function executeQualificationEarnWorkflowStep(
  database: SQLiteDatabase,
  input: Readonly<{
    readonly workflowId: string;
    readonly stepIndex: number;
    readonly request: EarnWorkflowRequest;
    readonly profile: EarnWorkflowProfile | "auto";
    readonly metadata?: EarnCatalogMetadataEvidence;
    readonly lockedExitParentWorkflowId?: string;
  }>,
  options: Readonly<{
    readonly signal?: AbortSignal;
    readonly nowMs?: () => number;
    readonly onSubmitting?: () => void;
  }> = {},
): Promise<EarnWorkflowExecutionResult> {
  const lifecycle = new AbortController();
  const abortLifecycle = () => lifecycle.abort();
  let protectedReviewActive = false;
  let signedSubmissionActive = false;
  options.signal?.addEventListener("abort", abortLifecycle, { once: true });
  const appStateSubscription = AppState.addEventListener("change", (state) => {
    // Android's credential prompt is part of the protected native review and
    // temporarily changes AppState. Once signed bytes are durable, keep the
    // broadcast running so backgrounding does not strand the signed step.
    if (state !== "active" && !protectedReviewActive && !signedSubmissionActive)
      abortLifecycle();
  });
  let cancelRuntimeWork: (() => void) | undefined;
  if (options.signal?.aborted || AppState.currentState !== "active") {
    abortLifecycle();
  }
  try {
    if (lifecycle.signal.aborted)
      throw new EarnWorkflowExecutionError("unavailable");
    const status = await nativeVault.getStatus();
    if (
      status.qualificationBuild !== true ||
      status.canExecuteEarnWorkflow !== true
    ) {
      throw new EarnWorkflowExecutionError("unavailable");
    }
    const chain = (await readEvmChainRegistry(database)).selected;
    if (!isEarnWorkflowChainId(chain.id) || !chain.enabled)
      throw new EarnWorkflowExecutionError("unavailable");
    const account = (await readAccountRegistry(database)).selected;
    if (!account || account.type === "watch")
      throw new EarnWorkflowExecutionError("unavailable");
    const action = deriveEarnWorkflowStep(
      input.request,
      account.address,
      "action",
    );
    if (action.chainId !== chain.id)
      throw new EarnWorkflowExecutionError("unavailable");
    const rpc = new RpcRouter({
      chainId: chain.id,
      endpoints: chain.rpcEndpoints,
    });
    let activeNativeOperationId: `txop:${string}` | null = null;
    let cancellationRequestedFor: `txop:${string}` | null = null;
    const cancel = () => {
      try {
        rpc.cancelPending();
      } catch {
        // Cancellation only withdraws in-flight work; it cannot alter durable state.
      }
      const operationId = activeNativeOperationId;
      if (operationId === null || cancellationRequestedFor === operationId)
        return;
      cancellationRequestedFor = operationId;
      void nativeVault.cancelEarnWorkflow(operationId).catch(() => undefined);
    };
    cancelRuntimeWork = cancel;
    lifecycle.signal.addEventListener("abort", cancel, { once: true });
    if (lifecycle.signal.aborted) cancel();
    let profile: EarnWorkflowProfile;
    if (input.profile === "auto") {
      if (!action.approval) {
        profile = "action";
      } else {
        try {
          await buildAdmittedEarnWorkflowPreflight(
            database,
            rpc,
            input.request,
            "approval-reset",
            options.nowMs,
            undefined,
            {
              signal: lifecycle.signal,
              ...(input.metadata ? { metadata: input.metadata } : {}),
            },
          );
          profile = "approval-reset";
        } catch (error) {
          if (
            !(error instanceof EarnWorkflowPreflightError) ||
            error.code !== "evidence-mismatch"
          )
            throw error;
          // A reset can only be preflight-admitted while a nonzero allowance
          // exists. Rebuild the real exact-approval preflight below either way.
          profile = "approval-exact";
        }
      }
    } else profile = input.profile;
    const result = await executeAdmittedEarnWorkflowStep(
      database,
      rpc,
      { ...input, profile },
      {
        randomBytes: getRandomBytesAsync,
        signingFlow: {
          async earnWorkflow(request) {
            const operationId = request.contractCall.operationId;
            if (activeNativeOperationId !== null)
              throw new EarnWorkflowExecutionError("unavailable");
            activeNativeOperationId = operationId;
            protectedReviewActive = true;
            try {
              return await nativeVault.earnWorkflow(request);
            } finally {
              protectedReviewActive = false;
              if (activeNativeOperationId === operationId) {
                activeNativeOperationId = null;
              }
            }
          },
          cancelEarnWorkflow(operationId) {
            return nativeVault.cancelEarnWorkflow(operationId);
          },
        },
        signal: lifecycle.signal,
        ...(options.nowMs ? { nowMs: options.nowMs } : {}),
        cancelNativeReview: cancel,
        async submit(operationId, signal) {
          signedSubmissionActive = true;
          options.onSubmitting?.();
          try {
            await submitSignedTransaction(
              database,
              operationId,
              submissionPorts(),
              {
                signal,
                ...(options.nowMs ? { nowMs: options.nowMs } : {}),
              },
            );
            return "submitted";
          } catch (error) {
            const current = await readTransactionOperation(
              database,
              operationId,
            );
            if (
              current?.state === "submitting" ||
              current?.state === "submission-uncertain"
            ) {
              return "uncertain";
            }
            throw error;
          }
        },
      },
    );
    if (result.outcome === "submitted" || result.outcome === "uncertain") {
      notifyEarnWorkflowChanged();
    }
    return result;
  } finally {
    appStateSubscription.remove();
    options.signal?.removeEventListener("abort", abortLifecycle);
    if (cancelRuntimeWork) {
      lifecycle.signal.removeEventListener("abort", cancelRuntimeWork);
      cancelRuntimeWork();
    }
  }
}
