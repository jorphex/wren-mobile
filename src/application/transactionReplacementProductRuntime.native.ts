import type { SQLiteDatabase } from "expo-sqlite";

import WrenVaultModule from "../../modules/wren-vault";
import { nativeVault } from "../adapters/nativeVault/vault";
import { readAccountRegistryInTransaction } from "../adapters/sqlite/accountRegistry";
import { readEvmChainRegistryInTransaction } from "../adapters/sqlite/chains";
import { isSweepCallOperation } from "../adapters/sqlite/sweepOperations";
import {
  createTransactionReplacementRepository,
  listTransactionReplacementAttempts,
  readTransactionReplacementLineage,
  type TransactionReplacementAttempt,
  type TransactionReplacementLineage,
} from "../adapters/sqlite/transactionReplacement";
import { readTransactionOperation } from "../adapters/sqlite/transactionOperations";
import type { TransactionOperation } from "../adapters/sqlite/transactionOperations";
import { discardRecoveredSignedTransactionReplacement } from "./transactionReplacement";
import type {
  ReconcileTransactionReplacementResult,
  SubmitTransactionReplacementResult,
  TransactionReplacementUnavailableReason,
} from "./transactionReplacement";
import { createAdmittedTransactionReplacementRuntime } from "./transactionReplacementRuntime.native";
import { nativeAuthorityCoordinator } from "./nativeSecretAccounts";
import { isReplacementEnvelopeSupported } from "./transactionReplacementEligibility";

export type TransactionReplacementProductReason =
  | TransactionReplacementUnavailableReason
  | "capability-unavailable"
  | "authority-unavailable"
  | "operation-ineligible";

export type TransactionReplacementProductView = Readonly<{
  authorityAvailable: boolean;
  eligible: boolean;
  reason: TransactionReplacementProductReason | null;
  lineage: TransactionReplacementLineage | null;
  attempts: readonly TransactionReplacementAttempt[];
  activeAttempt: TransactionReplacementAttempt | null;
}>;

export type ExecuteTransactionReplacementResult =
  | Readonly<{
      outcome: "submitted" | "uncertain";
      attempt: TransactionReplacementAttempt;
    }>
  | Readonly<{
      outcome: "rejected" | "expired" | "interrupted";
      attempt: TransactionReplacementAttempt;
    }>
  | Readonly<{
      outcome: "unavailable";
      reason: TransactionReplacementProductReason;
      attempt?: TransactionReplacementAttempt;
    }>;

function isEligibleOperation(
  operation: TransactionOperation | null,
): operation is TransactionOperation & Readonly<{ hash: string }> {
  return (
    operation !== null &&
    operation.hash !== null &&
    isReplacementEnvelopeSupported(operation)
  );
}

async function capabilityAvailable(): Promise<boolean> {
  if (WrenVaultModule.qualificationBuild !== true) return false;
  try {
    const status = await nativeVault.getStatus();
    return (
      status.qualificationBuild === true &&
      status.canSignEip1559Replacement === true
    );
  } catch {
    return false;
  }
}

async function currentAuthorityMatches(
  database: SQLiteDatabase,
  operation: TransactionOperation,
): Promise<boolean> {
  let matches = false;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const accounts = await readAccountRegistryInTransaction(transaction);
    const chains = await readEvmChainRegistryInTransaction(transaction);
    matches =
      accounts.selected?.type !== "watch" &&
      accounts.selected?.id === operation.signerId &&
      chains.chains.some(
        (chain) => chain.id === operation.chainId && chain.enabled,
      );
  });
  return matches;
}

function runtime(database: SQLiteDatabase) {
  return createAdmittedTransactionReplacementRuntime({
    database,
    native: nativeVault,
    nativeAuthority: nativeAuthorityCoordinator,
  });
}

