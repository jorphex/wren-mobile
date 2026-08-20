import type { SQLiteDatabase } from "expo-sqlite";
import { hasSubmittedOutboundTarget } from "../adapters/sqlite/outboundTargetMemory";
import type { TransactionOperationProfile } from "../adapters/sqlite/transactionOperations";

/** Produces only the additive "new recipient" risk; it never marks a target trusted. */
export async function deriveOutboundTargetRisk(
  database: SQLiteDatabase,
  input: {
    readonly accountId: string;
    readonly chainId: string;
    readonly profile: TransactionOperationProfile;
    readonly targetAddress: string;
  },
): Promise<Readonly<{ readonly newRecipient: boolean }>> {
  return Object.freeze({
    newRecipient: !(await hasSubmittedOutboundTarget(database, input)),
  });
}
