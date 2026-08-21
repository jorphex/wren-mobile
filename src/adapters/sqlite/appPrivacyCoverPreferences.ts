import type { SQLiteDatabase } from "expo-sqlite";

import {
  revalidateAppPrivacyCoverPreference,
  type AppPrivacyCoverPreference,
} from "../../domain/appPrivacyCover";

interface PreferenceRow {
  readonly singleton: unknown;
  readonly preference: unknown;
}

const listeners = new Set<() => void>();

function fail(): never {
  throw new Error("App privacy cover preference is corrupt");
}

function decode(rows: readonly PreferenceRow[]): AppPrivacyCoverPreference {
  if (rows.length !== 1 || rows[0]?.singleton !== 1) return fail();
  try {
    return revalidateAppPrivacyCoverPreference(rows[0].preference);
  } catch {
    return fail();
  }
}

async function read(
  database: SQLiteDatabase,
): Promise<AppPrivacyCoverPreference> {
  return decode(
    await database.getAllAsync<PreferenceRow>(
      "SELECT singleton, preference FROM app_privacy_cover_settings",
    ),
  );
}

/** Post-commit process-local refresh signal; consumers reread SQLite. */
export function subscribeToAppPrivacyCoverPreference(
  listener: () => void,
): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** For one larger caller-owned transaction that has already committed. */
export function notifyAppPrivacyCoverPreferenceChanged(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // A presentation listener must not stop other consumers refreshing.
    }
  }
}

export async function readAppPrivacyCoverPreference(
  database: SQLiteDatabase,
): Promise<AppPrivacyCoverPreference> {
  return read(database);
}

export async function setAppPrivacyCoverPreference(
  database: SQLiteDatabase,
  candidate: unknown,
): Promise<AppPrivacyCoverPreference> {
  let preference: AppPrivacyCoverPreference;
  try {
    preference = revalidateAppPrivacyCoverPreference(candidate);
  } catch {
    return fail();
  }
  let persisted: AppPrivacyCoverPreference | undefined;
  let changed = false;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const current = await read(transaction);
    if (current === preference) {
      persisted = current;
      return;
    }
    const result = await transaction.runAsync(
      `UPDATE app_privacy_cover_settings SET preference = $preference
       WHERE singleton = 1`,
      { $preference: preference },
    );
    if (result.changes !== 1) return fail();
    persisted = await read(transaction);
    if (persisted !== preference) return fail();
    changed = true;
  });
  if (!persisted) return fail();
  if (changed) notifyAppPrivacyCoverPreferenceChanged();
  return persisted;
}
