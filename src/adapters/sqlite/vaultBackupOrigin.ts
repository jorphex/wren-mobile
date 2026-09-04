import type { SQLiteDatabase } from "expo-sqlite";

import {
  backupReminderVisible,
  revalidateVaultBackupOrigin,
  type VaultBackupOrigin,
} from "../../domain/vaultBackupOrigin";

interface OriginRow {
  readonly vault_id: unknown;
  readonly origin: unknown;
}

const VAULT_ID = /^[0-9a-f]{32}$/;
const MAX_VAULT_BACKUP_ORIGINS = 50;

function fail(message: string): never {
  throw new Error(`Vault backup origins are corrupt: ${message}`);
}

function decodeOrigin(row: OriginRow): {
  vaultId: string;
  origin: VaultBackupOrigin;
} {
  if (typeof row.vault_id !== "string" || !VAULT_ID.test(row.vault_id)) {
    fail("vault id");
  }
  let origin: VaultBackupOrigin;
  try {
    origin = revalidateVaultBackupOrigin(row.origin);
  } catch {
    return fail("origin");
  }
  return { vaultId: row.vault_id, origin };
}

/**
 * Records presentation-only provenance for a vault the app just created or
 * imported. Idempotent: re-recording the same origin is a no-op.
 */
export async function recordVaultBackupOrigin(
  database: SQLiteDatabase,
  vaultIdCandidate: unknown,
  originCandidate: unknown,
): Promise<VaultBackupOrigin> {
  if (
    typeof vaultIdCandidate !== "string" ||
    !VAULT_ID.test(vaultIdCandidate)
  ) {
    return fail("vault id");
  }
  let origin: VaultBackupOrigin;
  try {
    origin = revalidateVaultBackupOrigin(originCandidate);
  } catch {
    return fail("origin");
  }
  let persisted: VaultBackupOrigin | undefined;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const existing = await transaction.getFirstAsync<OriginRow>(
      "SELECT vault_id, origin FROM vault_backup_origin WHERE vault_id = $vaultId",
      { $vaultId: vaultIdCandidate },
    );
    if (existing) {
      // A vault keeps the origin it was admitted with; a later flow must not
      // rewrite provenance and change whether the reminder is visible.
      let stored: VaultBackupOrigin;
      try {
        stored = revalidateVaultBackupOrigin(existing.origin);
      } catch {
        return fail("origin row");
      }
      persisted = stored;
      return;
    }
    const rows = await transaction.getAllAsync<OriginRow>(
      `SELECT vault_id, origin FROM vault_backup_origin
       ORDER BY vault_id ASC LIMIT ${MAX_VAULT_BACKUP_ORIGINS + 1}`,
    );
    if (rows.length >= MAX_VAULT_BACKUP_ORIGINS) fail("origin capacity");
    const result = await transaction.runAsync(
      `INSERT INTO vault_backup_origin (vault_id, origin)
       VALUES ($vaultId, $origin)`,
      { $vaultId: vaultIdCandidate, $origin: origin },
    );
    if (result.changes !== 1) fail("origin insert");
    persisted = origin;
  });
  if (!persisted) fail("origin write");
  return persisted;
}

/** Strict, bounded origin map for every tracked vault (empty, never undefined). */
export async function listVaultBackupOrigins(
  database: SQLiteDatabase,
): Promise<Readonly<Record<string, VaultBackupOrigin>>> {
  const rows = await database.getAllAsync<OriginRow>(
    `SELECT vault_id, origin FROM vault_backup_origin
     ORDER BY vault_id ASC LIMIT ${MAX_VAULT_BACKUP_ORIGINS + 1}`,
  );
  if (rows.length > MAX_VAULT_BACKUP_ORIGINS) fail("origin capacity");
  const origins: Record<string, VaultBackupOrigin> = {};
  for (const row of rows) {
    const decoded = decodeOrigin(row);
    origins[decoded.vaultId] = decoded.origin;
  }
  return Object.freeze(origins);
}

/**
 * Whether the pending backup for this vault still warrants the user-facing
 * reminder. Unknown provenance keeps the historical visible behavior.
 */
export async function isVaultBackupReminderVisible(
  database: SQLiteDatabase,
  vaultIdCandidate: unknown,
): Promise<boolean> {
  if (
    typeof vaultIdCandidate !== "string" ||
    !VAULT_ID.test(vaultIdCandidate)
  ) {
    return fail("vault id");
  }
  const row = await database.getFirstAsync<OriginRow>(
    "SELECT vault_id, origin FROM vault_backup_origin WHERE vault_id = $vaultId",
    { $vaultId: vaultIdCandidate },
  );
  if (row && typeof row.vault_id !== "string") fail("origin row");
  let origin: VaultBackupOrigin | undefined;
  if (row) {
    try {
      origin = revalidateVaultBackupOrigin(row.origin);
    } catch {
      return fail("origin");
    }
  }
  return backupReminderVisible(origin);
}
