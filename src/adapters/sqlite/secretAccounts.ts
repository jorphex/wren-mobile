import type { SQLiteDatabase } from "expo-sqlite";
import { getAddress } from "ethers";

import {
  createSecretAccount,
  type Account,
  type SecretAccount,
  type SecretAccountType,
} from "../../domain/account";
import { seedAccountDerivationFromPath } from "../../domain/seedAccountDerivation";
import {
  reselectBeforeRemovalInTransaction,
  selectFirstAccountIfUnsetInTransaction,
} from "./accountRegistry";
import {
  cancelPendingAccountActivationInTransaction,
  persistPendingAccountActivationInTransaction,
} from "./pendingAccountActivation";

interface SecretAccountRow {
  readonly id: string;
  readonly type: string;
  readonly address: string;
  readonly vault_id: string | null;
  readonly derivation_path: string | null;
  readonly registry_vault_id: string | null;
  readonly registry_kind: string | null;
}

interface SecretAccountRegistryRow extends SecretAccountRow {
  readonly registry_deletion_requested_at: number | null;
}

interface ManagedVaultRow {
  readonly id: string;
  readonly kind: string;
  readonly deletion_requested_at: number | null;
}

export interface ManagedVault {
  readonly vaultId: string;
  readonly type: SecretAccountType;
  readonly deletionRequestedAt: number | null;
}

export interface ManagedVaultAccountSnapshot {
  readonly vault: ManagedVault;
  readonly accounts: readonly SecretAccount[];
}

export type RequestVaultDeletionResult =
  | {
      readonly outcome: "requested";
      readonly vault: ManagedVault;
    }
  | {
      readonly outcome: "already-requested";
      readonly vault: ManagedVault;
    };

export type FinalizeVaultDeletionResult =
  { readonly outcome: "deleted" } | { readonly outcome: "already-deleted" };

export type RemoveSeedDerivedSignerResult =
  { readonly outcome: "removed" } | { readonly outcome: "already-removed" };

export function decodeSecretAccountRow(row: SecretAccountRow): SecretAccount {
  if (row.type !== "seed" && row.type !== "private-key") {
    throw new Error("Unsupported persisted secret account type");
  }
  if (row.vault_id === null) {
    throw new Error("Persisted secret account has no vault");
  }
  if (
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

/** Atomically admits public metadata only after the native vault commit succeeds. */
export async function admitSecretAccount(
  database: SQLiteDatabase,
  account: SecretAccount,
) {
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const createdAt = Date.now();
    await transaction.runAsync(
      `INSERT INTO vaults (id, kind, created_at)
       VALUES ($vaultId, $kind, $createdAt)
       ON CONFLICT(id, kind) DO NOTHING`,
      {
        $vaultId: account.vaultId,
        $kind: account.type,
        $createdAt: createdAt,
      },
    );
    await transaction.runAsync(
      `INSERT INTO accounts
         (id, type, address, vault_id, derivation_path, created_at)
       VALUES
         ($id, $type, $address, $vaultId, $derivationPath, $createdAt)
       ON CONFLICT(id) DO NOTHING`,
      {
        $id: account.id,
        $type: account.type,
        $address: account.address,
        $vaultId: account.vaultId,
        $derivationPath: account.derivationPath,
        $createdAt: createdAt,
      },
    );
    const persisted = await transaction.getFirstAsync<SecretAccountRegistryRow>(
      `SELECT accounts.id, accounts.type, accounts.address,
              accounts.vault_id, accounts.derivation_path,
              vaults.id AS registry_vault_id, vaults.kind AS registry_kind,
              vaults.deletion_requested_at AS registry_deletion_requested_at
       FROM accounts
       LEFT JOIN vaults ON vaults.id = accounts.vault_id
       WHERE accounts.id = $id`,
      { $id: account.id },
    );
    if (
      !persisted ||
      persisted.registry_deletion_requested_at !== null ||
      !sameSecretAccount(decodeSecretAccountRow(persisted), account)
    ) {
      throw new Error("Secret account admission conflict");
    }
    await selectFirstAccountIfUnsetInTransaction(transaction, account.id);
    await persistPendingAccountActivationInTransaction(transaction, account.id);
  });
}

