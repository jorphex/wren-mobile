import { getRandomBytesAsync } from "expo-crypto";
import type { SQLiteDatabase } from "expo-sqlite";

import { nativeVault } from "../adapters/nativeVault/vault";
import { createRawTransactionSubmissionAdapter } from "../adapters/rpc/rawTransactionSubmission";
import { RpcRouter } from "../adapters/rpc/router";
import { readEvmChainRegistry } from "../adapters/sqlite/chains";
import { readTransactionOperation } from "../adapters/sqlite/transactionOperations";
import type { TransactionOperation } from "../adapters/sqlite/transactionOperations";
import { rememberSubmittedOutboundTarget } from "../adapters/sqlite/outboundTargetMemory";
import { decodeErc20TransferCalldata } from "../domain/erc20TransferPreflight";
import { Transaction } from "ethers";
import type { EvmChainConfig } from "../domain/chain";
import type { ContractCallSigningAuthorization } from "../domain/contractCallExecution";
import type { Erc20TransferSigningAuthorization } from "../domain/erc20TransferExecution";
import type { Eip1559FeeEditPreparation } from "../domain/eip1559FeeEdit";
import type { NativeTransferSigningAuthorization } from "../domain/nativeTransferExecution";
import type { NativeTransferPreflightRequest } from "./nativeTransferPreflight";
import {
  executeContractCall,
  executeAdmittedContractCallFeeEdit,
  type ContractCallExecutionOptions,
} from "./contractCallExecution";
import {
  executeAdmittedNativeTransferFeeEdit,
  executeNativeTransfer,
} from "./nativeTransferExecution";
import {
  ERC20_TRANSFER_EXECUTION_ENABLED,
  Erc20TransferExecutionError,
  executeAdmittedErc20TransferFeeEdit,
  executeProductionErc20Transfer,
  type Erc20TransferExecutionInput,
} from "./erc20TransferExecution";
import {
  EIP7702_REVOCATION_EXECUTION_ENABLED,
  Eip7702RevocationExecutionError,
  executeProductionEip7702Revocation,
} from "./eip7702Revocation";
import type { Eip7702RevocationSigningAuthorization } from "../domain/eip7702Revocation";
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
  /** Called after fresh preflight and immediately before native signer invocation. */
  readonly beforeNativeSigning?: () => Promise<void>;
  /** Called after exact signed bytes are durable and immediately before submission. */
  readonly afterNativeSigning?: (operationId: string) => void | Promise<void>;
}

type NativeReviewTransactionOptions = Omit<
  ProductionTransactionOptions,
  "beforeNativeSigning"
> & {
  readonly beforeNativeSigning?: (nonce: string) => Promise<void>;
};

type ContractCallTransactionOptions = NativeReviewTransactionOptions &
  Pick<ContractCallExecutionOptions, "requestedGasLimit">;

/** Distribution remains incapable of starting a native-transfer execution. */
export const NATIVE_TRANSFER_EXECUTION_ENABLED: boolean = false;

