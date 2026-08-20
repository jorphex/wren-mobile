import { getRandomBytesAsync } from "expo-crypto";
import type { SQLiteDatabase } from "expo-sqlite";

import { nativeVault } from "../adapters/nativeVault/vault";
import { createRawTransactionSubmissionAdapter } from "../adapters/rpc/rawTransactionSubmission";
import { RpcRouter } from "../adapters/rpc/router";
import { readEvmChainRegistry } from "../adapters/sqlite/chains";
import { readTransactionOperation } from "../adapters/sqlite/transactionOperations";
import type { TransactionOperation } from "../adapters/sqlite/transactionOperations";
import type { EvmChainConfig } from "../domain/chain";
import type { ContractCallSigningAuthorization } from "../domain/contractCallExecution";
import type { NativeTransferSigningAuthorization } from "../domain/nativeTransferExecution";
import type { NativeTransferPreflightRequest } from "./nativeTransferPreflight";
import {
  executeContractCall,
  type ContractCallExecutionOptions,
} from "./contractCallExecution";
import { executeNativeTransfer } from "./nativeTransferExecution";
import {
  NativeTransferSubmissionError,
  reconcileUncertainTransaction,
  retryUncertainTransaction,
  submitSignedTransaction,
  type NativeTransferSubmissionPorts,
} from "./nativeTransferSubmission";

export type ProductionTransactionResult<Terminal> =
  | Terminal
  | Readonly<{
      outcome: "submitted" | "uncertain" | "signed-not-submitted";
      operation: TransactionOperation;
    }>;

export interface ProductionTransactionOptions {
  readonly signal?: AbortSignal;
  readonly nowMs?: () => number;
}

function submissionPorts(): NativeTransferSubmissionPorts {
  return Object.freeze({
    createReadPort: (chain: EvmChainConfig) =>
      new RpcRouter({
        chainId: chain.id,
        endpoints: chain.rpcEndpoints,
      }),
    createSubmissionPort: (chain: EvmChainConfig) =>
      createRawTransactionSubmissionAdapter({
        chainId: chain.id,
        endpoints: chain.rpcEndpoints,
      }),
  });
}

async function currentRpc(database: SQLiteDatabase): Promise<RpcRouter> {
  const chain = (await readEvmChainRegistry(database)).selected;
  return new RpcRouter({
    chainId: chain.id,
    endpoints: chain.rpcEndpoints,
  });
}

async function submitDurableSignedOperation(
  database: SQLiteDatabase,
  operationId: string,
  options: ProductionTransactionOptions,
): Promise<ProductionTransactionResult<never>> {
  try {
    const operation = await submitSignedTransaction(
      database,
      operationId,
      submissionPorts(),
      options,
    );
    return Object.freeze({ outcome: "submitted", operation });
  } catch (error) {
    const operation = await readTransactionOperation(database, operationId);
    if (!operation) throw error;
    if (
      operation.state === "submitting" ||
      operation.state === "submission-uncertain"
    ) {
      return Object.freeze({ outcome: "uncertain", operation });
    }
    if (
      operation.state === "signed" &&
      error instanceof NativeTransferSubmissionError &&
      (error.code === "network-changed" || error.code === "cancelled")
    ) {
      return Object.freeze({ outcome: "signed-not-submitted", operation });
    }
    throw error;
  }
}

async function runWithCancellation<Result>(
  rpc: RpcRouter,
  signal: AbortSignal | undefined,
  operation: () => Promise<Result>,
): Promise<Result> {
  const interrupt = () => {
    rpc.cancelPending();
    void nativeVault.lock().catch(() => undefined);
  };
  signal?.addEventListener("abort", interrupt, { once: true });
  try {
    if (signal?.aborted) interrupt();
    return await operation();
  } finally {
    signal?.removeEventListener("abort", interrupt);
  }
}

