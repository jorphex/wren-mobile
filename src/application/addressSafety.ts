import type { SQLiteDatabase } from "expo-sqlite";

import { readOutboundTargetMemory } from "../adapters/sqlite/outboundTargetMemory";
import { readRecentSubmittedAddresses } from "../adapters/sqlite/transactionOperations";
import {
  addressSafetyPositions,
  type AddressSafetyHint,
} from "../domain/addressSafety";
import { hashOutboundTarget } from "../domain/outboundTargetMemory";

const RETENTION_MS = 365 * 24 * 60 * 60 * 1_000;

/** Advisory evidence stays local and never changes an admitted signing request. */
export async function assessOutboundAddresses(
  database: SQLiteDatabase,
  signerId: string,
  addresses: readonly string[],
  now = Date.now(),
): Promise<readonly AddressSafetyHint[]> {
  if (addresses.length === 0) return [];
  const hints: AddressSafetyHint[] = [];
  try {
    // Read the hashes and outbox together so Clear Activity cannot split the snapshot.
    await database.withExclusiveTransactionAsync(async (transaction) => {
      const cutoff = Math.max(0, now - RETENTION_MS);
      const memory = await readOutboundTargetMemory(
        transaction,
        signerId,
        cutoff,
        now,
      );
      if (memory.length === 0) return;
      const exact = new Set(memory.map((row) => row.target_hash));
      const historyKeys = new Set(
        memory.map(
          (row) => `${row.chain_id}:${row.profile}:${row.target_hash}`,
        ),
      );
      const unknown: string[] = [];
      for (const address of new Set(
        addresses.map((value) => value.toLowerCase()),
      )) {
        if (exact.has(hashOutboundTarget(address))) {
          hints.push({ address, matchingPositions: [] });
        } else {
          unknown.push(address);
        }
      }
      if (unknown.length === 0) return;
      const prior = await readRecentSubmittedAddresses(
        transaction,
        signerId,
        cutoff,
        now,
        historyKeys,
      );
      for (const address of unknown) {
        let best: readonly number[] = [];
        for (const previous of prior) {
          const positions = addressSafetyPositions(address, previous);
          if (positions.length > best.length) best = positions;
        }
        if (best.length > 0) hints.push({ address, matchingPositions: best });
      }
    });
  } catch {
    // Corrupt or unavailable history can never produce a positive prior-use label.
    return [];
  }
  return hints;
}