export async function listSecretAccounts(
  database: SQLiteDatabase,
): Promise<readonly SecretAccount[]> {
  const rows = await database.getAllAsync<SecretAccountRow>(
    `SELECT accounts.id, accounts.type, accounts.address,
            accounts.vault_id, accounts.derivation_path,
            vaults.id AS registry_vault_id, vaults.kind AS registry_kind
     FROM accounts
     JOIN vaults ON vaults.id = accounts.vault_id
     WHERE accounts.type IN ('seed', 'private-key')
       AND vaults.deletion_requested_at IS NULL
     ORDER BY accounts.created_at ASC, accounts.id ASC`,
  );
  return Object.freeze(rows.map((row) => decodeSecretAccountRow(row)));
}

export async function listAdmittedSigners(
  database: SQLiteDatabase,
): Promise<readonly SecretAccount[]> {
  const rows = await database.getAllAsync<SecretAccountRow>(
    `SELECT accounts.id, accounts.type, accounts.address,
            accounts.vault_id, accounts.derivation_path,
            vaults.id AS registry_vault_id, vaults.kind AS registry_kind
     FROM accounts
     JOIN vaults
       ON vaults.id = accounts.vault_id AND vaults.kind = accounts.type
     WHERE vaults.deletion_requested_at IS NULL
     ORDER BY vaults.id ASC, accounts.derivation_path ASC,
              lower(accounts.address) ASC`,
  );
  return Object.freeze(rows.map(decodeSecretAccountRow));
}

/** Reads at most one live secret signer through a caller-owned transaction. */
export async function readAdmittedSignerByAddressInTransaction(
  database: SQLiteDatabase,
  candidateAddress: string,
): Promise<SecretAccount | null> {
  let address: string;
  try {
    if (
      typeof candidateAddress !== "string" ||
      candidateAddress.length !== 42 ||
      !/^0x[0-9a-fA-F]{40}$/.test(candidateAddress)
    ) {
      throw new Error("address");
    }
    address = getAddress(candidateAddress);
  } catch {
    throw new Error("Invalid admitted signer address");
  }
  if (address !== candidateAddress) {
    throw new Error("Invalid admitted signer address");
  }
  const rows = await database.getAllAsync<SecretAccountRow>(
    `SELECT accounts.id, accounts.type, accounts.address,
            accounts.vault_id, accounts.derivation_path,
            vaults.id AS registry_vault_id, vaults.kind AS registry_kind
     FROM accounts
     JOIN vaults
       ON vaults.id = accounts.vault_id AND vaults.kind = accounts.type
     WHERE accounts.address = $address COLLATE NOCASE
       AND accounts.type IN ('seed', 'private-key')
       AND vaults.deletion_requested_at IS NULL
     LIMIT 2`,
    { $address: address },
  );
  if (rows.length > 1) {
    throw new Error("Duplicate admitted signer address");
  }
  return rows[0] ? decodeSecretAccountRow(rows[0]) : null;
}

/** Lists every managed vault, including zero-signer and deletion-pending rows. */
export async function listManagedVaults(
  database: SQLiteDatabase,
): Promise<readonly ManagedVault[]> {
  const rows = await database.getAllAsync<ManagedVaultRow>(
    `SELECT id, kind, deletion_requested_at
     FROM vaults
     ORDER BY id ASC`,
  );
  return Object.freeze(rows.map(decodeManagedVaultRow));
}