/** Rebuilds evidence, signs natively, persists, and submits one native transfer. */
export async function executeAndSubmitNativeTransfer(
  database: SQLiteDatabase,
  input: NativeTransferPreflightRequest,
  options: ProductionTransactionOptions = {},
): Promise<
  ProductionTransactionResult<
    Exclude<NativeTransferSigningAuthorization, { readonly outcome: "signed" }>
  >
> {
  const rpc = await currentRpc(database);
  try {
    const result = await runWithCancellation(rpc, options.signal, () =>
      executeNativeTransfer(database, rpc, nativeVault, input, {
        randomBytes: getRandomBytesAsync,
        ...(options.nowMs ? { nowMs: options.nowMs } : {}),
      }),
    );
    if (result.outcome !== "signed") return result;
    return submitDurableSignedOperation(database, result.operationId, options);
  } finally {
    rpc.cancelPending();
  }
}

/**
 * Rebuilds exact contract-call evidence, signs natively, persists the profile,
 * and submits the same durable bytes. No retained JavaScript preflight enters
 * native signing authority.
 */
export async function executeAndSubmitContractCall(
  database: SQLiteDatabase,
  authorityCandidate: unknown,
  paramsCandidate: unknown,
  options: ProductionTransactionOptions = {},
): Promise<
  ProductionTransactionResult<
    Exclude<ContractCallSigningAuthorization, { readonly outcome: "signed" }>
  >
> {
  const rpc = await currentRpc(database);
  const executionOptions: ContractCallExecutionOptions = {
    randomBytes: getRandomBytesAsync,
    ...(options.nowMs ? { nowMs: options.nowMs } : {}),
  };
  try {
    const result = await runWithCancellation(rpc, options.signal, () =>
      executeContractCall(
        database,
        rpc,
        nativeVault,
        authorityCandidate,
        paramsCandidate,
        executionOptions,
      ),
    );
    if (result.outcome !== "signed") return result;
    return submitDurableSignedOperation(database, result.operationId, options);
  } finally {
    rpc.cancelPending();
  }
}

/** Rechecks exact-hash evidence without signing or resubmitting bytes. */
export async function reconcileProductionUncertainTransaction(
  database: SQLiteDatabase,
  operationId: string,
  options: ProductionTransactionOptions = {},
): Promise<ProductionTransactionResult<never>> {
  try {
    const operation = await reconcileUncertainTransaction(
      database,
      operationId,
      submissionPorts(),
      options,
    );
    return Object.freeze({
      outcome: operation.state === "submitted" ? "submitted" : "uncertain",
      operation,
    });
  } catch (error) {
    const operation = await readTransactionOperation(database, operationId);
    if (
      operation?.state === "submitting" ||
      operation?.state === "submission-uncertain"
    ) {
      return Object.freeze({ outcome: "uncertain", operation });
    }
    throw error;
  }
}

/** Submits a durable signed row without reopening native review. */
export async function submitProductionSignedTransaction(
  database: SQLiteDatabase,
  operationId: string,
  options: ProductionTransactionOptions = {},
): Promise<ProductionTransactionResult<never>> {
  return submitDurableSignedOperation(database, operationId, options);
}

/** Explicitly resends only the immutable signed bytes already in the outbox. */
export async function retryProductionUncertainTransaction(
  database: SQLiteDatabase,
  operationId: string,
  options: ProductionTransactionOptions = {},
): Promise<ProductionTransactionResult<never>> {
  try {
    const operation = await retryUncertainTransaction(
      database,
      operationId,
      submissionPorts(),
      options,
    );
    return Object.freeze({ outcome: "submitted", operation });
  } catch (error) {
    const operation = await readTransactionOperation(database, operationId);
    if (
      operation?.state === "submitting" ||
      operation?.state === "submission-uncertain"
    ) {
      return Object.freeze({ outcome: "uncertain", operation });
    }
    throw error;
  }
}

/** Cancels transport work and interrupts any native review owned by this app. */
export async function cancelProductionTransactionExecution(): Promise<void> {
  await nativeVault.lock();
}
