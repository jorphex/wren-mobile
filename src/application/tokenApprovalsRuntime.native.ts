import type { SQLiteDatabase } from "expo-sqlite";

import { nativeVault } from "../adapters/nativeVault/vault";
import { findReviewedTokenCatalogEntry } from "../domain/reviewedTokenCatalog";
import {
  executeAndSubmitContractCall,
  type ProductionTransactionOptions,
} from "./transactionExecutionRuntime.native";
import {
  allowanceConfigFingerprint,
  checkTokenAllowance,
  readObservedTokenApproval,
  type ObservedTokenApproval,
} from "./tokenApprovals";

const activeAccounts = new Set<string>();

/** Revoke only the exact locally observed spender, through ordinary protected contract review. */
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
        !["eip155:1", "eip155:8453", "eip155:11155111"].includes(
          current.chain.id,
        ) ||
        status.qualificationBuild !== true ||
        status.canSignContractCall !== true ||
        !findReviewedTokenCatalogEntry(current.chain.id, current.entry.token)
      )
        throw new Error("Approval review unavailable");
    };
    await assertCurrent();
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
      throw new Error("Allowance unavailable or already zero");
    await assertCurrent();
    const data = `0x095ea7b3${candidate.spender.slice(2).toLowerCase().padStart(64, "0")}${"0".repeat(64)}`;
    return await executeAndSubmitContractCall(
      database,
      {
        requestIdentity: `token-approval-revoke:${candidate.id.slice(2)}`,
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
          calls: [{ to: candidate.token, data, value: "0x0" }],
        },
      ],
      {
        ...options,
        beforeNativeSigning: async () => {
          await assertCurrent();
          await options.beforeNativeSigning?.();
          await assertCurrent();
        },
      },
    );
  } finally {
    activeAccounts.delete(candidate.accountId);
  }
}