/** Reads every managed vault with its complete public child set. */
export async function listManagedVaultAccountSnapshots(
  database: SQLiteDatabase,
): Promise<readonly ManagedVaultAccountSnapshot[]> {
  const vaults = await listManagedVaults(database);
  const snapshots: ManagedVaultAccountSnapshot[] = [];
  for (const vault of vaults) {
    const accounts = await database.getAllAsync<SecretAccountRow>(
      `SELECT accounts.id, accounts.type, accounts.address,
              accounts.vault_id, accounts.derivation_path,
              vaults.id AS registry_vault_id, vaults.kind AS registry_kind
       FROM accounts
       JOIN vaults ON vaults.id = accounts.vault_id
       WHERE accounts.vault_id = $vaultId
       ORDER BY accounts.derivation_path ASC, lower(accounts.address) ASC`,
      { $vaultId: vault.vaultId },
    );
    const decoded = accounts.map(decodeSecretAccountRow);
    if (decoded.some((account) => account.vaultId !== vault.vaultId)) {
      throw new Error("Managed vault account identity mismatch");
    }
    snapshots.push(Object.freeze({ vault, accounts: Object.freeze(decoded) }));
  }
  return Object.freeze(snapshots);
}

/**
 * Lists one managed vault's exact public signer records, including a pending
 * deletion. Empty active seed vaults are intentional public state and return
 * an empty account list for a later authenticated derivation flow.
 */
export async function listManagedVaultAccounts(
  database: SQLiteDatabase,
  candidateVaultId: string,
): Promise<readonly SecretAccount[]> {
  const snapshot = await readManagedVaultAccountSnapshot(
    database,
    candidateVaultId,
  );
  if (!snapshot) throw new Error("Managed vault does not exist");
  return snapshot.accounts;
}

/**
 * Reads one vault and its public accounts in a single exclusive SQLite
 * snapshot. `undefined` is reserved for idempotent deletion recovery; callers
 * that require an actionable vault should use `listManagedVaultAccounts`.
 */
export async function readManagedVaultAccountSnapshot(
  database: SQLiteDatabase,
  candidateVaultId: string,
): Promise<ManagedVaultAccountSnapshot | undefined> {
  const vaultId = canonicalizeVaultId(candidateVaultId);
  let snapshot: ManagedVaultAccountSnapshot | undefined;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const vault = await transaction.getFirstAsync<ManagedVaultRow>(
      `SELECT id, kind, deletion_requested_at
       FROM vaults WHERE id = $vaultId`,
      { $vaultId: vaultId },
    );
    if (!vault) return;
    const managedVault = decodeManagedVaultRow(vault);
    const rows = await transaction.getAllAsync<SecretAccountRow>(
      `SELECT accounts.id, accounts.type, accounts.address,
              accounts.vault_id, accounts.derivation_path,
              vaults.id AS registry_vault_id, vaults.kind AS registry_kind
       FROM accounts
       JOIN vaults ON vaults.id = accounts.vault_id
       WHERE accounts.vault_id = $vaultId
       ORDER BY accounts.derivation_path ASC, lower(accounts.address) ASC`,
      { $vaultId: vaultId },
    );
    const accounts = rows.map(decodeSecretAccountRow);
    if (accounts.some((account) => account.vaultId !== vaultId)) {
      throw new Error("Managed vault account identity mismatch");
    }
    snapshot = Object.freeze({
      vault: managedVault,
      accounts: Object.freeze(accounts),
    });
  });
  return snapshot;
}

/** Reads an active seed vault's exact public child set, including an empty set. */
export async function readActiveSeedVaultDerivationSnapshot(
  database: SQLiteDatabase,
  candidateVaultId: string,
): Promise<ManagedVaultAccountSnapshot> {
  const snapshot = await readManagedVaultAccountSnapshot(
    database,
    candidateVaultId,
  );
  if (!snapshot || snapshot.vault.type !== "seed") {
    throw new Error("Active seed vault does not exist");
  }
  if (snapshot.vault.deletionRequestedAt !== null) {
    throw new Error("Seed vault is pending deletion");
  }
  if (snapshot.accounts.some((account) => account.type !== "seed")) {
    throw new Error("Seed vault account type mismatch");
  }
  for (const account of snapshot.accounts) {
    seedAccountDerivationFromPath(account.derivationPath ?? "");
  }
  return snapshot;
}

