import type { SQLiteDatabase } from "expo-sqlite";

import {
  BALANCE_PRIVACY_PREFERENCES_MAX,
  revalidateBalancePrivacyAccountId,
  revalidateBalancePrivacyPreference,
  revalidateBalancePrivacyScope,
  type BalancePrivacyPreference,
  type BalancePrivacyScope,
} from "../../domain/balancePrivacy";

interface GlobalRow {
  readonly singleton: unknown;
  readonly preference: unknown;
}

interface HiddenRow {
  readonly account_id: unknown;
  readonly chain_id: unknown;
  readonly asset_id: unknown;
}

export type BalancePrivacyPreferencesListener = () => void;

const listeners = new Set<BalancePrivacyPreferencesListener>();

function fail(message: string): never {
  throw new Error(`Balance privacy preferences are corrupt: ${message}`);
}

function decodeGlobal(rows: readonly GlobalRow[]): BalancePrivacyPreference {
  if (rows.length !== 1 || rows[0]?.singleton !== 1) fail("global row");
  try {
    return revalidateBalancePrivacyPreference(rows[0].preference);
  } catch {
    return fail("global preference");
  }
}

function decodeHidden(row: HiddenRow): BalancePrivacyScope {
  try {
    return revalidateBalancePrivacyScope({
      accountId: row.account_id,
      chainId: row.chain_id,
      assetId: row.asset_id,
    });
  } catch {
    return fail("hidden row");
  }
}

async function readGlobal(
  database: SQLiteDatabase,
): Promise<BalancePrivacyPreference> {
  return decodeGlobal(
    await database.getAllAsync<GlobalRow>(
      "SELECT singleton, preference FROM balance_privacy_settings",
    ),
  );
}

async function listHidden(
  database: SQLiteDatabase,
): Promise<readonly BalancePrivacyScope[]> {
  const rows = await database.getAllAsync<HiddenRow>(
    `SELECT account_id, chain_id, asset_id
     FROM hidden_balance_assets
     ORDER BY account_id ASC, chain_id ASC, asset_id ASC
     LIMIT ${BALANCE_PRIVACY_PREFERENCES_MAX + 1}`,
  );
  if (rows.length > BALANCE_PRIVACY_PREFERENCES_MAX) fail("hidden capacity");
  return Object.freeze(rows.map(decodeHidden));
}

function sameScope(
  left: BalancePrivacyScope,
  right: BalancePrivacyScope,
): boolean {
  return (
    left.accountId === right.accountId &&
    left.chainId === right.chainId &&
    left.assetId === right.assetId
  );
}

/** Process-local presentation refresh signal emitted only after a committed mutation. */
export function subscribeToBalancePrivacyPreferences(
  listener: BalancePrivacyPreferencesListener,
): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function notifyBalancePrivacyPreferencesChanged(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // One presentation consumer cannot block another from withdrawing data.
    }
  }
}

export async function readGlobalBalancePrivacyPreference(
  database: SQLiteDatabase,
): Promise<BalancePrivacyPreference> {
  return readGlobal(database);
}

export async function setGlobalBalancePrivacyPreference(
  database: SQLiteDatabase,
  candidate: unknown,
): Promise<BalancePrivacyPreference> {
  let preference: BalancePrivacyPreference;
  try {
    preference = revalidateBalancePrivacyPreference(candidate);
  } catch {
    return fail("global preference");
  }
  let persisted: BalancePrivacyPreference | undefined;
  let changed = false;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const current = await readGlobal(transaction);
    if (current === preference) {
      persisted = current;
      return;
    }
    const result = await transaction.runAsync(
      `UPDATE balance_privacy_settings SET preference = $preference
       WHERE singleton = 1`,
      { $preference: preference },
    );
    if (result.changes !== 1) fail("global update");
    persisted = await readGlobal(transaction);
    if (persisted !== preference) fail("global verification");
    changed = true;
  });
  if (!persisted) fail("global write");
  if (changed) notifyBalancePrivacyPreferencesChanged();
  return persisted;
}

/** False means visible/default; no row may represent a native asset. */
export async function isBalanceAssetHidden(
  database: SQLiteDatabase,
  candidate: unknown,
): Promise<boolean> {
  let scope: BalancePrivacyScope;
  try {
    scope = revalidateBalancePrivacyScope(candidate);
  } catch {
    return fail("scope");
  }
  return (await listHidden(database)).some((row) => sameScope(row, scope));
}

/** Returns a selected account's strict, bounded hidden ERC-20 scopes. */
export async function listHiddenBalanceAssets(
  database: SQLiteDatabase,
  accountIdCandidate: unknown,
): Promise<readonly BalancePrivacyScope[]> {
  let accountId: string;
  try {
    accountId = revalidateBalancePrivacyAccountId(accountIdCandidate);
  } catch {
    return fail("account");
  }
  return Object.freeze(
    (await listHidden(database)).filter(
      (scope) => scope.accountId === accountId,
    ),
  );
}

/** Idempotently creates/removes one strict ERC-20 hide row and returns its state. */
export async function setBalanceAssetHidden(
  database: SQLiteDatabase,
  candidate: unknown,
  hidden: unknown,
): Promise<boolean> {
  let scope: BalancePrivacyScope;
  try {
    scope = revalidateBalancePrivacyScope(candidate);
  } catch {
    return fail("scope");
  }
  if (typeof hidden !== "boolean") fail("hidden state");
  let persisted: boolean | undefined;
  let changed = false;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const rows = await listHidden(transaction);
    const existing = rows.some((row) => sameScope(row, scope));
    if (existing === hidden) {
      persisted = existing;
      return;
    }
    if (hidden && rows.length >= BALANCE_PRIVACY_PREFERENCES_MAX) {
      fail("hidden capacity");
    }
    const result = hidden
      ? await transaction.runAsync(
          `INSERT INTO hidden_balance_assets (account_id, chain_id, asset_id)
           VALUES ($accountId, $chainId, $assetId)`,
          {
            $accountId: scope.accountId,
            $chainId: scope.chainId,
            $assetId: scope.assetId,
          },
        )
      : await transaction.runAsync(
          `DELETE FROM hidden_balance_assets
           WHERE account_id = $accountId AND chain_id = $chainId
             AND asset_id = $assetId`,
          {
            $accountId: scope.accountId,
            $chainId: scope.chainId,
            $assetId: scope.assetId,
          },
        );
    if (result.changes !== 1) fail("hidden update");
    persisted = (await listHidden(transaction)).some((row) =>
      sameScope(row, scope),
    );
    if (persisted !== hidden) fail("hidden verification");
    changed = true;
  });
  if (persisted === undefined) fail("hidden write");
  if (changed) notifyBalancePrivacyPreferencesChanged();
  return persisted;
}
