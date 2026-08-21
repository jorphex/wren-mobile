import { getRandomBytesAsync } from "expo-crypto";
import type { SQLiteDatabase } from "expo-sqlite";

import { nativeVault } from "../adapters/nativeVault/vault";
import { createRawTransactionSubmissionAdapter } from "../adapters/rpc/rawTransactionSubmission";
import { RpcRouter } from "../adapters/rpc/router";
import { readEvmChainRegistry } from "../adapters/sqlite/chains";
import { readAccountRegistry } from "../adapters/sqlite/accountRegistry";
import { readTransactionOperation } from "../adapters/sqlite/transactionOperations";
import type { EvmChainConfig } from "../domain/chain";
import type {
  EarnWorkflowProfile,
  EarnWorkflowRequest,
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
  return Object.freeze({
    createReadPort: (chain: EvmChainConfig) =>
      new RpcRouter({ chainId: chain.id, endpoints: chain.rpcEndpoints }),
    createSubmissionPort: (chain: EvmChainConfig) =>
      createRawTransactionSubmissionAdapter({
        chainId: chain.id,
        endpoints: chain.rpcEndpoints,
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
    readonly lockedExitParentWorkflowId?: string;
  }>,
  options: Readonly<{
    readonly signal?: AbortSignal;
    readonly nowMs?: () => number;
  }> = {},
): Promise<EarnWorkflowExecutionResult> {
  const status = await nativeVault.getStatus();
  if (
    status.qualificationBuild !== true ||
    status.canExecuteEarnWorkflow !== true
  ) {
    throw new EarnWorkflowExecutionError("unavailable");
  }
  const chain = (await readEvmChainRegistry(database)).selected;
  if (chain.id !== "eip155:1" || !chain.enabled)
    throw new EarnWorkflowExecutionError("unavailable");
  const rpc = new RpcRouter({
    chainId: chain.id,
    endpoints: chain.rpcEndpoints,
  });
  const cancel = () => {
    try {
      rpc.cancelPending();
    } catch {
      // Cancellation only withdraws in-flight work; it cannot alter durable state.
    }
  };
  options.signal?.addEventListener("abort", cancel, { once: true });
  try {
    let profile: EarnWorkflowProfile;
    if (input.profile === "auto") {
      const action = deriveEarnWorkflowStep(
        input.request,
        (await readAccountRegistry(database)).selected?.address ?? "",
        "action",
      );
      if (!action.approval) {
        profile = "action";
      } else {
        try {
          await buildAdmittedEarnWorkflowPreflight(
            database,
            rpc,
            input.request,
            "approval-reset",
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
        signingFlow: nativeVault,
        ...(options.signal ? { signal: options.signal } : {}),
        ...(options.nowMs ? { nowMs: options.nowMs } : {}),
        cancelNativeReview: cancel,
        async submit(operationId, signal) {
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
    options.signal?.removeEventListener("abort", cancel);
    cancel();
  }
}
