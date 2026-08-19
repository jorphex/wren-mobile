import type { SQLiteDatabase } from "expo-sqlite";

import {
  createSecretAccount,
  createWatchOnlyAccount,
  type Account,
} from "../../domain/account";

interface AccountRegistryRow {
  readonly id: string;
  readonly type: string;
  readonly address: string;
  readonly vault_id: string | null;
  readonly derivation_path: string | null;
  readonly registry_vault_id: string | null;
  readonly registry_kind: string | null;
}

interface AccountSettingsRow {
  readonly singleton: number;
  readonly selected_account_id: string | null;
}

export interface AccountRegistrySnapshot {
  readonly accounts: readonly Account[];
  readonly selected: Account | null;
}

export interface AccountRemovalExclusions {
  readonly excludeAccountIds?: readonly Account["id"][];
  readonly excludeVaultId?: string;
}

/** Reads one internally consistent, revalidated account-authority snapshot. */
export async function readAccountRegistry(
  database: SQLiteDatabase,
): Promise<AccountRegistrySnapshot> {
  let snapshot: AccountRegistrySnapshot | undefined;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    snapshot = await readAccountRegistryInTransaction(transaction);
  });
  if (!snapshot) throw new Error("Unable to read persisted account registry");
  return snapshot;
}

/** Reads the registry through a caller-owned exclusive transaction. */
export async function readAccountRegistryInTransaction(
  database: SQLiteDatabase,
): Promise<AccountRegistrySnapshot> {
  const accounts = await readLiveAccountsInTransaction(database);
  const settings = await readSettingsInTransaction(database);
  const selected =
    settings.selected_account_id === null
      ? null
      : (accounts.find(
          (account) => account.id === settings.selected_account_id,
        ) ?? null);
  if (settings.selected_account_id !== null && selected === null) {
    throw new Error("Selected account must be live and admitted");
  }
  if (
    (accounts.length === 0 && selected !== null) ||
    (accounts.length !== 0 && selected === null)
  ) {
    throw new Error("Selected account setting is missing or corrupt");
  }
  return Object.freeze({ accounts, selected });
}

/** Selects one exact live account atomically. */
export async function setSelectedAccount(
  database: SQLiteDatabase,
  accountId: Account["id"],
): Promise<void> {
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const registry = await readAccountRegistryInTransaction(transaction);
    if (!registry.accounts.some((account) => account.id === accountId)) {
      throw new Error("Selected account must be live and admitted");
    }
    const updated = await transaction.runAsync(
      `UPDATE account_settings
       SET selected_account_id = $accountId
       WHERE singleton = 1`,
      { $accountId: accountId },
    );
    if (updated.changes !== 1) {
      throw new Error("Selected account setting is missing or corrupt");
    }
    const after = await readAccountRegistryInTransaction(transaction);
    if (after.selected?.id !== accountId) {
      throw new Error("Selected account update verification failed");
    }
  });
}

/** Compare-and-sets the selected account so a stale coordinator cannot win. */
export async function setSelectedAccountIfCurrent(
  database: SQLiteDatabase,
  expectedAccountId: Account["id"],
  nextAccountId: Account["id"],
): Promise<void> {
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const registry = await readAccountRegistryInTransaction(transaction);
    if (registry.selected?.id !== expectedAccountId) {
      throw new Error("Selected account authority changed");
    }
    if (!registry.accounts.some((account) => account.id === nextAccountId)) {
      throw new Error("Selected account must be live and admitted");
    }
    const updated = await transaction.runAsync(
      `UPDATE account_settings
       SET selected_account_id = $nextAccountId
       WHERE singleton = 1 AND selected_account_id = $expectedAccountId`,
      {
        $expectedAccountId: expectedAccountId,
        $nextAccountId: nextAccountId,
      },
    );
    if (updated.changes !== 1) {
      throw new Error("Selected account compare-and-set failed");
    }
    const after = await readAccountRegistryInTransaction(transaction);
    if (after.selected?.id !== nextAccountId) {
      throw new Error("Selected account update verification failed");
    }
  });
}

/**
 * Selects the first admitted account inside the admission transaction. A NULL
 * selection is valid only while no live accounts exist, so the newly admitted
 * account must be the sole live account at this boundary.
 */
export async function selectFirstAccountIfUnsetInTransaction(
  database: SQLiteDatabase,
  newAccountId: Account["id"],
): Promise<boolean> {
  const accounts = await readLiveAccountsInTransaction(database);
  if (!accounts.some((account) => account.id === newAccountId)) {
    throw new Error("New account is not live and admitted");
  }
  const settings = await readSettingsInTransaction(database);
  if (settings.selected_account_id !== null) {
    if (
      !accounts.some((account) => account.id === settings.selected_account_id)
    ) {
      throw new Error("Selected account setting is missing or corrupt");
    }
    return false;
  }
  if (accounts.length !== 1 || accounts[0]?.id !== newAccountId) {
    throw new Error("Unset account selection has conflicting live accounts");
  }
  const updated = await database.runAsync(
    `UPDATE account_settings
     SET selected_account_id = $accountId
     WHERE singleton = 1 AND selected_account_id IS NULL`,
    { $accountId: newAccountId },
  );
  if (updated.changes !== 1) {
    throw new Error("Initial account selection was not persisted");
  }
  return true;
}

