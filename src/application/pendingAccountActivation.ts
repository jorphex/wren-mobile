import type { SQLiteDatabase } from "expo-sqlite";

import { readPendingAccountActivation } from "../adapters/sqlite/pendingAccountActivation";
import type { WalletConnectAuthorityWithdrawal } from "../adapters/walletConnect/client";
import type { Account } from "../domain/account";
import type { NativeAuthorityCoordinator } from "./nativeAuthorityCoordinator";
import { selectCurrentAccount } from "./accountRegistry";
import { PendingAccountActivationRequiredError } from "./pendingAccountActivationError";

export type PendingAccountActivationSettlement =
  | Readonly<{ outcome: "none" }>
  | Readonly<{ outcome: "settled"; accountId: Account["id"] }>;

export async function requireNoPendingAccountActivation(
  database: SQLiteDatabase,
): Promise<void> {
  const accountId = await readPendingAccountActivation(database);
  if (accountId !== null) {
    throw new PendingAccountActivationRequiredError(accountId);
  }
}

export { PendingAccountActivationRequiredError } from "./pendingAccountActivationError";

/** Resumes only the persisted public account id; admission and native creation never repeat. */
export async function settlePendingAccountActivation(
  database: SQLiteDatabase,
  nativeAuthority: NativeAuthorityCoordinator,
  withdrawWalletConnect: (
    expectedAccountId: Account["id"],
  ) => Promise<WalletConnectAuthorityWithdrawal>,
  restoreWalletConnect: (expectedAccountId: Account["id"]) => Promise<void>,
): Promise<PendingAccountActivationSettlement> {
  const accountId = await readPendingAccountActivation(database);
  if (accountId === null) return Object.freeze({ outcome: "none" });
  const registry = await selectCurrentAccount(
    database,
    nativeAuthority,
    withdrawWalletConnect,
    restoreWalletConnect,
    accountId,
  );
  if (registry.selected?.id !== accountId) {
    throw new Error("Pending account did not remain selected");
  }
  return Object.freeze({ outcome: "settled", accountId });
}