function submissionPorts(): NativeTransferSubmissionPorts {
  return Object.freeze<NativeTransferSubmissionPorts>({
    createReadPort: (chain: EvmChainConfig) =>
      new RpcRouter({
        chainId: chain.id,
        endpoints: chain.rpcEndpoints,
      }),
    createSubmissionPort: (chain, referenceBlock) =>
      createRawTransactionSubmissionAdapter({
        chainId: chain.id,
        endpoints: chain.rpcEndpoints,
        referenceBlock,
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
  options: Pick<ProductionTransactionOptions, "signal" | "nowMs">,
): Promise<ProductionTransactionResult<never>> {
  try {
    const operation = await submitSignedTransaction(
      database,
      operationId,
      submissionPorts(),
      options,
    );
    await rememberSubmittedTargetBestEffort(database, operation);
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

/** Presentation cannot revise or strand an already-durable signed operation. */
async function notifyAfterNativeSigning(
  options: Pick<ProductionTransactionOptions, "afterNativeSigning">,
  operationId: string,
): Promise<void> {
  try {
    await options.afterNativeSigning?.(operationId);
  } catch {
    // The durable outbox and submission path remain authoritative.
  }
}

/** Stores a hash only after the outbox has reached confirmed submitted state. */
async function rememberSubmittedTarget(
  database: SQLiteDatabase,
  operation: TransactionOperation,
): Promise<void> {
  if (operation.state !== "submitted") return;
  let transaction: Transaction;
  try {
    transaction = Transaction.from(operation.unsignedTransaction);
  } catch {
    throw new Error("Submitted transaction bytes are invalid");
  }
  let target: string | undefined;
  if (operation.profile === "native-transfer-type2-v1")
    target = transaction.to ?? undefined;
  if (operation.profile === "erc20-transfer-type2-v1") {
    target = decodeErc20TransferCalldata(transaction.data).recipient;
  }
  // Generic contract calls carry no recipient semantics in this memory slice.
  if (!target) return;
  await rememberSubmittedOutboundTarget(database, {
    accountId: operation.signerId,
    chainId: operation.chainId,
    profile: operation.profile,
    targetAddress: target,
    submittedAtMs: operation.updatedAt,
  });
}

/** Risk memory cannot revise a durable/network submitted outcome. */
async function rememberSubmittedTargetBestEffort(
  database: SQLiteDatabase,
  operation: TransactionOperation,
): Promise<void> {
  try {
    await rememberSubmittedTarget(database, operation);
  } catch {
    // Privacy-minimal recipient history is additive risk context only. A
    // failed write must not turn an exact submitted transaction into failure.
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
  options: NativeReviewTransactionOptions = {},
): Promise<
  ProductionTransactionResult<
    Exclude<NativeTransferSigningAuthorization, { readonly outcome: "signed" }>
  >
> {
  const status = await nativeVault.getStatus();
  if (
    NATIVE_TRANSFER_EXECUTION_ENABLED !== true &&
    status.canSignNativeTransfer !== true
  ) {
    throw new Error("Native transfer signing is not enabled in this build");
  }
  const rpc = await currentRpc(database);
  try {
    const result = await runWithCancellation(rpc, options.signal, () =>
      executeNativeTransfer(database, rpc, nativeVault, input, {
        randomBytes: getRandomBytesAsync,
        ...(options.nowMs ? { nowMs: options.nowMs } : {}),
        ...(options.beforeNativeSigning && {
          beforeNativeSigning: options.beforeNativeSigning,
        }),
      }),
    );
    if (result.outcome !== "signed") return result;
    await notifyAfterNativeSigning(options, result.operationId);
    return submitDurableSignedOperation(database, result.operationId, options);
  } finally {
    rpc.cancelPending();
  }
}

/**
 * Qualification-only continuation for one exact reviewing source. The fee
 * preparation grants no signing authority: the admitted execution atomically
 * retires its source, rebuilds every profile check, opens a fresh native
 * review, and only then may persist and submit the successor bytes.
 */
export async function executeAndSubmitNativeTransferFeeEdit(
  database: SQLiteDatabase,
  input: NativeTransferPreflightRequest,
  feeEdit: Eip1559FeeEditPreparation,
  options: NativeReviewTransactionOptions = {},
): Promise<
  ProductionTransactionResult<
    Exclude<NativeTransferSigningAuthorization, { readonly outcome: "signed" }>
  >
> {
  const status = await nativeVault.getStatus();
  if (
    status.qualificationBuild !== true ||
    status.canEditEip1559Fees !== true ||
    status.canSignNativeTransfer !== true
  ) {
    throw new Error("Native fee editing is not enabled in this build");
  }
  const rpc = await currentRpc(database);
  try {
    const result = await runWithCancellation(rpc, options.signal, () =>
      executeAdmittedNativeTransferFeeEdit(
        database,
        rpc,
        nativeVault,
        input,
        feeEdit,
        {
          randomBytes: getRandomBytesAsync,
          ...(options.nowMs ? { nowMs: options.nowMs } : {}),
          ...(options.signal ? { signal: options.signal } : {}),
          ...(options.beforeNativeSigning && {
            beforeNativeSigning: options.beforeNativeSigning,
          }),
        },
      ),
    );
    if (result.outcome !== "signed") return result;
    await notifyAfterNativeSigning(options, result.operationId);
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
  options: ContractCallTransactionOptions = {},
): Promise<
  ProductionTransactionResult<
    Exclude<ContractCallSigningAuthorization, { readonly outcome: "signed" }>
  >
> {
  const rpc = await currentRpc(database);
  const executionOptions: ContractCallExecutionOptions = {
    randomBytes: getRandomBytesAsync,
    ...(options.requestedGasLimit !== undefined && {
      requestedGasLimit: options.requestedGasLimit,
    }),
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.nowMs ? { nowMs: options.nowMs } : {}),
    ...(options.beforeNativeSigning && {
      beforeNativeSigning: options.beforeNativeSigning,
    }),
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
    await notifyAfterNativeSigning(options, result.operationId);
    return submitDurableSignedOperation(database, result.operationId, options);
  } finally {
    rpc.cancelPending();
  }
}

export async function executeAndSubmitContractCallFeeEdit(
  database: SQLiteDatabase,
  authorityCandidate: unknown,
  paramsCandidate: unknown,
  feeEdit: Eip1559FeeEditPreparation,
  options: ContractCallTransactionOptions = {},
): Promise<
  ProductionTransactionResult<
    Exclude<ContractCallSigningAuthorization, { readonly outcome: "signed" }>
  >
> {
  const status = await nativeVault.getStatus();
  if (
    status.qualificationBuild !== true ||
    status.canEditEip1559Fees !== true ||
    status.canSignContractCall !== true
  ) {
    throw new Error("Contract-call fee editing is not enabled in this build");
  }
  const rpc = await currentRpc(database);
  const executionOptions: ContractCallExecutionOptions = {
    randomBytes: getRandomBytesAsync,
    ...(options.requestedGasLimit !== undefined && {
      requestedGasLimit: options.requestedGasLimit,
    }),
    ...(options.nowMs ? { nowMs: options.nowMs } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.beforeNativeSigning && {
      beforeNativeSigning: options.beforeNativeSigning,
    }),
  };
  try {
    const result = await runWithCancellation(rpc, options.signal, () =>
      executeAdmittedContractCallFeeEdit(
        database,
        rpc,
        nativeVault,
        authorityCandidate,
        paramsCandidate,
        feeEdit,
        executionOptions,
      ),
    );
    if (result.outcome !== "signed") return result;
    await notifyAfterNativeSigning(options, result.operationId);
    return submitDurableSignedOperation(database, result.operationId, options);
  } finally {
    rpc.cancelPending();
  }
}

/** ERC-20 has an independently literal-false JS/native admission gate. */
export async function executeAndSubmitErc20Transfer(
  database: SQLiteDatabase,
  input: Erc20TransferExecutionInput,
  options: ProductionTransactionOptions = {},
): Promise<
  ProductionTransactionResult<
    Exclude<Erc20TransferSigningAuthorization, { readonly outcome: "signed" }>
  >
> {
  let status: Awaited<ReturnType<typeof nativeVault.getStatus>>;
  try {
    status = await nativeVault.getStatus();
  } catch {
    throw new Erc20TransferExecutionError("unavailable");
  }
  if (
    ERC20_TRANSFER_EXECUTION_ENABLED !== true &&
    (status.qualificationBuild !== true || status.canTransferErc20 !== true)
  ) {
    throw new Erc20TransferExecutionError("unavailable");
  }
  let rpc: RpcRouter;
  try {
    rpc = await currentRpc(database);
  } catch {
    throw new Erc20TransferExecutionError("storage-failed");
  }
  try {
    const result = await runWithCancellation(rpc, options.signal, () =>
      executeProductionErc20Transfer(database, rpc, nativeVault, input, {
        randomBytes: getRandomBytesAsync,
        qualificationBuild: status.qualificationBuild,
        ...(options.nowMs ? { nowMs: options.nowMs } : {}),
        ...(options.signal ? { signal: options.signal } : {}),
        ...(options.beforeNativeSigning && {
          beforeNativeSigning: options.beforeNativeSigning,
        }),
      }),
    );
    if (result.outcome !== "signed") return result;
    await notifyAfterNativeSigning(options, result.operationId);
    return submitDurableSignedOperation(database, result.operationId, options);
  } finally {
    rpc.cancelPending();
  }
}

export async function executeAndSubmitErc20TransferFeeEdit(
  database: SQLiteDatabase,
  input: Erc20TransferExecutionInput,
  feeEdit: Eip1559FeeEditPreparation,
  options: ProductionTransactionOptions = {},
): Promise<
  ProductionTransactionResult<
    Exclude<Erc20TransferSigningAuthorization, { readonly outcome: "signed" }>
  >
> {
  let status: Awaited<ReturnType<typeof nativeVault.getStatus>>;
  try {
    status = await nativeVault.getStatus();
  } catch {
    throw new Erc20TransferExecutionError("unavailable");
  }
  if (
    status.qualificationBuild !== true ||
    status.canEditEip1559Fees !== true ||
    status.canTransferErc20 !== true
  ) {
    throw new Erc20TransferExecutionError("unavailable");
  }
  let rpc: RpcRouter;
  try {
    rpc = await currentRpc(database);
  } catch {
    throw new Erc20TransferExecutionError("storage-failed");
  }
  try {
    const result = await runWithCancellation(rpc, options.signal, () =>
      executeAdmittedErc20TransferFeeEdit(
        database,
        rpc,
        nativeVault,
        input,
        feeEdit,
        {
          randomBytes: getRandomBytesAsync,
          ...(options.nowMs ? { nowMs: options.nowMs } : {}),
          ...(options.signal ? { signal: options.signal } : {}),
          ...(options.beforeNativeSigning && {
            beforeNativeSigning: options.beforeNativeSigning,
          }),
        },
      ),
    );
    if (result.outcome !== "signed") return result;
    await notifyAfterNativeSigning(options, result.operationId);
    return submitDurableSignedOperation(database, result.operationId, options);
  } finally {
    rpc.cancelPending();
  }
}

/** Exact type-4 self-revocation; distribution rejects before opening SQLite/RPC. */
export async function executeAndSubmitEip7702Revocation(
  database: SQLiteDatabase,
  target: Readonly<{ readonly accountId: string; readonly address: string }>,
  options: ProductionTransactionOptions = {},
): Promise<
  ProductionTransactionResult<
    Exclude<
      Eip7702RevocationSigningAuthorization,
      { readonly outcome: "signed" }
    >
  >
> {
  const status = await nativeVault.getStatus();
  if (
    EIP7702_REVOCATION_EXECUTION_ENABLED !== true &&
    (status.qualificationBuild !== true || status.canRevokeEip7702 !== true)
  ) {
    throw new Eip7702RevocationExecutionError("unavailable");
  }
  const rpc = await currentRpc(database);
  try {
    const result = await runWithCancellation(rpc, options.signal, () =>
      executeProductionEip7702Revocation(database, rpc, nativeVault, {
        randomBytes: getRandomBytesAsync,
        qualificationBuild: status.qualificationBuild,
        target,
        ...(options.signal ? { signal: options.signal } : {}),
        ...(options.nowMs ? { nowMs: options.nowMs } : {}),
      }),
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
    await rememberSubmittedTargetBestEffort(database, operation);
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
    await rememberSubmittedTargetBestEffort(database, operation);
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