/**
 * Atomically admits one derived seed child into an already-managed active seed
 * vault. It deliberately never creates a vault, so an unadmitted native
 * artifact cannot become a managed empty vault.
 */
export async function admitDerivedSeedAccount(
  database: SQLiteDatabase,
  account: SecretAccount,
): Promise<void> {
  if (account.type !== "seed") {
    throw new Error("Only seed-derived accounts can be admitted here");
  }
  const derivation = seedAccountDerivationFromPath(
    account.derivationPath ?? "",
  );
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const vault = await getManagedVaultInTransaction(
      transaction,
      account.vaultId,
    );
    if (!vault || vault.type !== "seed") {
      throw new Error("Active seed vault does not exist");
    }
    if (vault.deletionRequestedAt !== null) {
      throw new Error("Seed vault is pending deletion");
    }
    const existingRows = await transaction.getAllAsync<SecretAccountRow>(
      `SELECT accounts.id, accounts.type, accounts.address,
              accounts.vault_id, accounts.derivation_path,
              vaults.id AS registry_vault_id, vaults.kind AS registry_kind
       FROM accounts
       JOIN vaults ON vaults.id = accounts.vault_id AND vaults.kind = accounts.type
       WHERE accounts.vault_id = $vaultId
       ORDER BY accounts.derivation_path ASC, lower(accounts.address) ASC`,
      { $vaultId: account.vaultId },
    );
    const existing = existingRows.map(decodeSecretAccountRow);
    if (existing.some((entry) => entry.type !== "seed")) {
      throw new Error("Seed vault account type mismatch");
    }
    if (
      existing.some(
        (entry) =>
          seedAccountDerivationFromPath(entry.derivationPath ?? "").index ===
          derivation.index,
      )
    ) {
      throw new Error("Seed account index is already admitted");
    }
    const inserted = await transaction.runAsync(
      `INSERT INTO accounts
         (id, type, address, vault_id, derivation_path, created_at)
       VALUES
         ($id, $type, $address, $vaultId, $derivationPath, $createdAt)`,
      { ...secretAccountParameters(account), $createdAt: Date.now() },
    );
    if (inserted.changes !== 1) {
      throw new Error("Derived seed account admission conflict");
    }
    const persisted = await transaction.getFirstAsync<SecretAccountRegistryRow>(
      `SELECT accounts.id, accounts.type, accounts.address,
              accounts.vault_id, accounts.derivation_path,
              vaults.id AS registry_vault_id, vaults.kind AS registry_kind,
              vaults.deletion_requested_at AS registry_deletion_requested_at
       FROM accounts
       JOIN vaults ON vaults.id = accounts.vault_id
       WHERE accounts.id = $id`,
      { $id: account.id },
    );
    if (
      !persisted ||
      persisted.registry_deletion_requested_at !== null ||
      !sameSecretAccount(decodeSecretAccountRow(persisted), account)
    ) {
      throw new Error("Derived seed account admission conflict");
    }
    await selectFirstAccountIfUnsetInTransaction(transaction, account.id);
    await persistPendingAccountActivationInTransaction(transaction, account.id);
  });
}

/** Lists the durable deletion queue; no native deletion is performed here. */
export async function listPendingVaultDeletions(
  database: SQLiteDatabase,
): Promise<readonly ManagedVault[]> {
  const rows = await database.getAllAsync<ManagedVaultRow>(
    `SELECT id, kind, deletion_requested_at
     FROM vaults
     WHERE deletion_requested_at IS NOT NULL
     ORDER BY deletion_requested_at ASC, id ASC`,
  );
  return Object.freeze(rows.map(decodePendingVaultDeletionRow));
}

/**
 * Removes one exact seed-derived signer while retaining its vault. The final
 * active seed signer is preserved; deleting its vault requires a separate,
 * explicit deletion request.
 */