/**
 * Moves authority away from accounts that the caller will remove later in the
 * same exclusive transaction. The caller must complete that removal before
 * commit, including when this returns NULL for the final live account.
 */
export async function reselectBeforeRemovalInTransaction(
  database: SQLiteDatabase,
  exclusions: AccountRemovalExclusions,
): Promise<Account | null> {
  const excludedIds = new Set(exclusions.excludeAccountIds ?? []);
  const excludedVaultId = exclusions.excludeVaultId;
  if (
    excludedVaultId !== undefined &&
    !/^[0-9a-f]{32}$/.test(excludedVaultId)
  ) {
    throw new Error("Invalid excluded vault identifier");
  }
  if (excludedIds.size === 0 && excludedVaultId === undefined) {
    throw new Error("Account removal exclusions are empty");
  }

  const registry = await readAccountRegistryInTransaction(database);
  if (registry.selected === null) return null;
  if (!isExcluded(registry.selected, excludedIds, excludedVaultId)) {
    return registry.selected;
  }

  const replacement =
    registry.accounts.find(
      (account) => !isExcluded(account, excludedIds, excludedVaultId),
    ) ?? null;
  const updated = await database.runAsync(
    `UPDATE account_settings
     SET selected_account_id = $replacementId
     WHERE singleton = 1 AND selected_account_id = $selectedId`,
    {
      $replacementId: replacement?.id ?? null,
      $selectedId: registry.selected.id,
    },
  );
  if (updated.changes !== 1) {
    throw new Error("Account reselection was not persisted");
  }
  return replacement;
}

async function readLiveAccountsInTransaction(
  database: SQLiteDatabase,
): Promise<readonly Account[]> {
  const rows = await database.getAllAsync<AccountRegistryRow>(
    `SELECT accounts.id, accounts.type, accounts.address,
            accounts.vault_id, accounts.derivation_path,
            vaults.id AS registry_vault_id, vaults.kind AS registry_kind
     FROM accounts
     LEFT JOIN vaults
       ON vaults.id = accounts.vault_id AND vaults.kind = accounts.type
     WHERE accounts.type = 'watch'
        OR (
          accounts.type IN ('seed', 'private-key')
          AND vaults.id IS NOT NULL
          AND vaults.deletion_requested_at IS NULL
        )
     ORDER BY
       CASE WHEN accounts.type = 'watch' THEN 0 ELSE 1 END ASC,
       accounts.created_at ASC,
       accounts.id ASC`,
  );
  return Object.freeze(
    rows.map((row) =>
      row.type === "watch"
        ? decodeRegistryWatchAccount(row)
        : decodeRegistrySecretAccount(row),
    ),
  );
}

function decodeRegistryWatchAccount(row: AccountRegistryRow): Account {
  const account = createWatchOnlyAccount(row.address);
  if (
    row.type !== "watch" ||
    row.id !== account.id ||
    row.vault_id !== null ||
    row.derivation_path !== null ||
    row.registry_vault_id !== null ||
    row.registry_kind !== null
  ) {
    throw new Error("Persisted watch account registry mismatch");
  }
  return account;
}

function decodeRegistrySecretAccount(row: AccountRegistryRow): Account {
  if (
    (row.type !== "seed" && row.type !== "private-key") ||
    row.vault_id === null ||
    row.registry_vault_id !== row.vault_id ||
    row.registry_kind !== row.type
  ) {
    throw new Error("Persisted secret account registry mismatch");
  }
  const account = createSecretAccount({
    type: row.type,
    address: row.address,
    vaultId: row.vault_id,
    derivationPath: row.derivation_path,
  });
  if (row.id !== account.id) {
    throw new Error("Persisted secret account identity mismatch");
  }
  return account;
}

async function readSettingsInTransaction(
  database: SQLiteDatabase,
): Promise<AccountSettingsRow> {
  const settings = await database.getAllAsync<AccountSettingsRow>(
    "SELECT singleton, selected_account_id FROM account_settings",
  );
  if (settings.length !== 1 || settings[0]?.singleton !== 1) {
    throw new Error("Selected account setting is missing or corrupt");
  }
  return settings[0];
}

function isExcluded(
  account: Account,
  excludedIds: ReadonlySet<Account["id"]>,
  excludedVaultId: string | undefined,
): boolean {
  return (
    excludedIds.has(account.id) ||
    (excludedVaultId !== undefined &&
      account.type !== "watch" &&
      account.vaultId === excludedVaultId)
  );
}
