import type { SQLiteDatabase } from "expo-sqlite";

import { nativeVault } from "../adapters/nativeVault/vault";
import {
  executeAndSubmitContractCall,
  type ProductionTransactionOptions,
} from "./transactionExecutionRuntime.native";
import {
  allowanceConfigFingerprint,
  approvalRevocationCall,
  approvalRevocationIntentIdentity,
  canReviewTokenApproval,
  checkTokenAllowance,
  readObservedTokenApproval,
  type ObservedTokenApproval,
} from "./tokenApprovals";

const activeAccounts = new Set<string>();

/** Revoke an observed permission through the existing protected contract review. */
export async function revokeObservedTokenApproval(
  database: SQLiteDatabase,
  candidate: ObservedTokenApproval,
  options: ProductionTransactionOptions = {},
) {
  if (activeAccounts.has(candidate.accountId))
    throw new Error("Approval review is already opening");
  activeAccounts.add(candidate.accountId);
  try {
    const initial = await readObservedTokenApproval(database, candidate);
    const fingerprint = allowanceConfigFingerprint(initial.chain);
    const assertCurrent = async () => {
      if (options.signal?.aborted) throw new Error("Approval review cancelled");
      const current = await readObservedTokenApproval(database, candidate);
      const status = await nativeVault.getStatus();
      if (
        current.account.type === "watch" ||
        !current.chain.enabled ||
        current.selectedChainId !== candidate.chainId ||
        allowanceConfigFingerprint(current.chain) !== fingerprint ||
        status.qualificationBuild !== true ||
        status.canSignContractCall !== true ||
        !canReviewTokenApproval(current.entry)
      )
        throw new Error("Approval review unavailable");
    };
    await assertCurrent();
    const assertPermission = async () => {
      const checked = await checkTokenAllowance(
        database,
        candidate,
        options.signal,
      );
      if (
        checked.phase !== "current" ||
        checked.amount === 0n ||
        checked.configFingerprint !== fingerprint
      )
        throw new Error("Approval unavailable or already revoked");
      await assertCurrent();
    };
    await assertPermission();
    const call = approvalRevocationCall(initial.entry);
    return await executeAndSubmitContractCall(
      database,
      {
        requestIdentity: approvalRevocationIntentIdentity(initial.entry),
        approvedChainId: candidate.chainId,
        approvedAccount: initial.account.address,
        expiresAt: Math.floor(Date.now() / 1_000) + 60,
      },
      [
        {
          version: "2.0.0",
          from: initial.account.address,
          chainId: `0x${BigInt(candidate.chainId.slice(7)).toString(16)}`,
          atomicRequired: false,
          calls: [{ ...call, value: "0x0" }],
        },
      ],
      {
        ...options,
        beforeNativeSigning: async () => {
          await options.beforeNativeSigning?.();
          await assertPermission();
        },
      },
    );
  } finally {
    activeAccounts.delete(candidate.accountId);
  }
}