export async function removeSeedDerivedSigner(
  database: SQLiteDatabase,
  account: SecretAccount,
): Promise<RemoveSeedDerivedSignerResult> {
  if (account.type !== "seed") {
    throw new Error("Only seed-derived signers can be removed independently");
  }

  let result: RemoveSeedDerivedSignerResult | undefined;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const persisted = await transaction.getFirstAsync<SecretAccountRegistryRow>(
      `SELECT accounts.id, accounts.type, accounts.address,
              accounts.vault_id, accounts.derivation_path,
              vaults.id AS registry_vault_id, vaults.kind AS registry_kind,
              vaults.deletion_requested_at AS registry_deletion_requested_at
       FROM accounts
       JOIN vaults ON vaults.id = accounts.vault_id
       WHERE accounts.id = $id`,
      { $id: account.id },
    );
    if (!persisted) {
      result = Object.freeze({ outcome: "already-removed" });
      return;
    }
    if (persisted.registry_deletion_requested_at !== null) {
      throw new Error("Signer is pending vault deletion");
    }
    if (!sameSecretAccount(decodeSecretAccountRow(persisted), account)) {
      throw new Error("Seed-derived signer removal conflict");
    }

    const signerCount = await transaction.getFirstAsync<{
      readonly count: number;
    }>(
      `SELECT count(*) AS count
       FROM accounts
       WHERE vault_id = $vaultId AND type = 'seed'`,
      { $vaultId: account.vaultId },
    );
    const activeSignerCount = signerCount?.count;
    if (
      typeof activeSignerCount !== "number" ||
      !Number.isSafeInteger(activeSignerCount) ||
      activeSignerCount <= 1
    ) {
      throw new Error(
        "Cannot remove the final seed-derived signer; request vault deletion instead",
      );
    }

    await cancelPendingAccountActivationInTransaction(transaction, [
      account.id,
    ]);
    await reselectBeforeRemovalInTransaction(transaction, {
      excludeAccountIds: [account.id],
    });

    const removed = await transaction.runAsync(
      `DELETE FROM accounts
       WHERE id = $id AND type = $type AND address = $address
         AND vault_id = $vaultId AND derivation_path = $derivationPath`,
      secretAccountParameters(account),
    );
    if (removed.changes !== 1) {
      throw new Error("Seed-derived signer was not removed");
    }
    const after = await transaction.getFirstAsync<{ readonly id: string }>(
      "SELECT id FROM accounts WHERE id = $id",
      { $id: account.id },
    );
    if (after)
      throw new Error("Seed-derived signer deletion verification failed");
    result = Object.freeze({ outcome: "removed" });
  });
  if (!result) throw new Error("Seed-derived signer removal did not complete");
  return result;
}

/**
 * Durably withdraws every signer in one vault before any native erasure work.
 * Repeating the request preserves the original timestamp and is a no-op.
 */
export async function requestVaultDeletion(
  database: SQLiteDatabase,
  candidateVaultId: string,
): Promise<RequestVaultDeletionResult> {
  const vaultId = canonicalizeVaultId(candidateVaultId);
  let result: RequestVaultDeletionResult | undefined;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const existing = await getManagedVaultInTransaction(transaction, vaultId);
    if (!existing) throw new Error("Vault does not exist");
    if (existing.deletionRequestedAt !== null) {
      result = Object.freeze({ outcome: "already-requested", vault: existing });
      return;
    }

    const accountIds = await transaction.getAllAsync<{
      readonly id: Account["id"];
    }>("SELECT id FROM accounts WHERE vault_id = $vaultId", {
      $vaultId: vaultId,
    });
    await cancelPendingAccountActivationInTransaction(
      transaction,
      accountIds.map(({ id }) => id),
    );

    await reselectBeforeRemovalInTransaction(transaction, {
      excludeVaultId: vaultId,
    });

    const requestedAt = Date.now();
    const updated = await transaction.runAsync(
      `UPDATE vaults
       SET deletion_requested_at = $requestedAt
       WHERE id = $vaultId AND deletion_requested_at IS NULL`,
      { $vaultId: vaultId, $requestedAt: requestedAt },
    );
    if (updated.changes !== 1) {
      throw new Error("Vault deletion intent was not persisted");
    }
    const after = await getManagedVaultInTransaction(transaction, vaultId);
    if (!after || after.deletionRequestedAt !== requestedAt) {
      throw new Error("Vault deletion intent verification failed");
    }
    result = Object.freeze({ outcome: "requested", vault: after });
  });
  if (!result) throw new Error("Vault deletion intent did not complete");
  return result;
}