/** Reads local lineage only; it performs no RPC work and grants no authority. */
export async function readTransactionReplacementProductView(
  database: SQLiteDatabase,
  operationId: string,
): Promise<TransactionReplacementProductView> {
  if (WrenVaultModule.qualificationBuild !== true) {
    return Object.freeze({
      eligible: false,
      authorityAvailable: false,
      reason: "capability-unavailable",
      lineage: null,
      attempts: Object.freeze([]),
      activeAttempt: null,
    });
  }
  const operation = await readTransactionOperation(database, operationId);
  if (
    !isEligibleOperation(operation) ||
    (await isSweepCallOperation(database, operation.operationId))
  ) {
    return Object.freeze({
      eligible: false,
      authorityAvailable: false,
      reason: "operation-ineligible",
      lineage: null,
      attempts: Object.freeze([]),
      activeAttempt: null,
    });
  }
  const lineageId = `txrl:${operation.hash.slice(2)}`;
  const lineage = await readTransactionReplacementLineage(database, lineageId);
  const attempts =
    lineage === null
      ? Object.freeze([])
      : await listTransactionReplacementAttempts(database, lineageId);
  const activeAttempt =
    attempts.find((attempt) =>
      [
        "reviewing",
        "signed",
        "signed-resolution-required",
        "submitting",
        "submission-uncertain",
        "submitted",
      ].includes(attempt.state),
    ) ?? null;
  const liveCapability = await capabilityAvailable();
  const authorityMatches =
    liveCapability && (await currentAuthorityMatches(database, operation));
  return Object.freeze({
    authorityAvailable: authorityMatches,
    eligible: activeAttempt === null && authorityMatches,
    reason:
      activeAttempt !== null
        ? "already-pending"
        : !liveCapability
          ? "capability-unavailable"
          : authorityMatches
            ? null
            : "authority-unavailable",
    lineage,
    attempts,
    activeAttempt,
  });
}

/**
 * Opens one dedicated native pair review and, only after approval, makes one
 * bounded submission attempt. Cancel remains a competing same-nonce attempt;
 * this result never claims the original was cancelled.
 */
export async function executeTransactionReplacement(
  database: SQLiteDatabase,
  input: Readonly<{
    originalOperationId: string;
    replacementKind: "speed-up" | "cancel";
    signal?: AbortSignal;
    onSubmitting?: () => void;
  }>,
): Promise<ExecuteTransactionReplacementResult> {
  const operation = await readTransactionOperation(
    database,
    input.originalOperationId,
  );
  if (
    !isEligibleOperation(operation) ||
    (await isSweepCallOperation(database, operation.operationId))
  ) {
    return Object.freeze({
      outcome: "unavailable",
      reason: "operation-ineligible",
    });
  }
  if (!(await capabilityAvailable())) {
    return Object.freeze({
      outcome: "unavailable",
      reason: "capability-unavailable",
    });
  }
  if (!(await currentAuthorityMatches(database, operation))) {
    return Object.freeze({
      outcome: "unavailable",
      reason: "authority-unavailable",
    });
  }
  const admitted = runtime(database);
  const prepared = await admitted.prepare({
    originalOperationId: input.originalOperationId,
    replacementKind: input.replacementKind,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  });
  if (prepared.outcome !== "ready") {
    return Object.freeze({
      outcome: "unavailable",
      reason: prepared.reason,
      ...(prepared.activeAttempt === undefined
        ? {}
        : { attempt: prepared.activeAttempt }),
    });
  }
  const reviewed = await admitted.review({
    attemptId: prepared.attempt.attemptId,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  });
  if (reviewed.outcome !== "signed") return reviewed;
  input.onSubmitting?.();
  return admitted.submit({
    attemptId: reviewed.attempt.attemptId,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  });
}

export async function reconcileTransactionReplacementProduct(
  database: SQLiteDatabase,
  attemptId: string,
  signal?: AbortSignal,
): Promise<ReconcileTransactionReplacementResult> {
  if (!(await capabilityAvailable()))
    throw new Error("replacement-unavailable");
  return runtime(database).reconcile({
    attemptId,
    ...(signal === undefined ? {} : { signal }),
  });
}

export async function retryUncertainTransactionReplacementProduct(
  database: SQLiteDatabase,
  attemptId: string,
  signal?: AbortSignal,
): Promise<SubmitTransactionReplacementResult> {
  if (!(await capabilityAvailable()))
    throw new Error("replacement-unavailable");
  return runtime(database).retryUncertain({
    attemptId,
    ...(signal === undefined ? {} : { signal }),
  });
}

export async function discardRecoveredTransactionReplacementProduct(
  database: SQLiteDatabase,
  attemptId: string,
): Promise<TransactionReplacementAttempt> {
  if (WrenVaultModule.qualificationBuild !== true)
    throw new Error("replacement-unavailable");
  return discardRecoveredSignedTransactionReplacement(
    createTransactionReplacementRepository(database),
    { attemptId },
  );
}