/**
 * Removes public metadata only after a future native worker reports deletion.
 * It never calls native code and cannot finalize an active vault.
 */
export async function finalizeVaultDeletion(
  database: SQLiteDatabase,
  candidateVaultId: string,
): Promise<FinalizeVaultDeletionResult> {
  const vaultId = canonicalizeVaultId(candidateVaultId);
  let result: FinalizeVaultDeletionResult | undefined;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const existing = await getManagedVaultInTransaction(transaction, vaultId);
    if (!existing) {
      result = Object.freeze({ outcome: "already-deleted" });
      return;
    }
    if (existing.deletionRequestedAt === null) {
      throw new Error("Vault deletion was not requested");
    }

    const removed = await transaction.runAsync(
      `DELETE FROM vaults
       WHERE id = $vaultId AND deletion_requested_at = $deletionRequestedAt`,
      {
        $vaultId: vaultId,
        $deletionRequestedAt: existing.deletionRequestedAt,
      },
    );
    if (removed.changes !== 1)
      throw new Error("Vault metadata was not deleted");
    const after = await getManagedVaultInTransaction(transaction, vaultId);
    if (after) throw new Error("Vault deletion verification failed");
    const remainingAccounts = await transaction.getFirstAsync<{
      readonly count: number;
    }>("SELECT count(*) AS count FROM accounts WHERE vault_id = $vaultId", {
      $vaultId: vaultId,
    });
    if ((remainingAccounts?.count ?? -1) !== 0) {
      throw new Error("Vault account cascade verification failed");
    }
    result = Object.freeze({ outcome: "deleted" });
  });
  if (!result) throw new Error("Vault deletion did not complete");
  return result;
}

function decodeManagedVaultRow(row: ManagedVaultRow): ManagedVault {
  const vaultId = canonicalizeVaultId(row.id);
  if (row.kind !== "seed" && row.kind !== "private-key") {
    throw new Error("Unsupported persisted vault type");
  }
  if (
    row.deletion_requested_at !== null &&
    (!Number.isSafeInteger(row.deletion_requested_at) ||
      row.deletion_requested_at <= 0)
  ) {
    throw new Error("Invalid persisted vault deletion time");
  }
  return Object.freeze({
    vaultId,
    type: row.kind,
    deletionRequestedAt: row.deletion_requested_at,
  });
}

function decodePendingVaultDeletionRow(row: ManagedVaultRow): ManagedVault {
  const vault = decodeManagedVaultRow(row);
  if (vault.deletionRequestedAt === null) {
    throw new Error("Persisted vault deletion is not pending");
  }
  return vault;
}

async function getManagedVaultInTransaction(
  database: SQLiteDatabase,
  vaultId: string,
): Promise<ManagedVault | undefined> {
  const row = await database.getFirstAsync<ManagedVaultRow>(
    `SELECT id, kind, deletion_requested_at
     FROM vaults WHERE id = $vaultId`,
    { $vaultId: vaultId },
  );
  return row ? decodeManagedVaultRow(row) : undefined;
}

function canonicalizeVaultId(candidate: string): string {
  if (!/^[0-9a-f]{32}$/.test(candidate)) {
    throw new Error("Invalid vault identifier");
  }
  return candidate;
}

function secretAccountParameters(account: SecretAccount) {
  return {
    $id: account.id,
    $type: account.type,
    $address: account.address,
    $vaultId: account.vaultId,
    $derivationPath: account.derivationPath,
  };
}

function sameSecretAccount(left: SecretAccount, right: SecretAccount): boolean {
  return (
    left.id === right.id &&
    left.type === right.type &&
    left.address === right.address &&
    left.vaultId === right.vaultId &&
    left.derivationPath === right.derivationPath
  );
}
