import type { SQLiteBindParams, SQLiteDatabase } from "expo-sqlite";

import { createWatchOnlyAccount } from "../../domain/account";
import { canonicalizeAccountLabel } from "../../domain/accountProfile";
import {
  createEvmChain,
  DEFAULT_EVM_CHAINS,
  RETIRED_BUILT_IN_CHAIN_IDS,
  type EvmChainConfig,
} from "../../domain/chain";
import {
  revalidateContact,
  revalidateContactBook,
  type Contact,
  type ContactId,
} from "../../domain/contact";
import {
  NATIVE_TRANSFER_TRANSACTION_PROFILE,
  MAX_RAW_TRANSACTION_BYTES,
  MAX_TRANSACTION_OPERATIONS,
  requireOutboxSizeWithinBudget,
  revalidateTransactionOperation,
  type TransactionOperationRow,
} from "./transactionOperations";
import {
  decodeStoredCustomErc20DefinitionRow,
  MAX_CUSTOM_ERC20_DEFINITIONS,
  type CustomErc20DefinitionRow,
} from "./customErc20Definitions";
import { revalidateProductState } from "../../domain/productState";
import {
  createWalletCallOperationRecord,
  MAX_WALLET_CALL_RECEIPT_LOG_DATA_BYTES,
  MAX_WALLET_CALL_RECEIPT_LOG_TOPICS,
  MAX_WALLET_CALL_RECEIPT_LOGS,
} from "../../domain/walletCallReceipt";
import { MAX_WALLET_CALL_STATUS_ID_BYTES } from "../../domain/walletCallStatus";
import {
  configureForeignKeyExclusiveTransactions,
  runForeignKeyCheckedSchemaRebuild,
} from "./exclusiveTransactions";
import {
  GENERIC_CONTRACT_CALL_PROFILE,
  MAX_CONTRACT_CALL_TRANSACTION_BYTES,
} from "../../domain/contractCallLimits";
import {
  canonicalRecentRecipient,
  MAX_RECENT_RECIPIENTS,
} from "../../domain/recentRecipients";
import { revalidateAppPrivacyCoverPreference } from "../../domain/appPrivacyCover";
import { revalidateVaultBackupOrigin } from "../../domain/vaultBackupOrigin";
import {
  CREATE_SESSION_GUARDRAILS_SCHEMA,
  SESSION_GUARDRAIL_SCHEMA_COLUMNS,
  listSessionGuardrailsInTransaction,
} from "./sessionGuardrails";
import {
  CREATE_WALLETCONNECT_SAFE_PERMISSIONS_EXPIRY_INDEX_SCHEMA,
  CREATE_WALLETCONNECT_SAFE_PERMISSIONS_TABLE_SCHEMA,
  MAX_WALLETCONNECT_SAFE_PERMISSION_GRANTS,
  WALLETCONNECT_SAFE_PERMISSION_SCHEMA_COLUMNS,
  decodeWalletConnectSafePermissionRow,
} from "./walletConnectSafePermissions";
import {
  CREATE_SWEEP_OPERATION_SCHEMA,
  validateSweepOperationsInTransaction,
} from "./sweepOperations";
import {
  MAX_TRANSACTION_REPLACEMENT_ATTEMPTS_PER_LINEAGE,
  MAX_TRANSACTION_REPLACEMENT_LINEAGES,
  TRANSACTION_REPLACEMENT_SCHEMA_SQL,
  validateTransactionReplacementPersistenceInTransaction,
} from "./transactionReplacement";
import { CREATE_ONCHAIN_ACTIVITY_SCHEMA } from "./onchainActivity";

// v24 adds the bounded, receipt-only handoff between the two independently
// quoted legs of a locked yvUSD exit. It contains no quote, amount, calldata,
// or signing authority.
// v25 adds local-only Activity projections. WalletConnect rows deliberately
// retain no topic, request id, peer metadata, request body, signature, or
// response. Incoming rows are bounded configured-RPC ERC-20 observations,
// never a claim of comprehensive account history.
// v26 adds bounded local evidence for scoped dapp guardrails, reviewed
// WalletConnect-safe permissions, sequential Sweep recovery, and separately
// persisted EIP-1559 replacement attempts. None of these tables contains a
// WalletConnect topic, secret, signing authority, or auto-broadcast intent.
// v27 widens only the fixed-policy Earn workflow catalog to Ethereum, Base,
// and Katana. Existing workflow/outbox/receipt relations are rebuilt and
// copied as one transaction; no quote or signing authority is introduced.
// v28 adds one public-only account id which records an admitted account whose
// complete SQLite, native, and WalletConnect activation still needs to settle.
// v29 attempted to replace Wren's unchanged built-in Base RPC endpoint after
// that endpoint stopped serving transaction receipts without a personal
// token. v30 repairs the comparison for the canonical trailing-slash URL that
// is actually persisted, including profiles which already advanced to v29.
// v31 records how each local vault entered the wallet (created vs imported).
// Presentation-only provenance: it lets the pending-backup reminder be keyed
// to origin so imported material, which arrived already backed up, stops
// nagging. No secret, signing authority, or account state is added.
// v32 refreshes the built-in network list while retaining retired chain rows.
// v34 retains the approved RPC reference block alongside exact signed bytes.
// v35 remembers signing compatibility for an exact RPC configuration.
// v37 retains bounded onchain Activity and approval discovery evidence.
export const PUBLIC_DATABASE_SCHEMA_VERSION = 37;
const DATABASE_VERSION = PUBLIC_DATABASE_SCHEMA_VERSION;

interface UserVersionRow {
  readonly user_version: number;
}

interface WalletCallBundleRow {
  readonly id: unknown;
  readonly topic: unknown;
  readonly account: unknown;
  readonly chain_id: unknown;
  readonly authority_expires_at: unknown;
  readonly call_count: unknown;
  readonly status: unknown;
  readonly created_at: unknown;
  readonly updated_at: unknown;
  readonly expires_at: unknown;
}

interface WalletCallReceiptRow {
  readonly receipt_index: unknown;
  readonly status: unknown;
  readonly block_hash: unknown;
  readonly block_number: unknown;
  readonly gas_used: unknown;
  readonly transaction_hash: unknown;
}

interface WalletCallReceiptLogRow {
  readonly log_index: unknown;
  readonly address: unknown;
  readonly data: unknown;
}

interface WalletCallReceiptLogTopicRow {
  readonly topic_index: unknown;
  readonly topic_value: unknown;
}

interface PreferenceRow {
  readonly singleton: unknown;
  readonly preference: unknown;
  readonly enabled_at: unknown;
}

interface LegacyAccountRow {
  readonly id: string;
  readonly type: string;
  readonly address: string;
}

export async function migratePublicDatabase(database: SQLiteDatabase) {
  if (await migratePublicDatabaseThroughV35(database)) {
    await runForeignKeyCheckedSchemaRebuild(
      database,
      migrateTransactionOperationsToV36,
    );
  }
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const version = await transaction.getFirstAsync<UserVersionRow>(
      "PRAGMA user_version",
    );
    if (version?.user_version === 36) {
      await transaction.execAsync(CREATE_ONCHAIN_ACTIVITY_SCHEMA);
      await transaction.execAsync(`PRAGMA user_version = ${DATABASE_VERSION}`);
    }
    if (
      (await tableSql(transaction, "onchain_activity")) !==
        normalizeOwnedTableSql(CREATE_ONCHAIN_ACTIVITY_SCHEMA) ||
      (await transaction.getFirstAsync(
        "SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'onchain_activity' COLLATE NOCASE LIMIT 1",
      ))
    )
      throw new Error("Public onchain Activity schema is missing or corrupt");
  });
}

/** Validate current storage, or advance older schemas to the outbox rebuild boundary. */
export async function migratePublicDatabaseThroughV35(
  database: SQLiteDatabase,
): Promise<boolean> {
  await database.execAsync(
    "PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;",
  );
  configureForeignKeyExclusiveTransactions(database);

  let rebuildOutbox = false;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const versionRow = await transaction.getFirstAsync<UserVersionRow>(
      "PRAGMA user_version",
    );
    const currentVersion = versionRow?.user_version ?? 0;
    if (!Number.isSafeInteger(currentVersion) || currentVersion < 0) {
      throw new Error("Invalid public database version");
    }
    if (currentVersion > DATABASE_VERSION) {
      throw new Error("Public database is newer than this Wren build");
    }
    if (currentVersion < 24) {
      await removeEmptyFutureEarnLockedExitHandoffArtifacts(transaction);
    }
    if (currentVersion < 25) {
      await removeEmptyFutureActivityDiscoveryArtifacts(transaction);
    }
    if (currentVersion < 26) {
      await rejectPreexistingPhaseOnePersistence(transaction);
    }
    if (currentVersion < 20) {
      await removeEmptyFutureWalletCallArtifacts(transaction);
    }
    if (currentVersion < 22) {
      await removeEmptyFutureEarnWorkflowArtifacts(transaction);
    }
    if (currentVersion < 23) {
      await rejectPreexistingLocalQolPersistence(transaction);
    }
    if (currentVersion === 0) {
      await transaction.execAsync(CREATE_PUBLIC_WALLET_SCHEMA);
    }

    if (currentVersion === 1) {
      await transaction.execAsync(`
        CREATE TABLE vaults (
          id TEXT PRIMARY KEY NOT NULL
            CHECK (length(id) = 32 AND id NOT GLOB '*[^0-9a-f]*'),
          kind TEXT NOT NULL CHECK (kind IN ('seed', 'private-key')),
          created_at INTEGER NOT NULL CHECK (created_at > 0),
          UNIQUE (id, kind)
        );

        ALTER TABLE accounts RENAME TO accounts_v1;
        ${CREATE_ACCOUNTS_TABLE}
      `);
      const legacyRows = await transaction.getAllAsync<LegacyAccountRow>(
        "SELECT id, type, address FROM accounts_v1",
      );
      for (const row of legacyRows) validateLegacyWatchAccount(row);
      await transaction.execAsync(`
        INSERT INTO accounts (id, type, address, vault_id, derivation_path, created_at)
          SELECT id, type, address, NULL, NULL, created_at FROM accounts_v1;
        DROP TABLE accounts_v1;
      `);
    }

    await transaction.execAsync(REBUILD_SIGNER_UNIQUENESS_INDEXES);

    if (currentVersion <= 3) {
      await rejectPreexistingChainTables(transaction);
      await transaction.execAsync(CREATE_CHAIN_SCHEMA);
      await seedDefaultChains(transaction);
    }

    await validateChainPersistence(transaction);

    if (currentVersion > 3 && currentVersion < 32) {
      await seedDefaultChains(transaction);
      await retireLegacyBuiltInChains(transaction);
      await validateChainPersistence(transaction);
    }

    if (currentVersion < 33) {
      await transaction.execAsync(`
        UPDATE chains SET native_currency_name = 'POL', native_currency_symbol = 'POL'
        WHERE id = 'eip155:137' AND source = 'builtin'
          AND native_currency_name = 'Matic' AND native_currency_symbol = 'MATIC'
          AND native_currency_decimals = 18;
      `);
    }

    if (currentVersion < 30) {
      await migrateDefaultBaseRpcEndpoint(transaction);
    }

    const creatingContactSchema = currentVersion <= 4;
    if (creatingContactSchema) {
      await rejectPreexistingContactTable(transaction);
      await transaction.execAsync(CREATE_CONTACT_SCHEMA);
    }

    // Contacts created before v18 have no user attestation. Migration leaves
    // every legacy record unchecked rather than inferring a safety claim.
    if (currentVersion > 0 && currentVersion < 18 && !creatingContactSchema) {
      await migrateLegacyContactOutsideWrenCheck(transaction);
    }

    await validateContactPersistence(transaction);

    if (currentVersion > 0 && currentVersion < 6) {
      await rejectPreexistingVaultDeletionIntent(transaction);
      await transaction.execAsync(ADD_VAULT_DELETION_INTENT);
    }

    await validateVaultDeletionPersistence(transaction);
    await validateAccountPersistence(transaction);

    if (currentVersion < 7) {
      await rejectPreexistingTransactionOperations(transaction);
      await transaction.execAsync(CREATE_TRANSACTION_OPERATION_SCHEMA);
    } else if (currentVersion < 9) {
      await validateLegacyTransactionOperationPersistence(transaction);
      await rejectTransactionOperationMigrationArtifact(transaction);
      await transaction.execAsync(MIGRATE_TRANSACTION_OPERATIONS_TO_V9);
    }

    // Every persisted profile-aware outbox predates the ERC-20-only profile.
    // Upgrade it once before the current-schema validator observes the wider
    // CHECK constraint; v9-v12 must not be mistaken for corrupt v14 state.
    if (currentVersion >= 9 && currentVersion < 14) {
      await validatePreErc20TransactionOperationPersistence(transaction);
      await rejectTransactionOperationMigrationArtifact(transaction);
      await transaction.execAsync(MIGRATE_TRANSACTION_OPERATIONS_TO_V14);
    }

    if (currentVersion >= 14 && currentVersion < 19) {
      await validatePreEip7702TransactionOperationPersistence(transaction);
      await rejectTransactionOperationMigrationArtifact(transaction);
      await transaction.execAsync(MIGRATE_TRANSACTION_OPERATIONS_TO_V19);
    }

    // v21 has wallet-call child tables. SQLite permits this owned-table
    // rebuild only after empty future Earn artifacts were removed above; the
    // historical validator rejects any unrecognised parent schema first.
    // Earlier profile upgrades above may have rebuilt the parent to its v19
    // shape in this same transaction; finish the Earn CHECK widening here.
    if (currentVersion >= 9 && currentVersion < 22) {
      await validatePreEarnTransactionOperationPersistence(transaction);
      await migrateTransactionOperationsToV22(transaction, currentVersion);
    }

    if (
      currentVersion < 34 &&
      !isCurrentTransactionOperationSchema(
        await tableSql(transaction, "transaction_operations"),
        CREATE_TRANSACTION_OPERATION_SCHEMA_V34,
      )
    ) {
      await transaction.execAsync(
        `ALTER TABLE transaction_operations ADD COLUMN ${TRANSACTION_RPC_REFERENCE_COLUMN}`,
      );
    }
    await rejectTransactionOperationMigrationArtifact(transaction);
    await validateTransactionOperationPersistence(
      transaction,
      currentVersion >= 36
        ? CREATE_TRANSACTION_OPERATION_SCHEMA_V36
        : CREATE_TRANSACTION_OPERATION_SCHEMA_V34,
    );

    if (currentVersion < 20) {
      await transaction.execAsync(CREATE_WALLET_CALL_OPERATION_SCHEMA);
    } else if (currentVersion < 21) {
      const legacyReceipts = await transaction.getFirstAsync<{
        readonly count: number;
      }>("SELECT count(*) AS count FROM wallet_call_receipts");
      if (
        !Number.isSafeInteger(legacyReceipts?.count) ||
        (legacyReceipts?.count ?? 0) !== 0
      ) {
        throw new Error(
          "Legacy wallet-call receipts cannot be upgraded without required logs",
        );
      }
      await transaction.execAsync(CREATE_WALLET_CALL_RECEIPT_LOG_SCHEMA);
    }
    await validateWalletCallOperationPersistence(transaction);

    if (currentVersion < 22) {
      await transaction.execAsync(CREATE_EARN_WORKFLOW_OPERATION_SCHEMA);
    } else if (currentVersion < 27) {
      await migrateEarnWorkflowOperationsToV27(transaction);
    }
    await validateEarnWorkflowOperationPersistence(transaction);

    if (currentVersion < 24) {
      await transaction.execAsync(CREATE_EARN_LOCKED_EXIT_HANDOFF_SCHEMA);
    }
    await validateEarnLockedExitHandoffPersistence(transaction);

    if (currentVersion < 25) {
      await transaction.execAsync(CREATE_ACTIVITY_DISCOVERY_SCHEMA);
    }
    await validateActivityDiscoveryPersistence(transaction);

    if (currentVersion < 26) {
      await transaction.execAsync(CREATE_PHASE_ONE_PERSISTENCE_SCHEMA);
    }
    await validatePhaseOnePersistence(transaction);

    if (currentVersion < 8) {
      await rejectPreexistingCustomErc20Definitions(transaction);
      await transaction.execAsync(CREATE_CUSTOM_ERC20_DEFINITION_SCHEMA);
    }

    await validateCustomErc20DefinitionPersistence(transaction);

    if (currentVersion < 10) {
      await rejectPreexistingAccountSettings(transaction);
      await transaction.execAsync(CREATE_ACCOUNT_SETTINGS_SCHEMA);
      await backfillSelectedAccount(transaction);
    }

    await validateAccountSettingsPersistence(transaction);

    if (currentVersion < 28) {
      const existingPendingActivation = await transaction.getFirstAsync<{
        readonly name: string;
      }>(
        `SELECT name FROM (
           SELECT name FROM sqlite_master
           UNION ALL
           SELECT name FROM sqlite_temp_master
         )
         WHERE name = 'pending_account_activation' COLLATE NOCASE
         LIMIT 1`,
      );
      if (!existingPendingActivation) {
        await transaction.execAsync(CREATE_PENDING_ACCOUNT_ACTIVATION_SCHEMA);
      }
    }

    await validatePendingAccountActivationPersistence(transaction);

    if (currentVersion < 11) {
      await rejectPreexistingAccountProfiles(transaction);
      await transaction.execAsync(CREATE_ACCOUNT_PROFILE_SCHEMA);
    }

    await validateAccountProfilePersistence(transaction);

    if (currentVersion < 15) {
      const existingTargetMemory = await transaction.getFirstAsync<{
        readonly name: string;
      }>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'outbound_target_memory'",
      );
      if (existingTargetMemory) {
        await validateOutboundTargetMemoryPersistence(transaction);
      } else {
        await transaction.execAsync(CREATE_OUTBOUND_TARGET_MEMORY_SCHEMA);
      }
    }

    await validateOutboundTargetMemoryPersistence(transaction);

    if (currentVersion < 12) {
      await rejectPreexistingAssetBalanceObservations(transaction);
      await rejectPreexistingAssetPriceObservations(transaction);
      await transaction.execAsync(
        `${CREATE_ASSET_BALANCE_OBSERVATION_SCHEMA}\n${CREATE_ASSET_PRICE_OBSERVATION_SCHEMA}`,
      );
    }

    await validateAssetBalanceObservationPersistence(transaction);
    await validateAssetPriceObservationPersistence(transaction);

    if (currentVersion < 13) {
      if (!(await productStateExists(transaction))) {
        await transaction.execAsync(CREATE_PRODUCT_STATE_SCHEMA);
        await transaction.runAsync(
          `INSERT INTO product_state (
             singleton, onboarding_state, onboarding_completed_at
           ) VALUES (1, $onboardingState, $completedAt)`,
          currentVersion === 0
            ? { $onboardingState: "fresh", $completedAt: null }
            : {
                $onboardingState: "complete",
                $completedAt: validatedMigrationTimestamp(),
              },
        );
      }
    }

    await validateProductStatePersistence(transaction);

    if (currentVersion < 16) {
      const existingBalancePrivacyTables = await transaction.getAllAsync<{
        readonly name: string;
      }>(
        `SELECT name FROM sqlite_master
         WHERE type = 'table' AND name COLLATE NOCASE IN (
           'balance_privacy_settings', 'hidden_balance_assets'
         )`,
      );
      if (existingBalancePrivacyTables.length === 0) {
        await transaction.execAsync(CREATE_BALANCE_PRIVACY_SCHEMA);
        await transaction.runAsync(
          `INSERT INTO balance_privacy_settings (singleton, preference)
           VALUES (1, 'visible')`,
        );
      } else if (existingBalancePrivacyTables.length !== 2) {
        throw new Error("Public balance privacy migration state is incomplete");
      }
    }

    await validateBalancePrivacyPersistence(transaction);

    if (currentVersion < 17) {
      const existingNotificationTables = await transaction.getAllAsync<{
        readonly name: string;
      }>(
        `SELECT name FROM sqlite_master
         WHERE type = 'table' AND name COLLATE NOCASE IN (
           'transaction_notification_preferences',
           'transaction_notification_reservations'
         )`,
      );
      if (existingNotificationTables.length === 0) {
        await transaction.execAsync(CREATE_TRANSACTION_NOTIFICATION_SCHEMA);
        await transaction.runAsync(
          `INSERT INTO transaction_notification_preferences (
             singleton, preference, enabled_at
           ) VALUES (1, 'off', NULL)`,
        );
      } else if (existingNotificationTables.length !== 2) {
        throw new Error(
          "Transaction notification migration state is incomplete",
        );
      } else {
        const reservations = await transaction.getFirstAsync<{
          readonly count: number;
        }>(
          "SELECT count(*) AS count FROM transaction_notification_reservations",
        );
        if (reservations?.count !== 0) {
          throw new Error(
            "Transaction notification migration state is corrupt",
          );
        }
        await transaction.execAsync(
          "DROP TABLE transaction_notification_reservations; DROP TABLE transaction_notification_preferences;",
        );
        await transaction.execAsync(CREATE_TRANSACTION_NOTIFICATION_SCHEMA);
        await transaction.runAsync(
          `INSERT INTO transaction_notification_preferences (
             singleton, preference, enabled_at
           ) VALUES (1, 'off', NULL)`,
        );
      }
    }

    if (currentVersion >= 17 && currentVersion < 23) {
      await migrateTransactionNotificationReservationsToV23(transaction);
    }
    await validateTransactionNotificationPersistence(transaction);

    if (currentVersion < 23) {
      await transaction.execAsync(CREATE_LOCAL_QOL_SCHEMA);
      await transaction.runAsync(
        "INSERT INTO recent_recipient_settings (singleton, enabled, enabled_at) VALUES (1, 0, NULL)",
      );
      await transaction.runAsync(
        "INSERT INTO app_privacy_cover_settings (singleton, preference) VALUES (1, 'off')",
      );
    }
    await validateLocalQolPersistence(transaction);

    if (currentVersion < 31) {
      const existingOriginTables = await transaction.getAllAsync<{
        readonly name: string;
      }>(
        `SELECT name FROM sqlite_master
         WHERE type = 'table'
           AND name COLLATE NOCASE = 'vault_backup_origin'`,
      );
      if (existingOriginTables.length === 0) {
        await transaction.execAsync(CREATE_VAULT_BACKUP_ORIGIN_SCHEMA);
      } else if (existingOriginTables.length !== 1) {
        throw new Error("Vault backup origin migration state is incomplete");
      }
    }
    await validateVaultBackupOriginPersistence(transaction);

    if (currentVersion < 35) {
      await transaction.execAsync(
        CREATE_SIGNING_RPC_QUALIFICATIONS.replace(
          "CREATE TABLE",
          "CREATE TABLE IF NOT EXISTS",
        ),
      );
    }
    if (
      (await tableSql(transaction, "signing_rpc_qualifications")) !==
        normalizeOwnedTableSql(CREATE_SIGNING_RPC_QUALIFICATIONS) ||
      (await transaction.getFirstAsync(
        "SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'signing_rpc_qualifications' COLLATE NOCASE LIMIT 1",
      ))
    )
      throw new Error(
        "Public RPC signing qualification schema is missing or corrupt",
      );

    rebuildOutbox = currentVersion < 36;
    if (currentVersion < 35)
      await transaction.execAsync("PRAGMA user_version = 35");
  });
  return rebuildOutbox;
}

const CREATE_SIGNING_RPC_QUALIFICATIONS = `
  CREATE TABLE signing_rpc_qualifications (
    chain_id TEXT PRIMARY KEY NOT NULL REFERENCES chains(id) ON DELETE CASCADE,
    config_fingerprint TEXT NOT NULL CHECK (
      length(config_fingerprint) = 66 AND substr(config_fingerprint, 1, 2) = '0x'
      AND substr(config_fingerprint, 3) NOT GLOB '*[^0-9a-f]*'
    ),
    profile_fingerprint TEXT NOT NULL CHECK (
      length(profile_fingerprint) = 66 AND substr(profile_fingerprint, 1, 2) = '0x'
      AND substr(profile_fingerprint, 3) NOT GLOB '*[^0-9a-f]*'
    )
  ) STRICT;
`;

async function migrateDefaultBaseRpcEndpoint(database: SQLiteDatabase) {
  await database.runAsync(
    `UPDATE rpc_endpoints
     SET url = $replacement
     WHERE chain_id = 'eip155:8453'
       AND endpoint_id = 'rpc-1'
       AND position = 0
       AND url = $retired`,
    {
      $replacement: "https://mainnet.base.org/",
      $retired: "https://base-rpc.publicnode.com/",
    },
  );
}

function validateLegacyWatchAccount(row: LegacyAccountRow) {
  if (row.type !== "watch") throw new Error("Invalid legacy account type");
  const account = createWatchOnlyAccount(row.address);
  if (account.id !== row.id) throw new Error("Invalid legacy account identity");
}

const CREATE_ACCOUNTS_TABLE = `
  CREATE TABLE accounts (
    id TEXT PRIMARY KEY NOT NULL,
    type TEXT NOT NULL CHECK (type IN ('watch', 'seed', 'private-key')),
    address TEXT NOT NULL COLLATE NOCASE UNIQUE,
    vault_id TEXT,
    derivation_path TEXT,
    created_at INTEGER NOT NULL CHECK (created_at > 0),
    FOREIGN KEY (vault_id, type) REFERENCES vaults(id, kind) ON DELETE CASCADE,
    CHECK (
      (type = 'watch' AND vault_id IS NULL AND derivation_path IS NULL) OR
      (type = 'seed' AND vault_id IS NOT NULL AND derivation_path IS NOT NULL) OR
      (type = 'private-key' AND vault_id IS NOT NULL AND derivation_path IS NULL)
    )
  );
`;

const REBUILD_SIGNER_UNIQUENESS_INDEXES = `
  DROP INDEX IF EXISTS accounts_seed_vault_path_unique;
  DROP INDEX IF EXISTS accounts_private_key_vault_unique;
  CREATE UNIQUE INDEX accounts_seed_vault_path_unique
    ON accounts(vault_id, derivation_path)
    WHERE type = 'seed';
  CREATE UNIQUE INDEX accounts_private_key_vault_unique
    ON accounts(vault_id)
    WHERE type = 'private-key';
`;

const CREATE_PUBLIC_WALLET_SCHEMA = `
  CREATE TABLE vaults (
    id TEXT PRIMARY KEY NOT NULL
      CHECK (length(id) = 32 AND id NOT GLOB '*[^0-9a-f]*'),
    kind TEXT NOT NULL CHECK (kind IN ('seed', 'private-key')),
    created_at INTEGER NOT NULL CHECK (created_at > 0),
    deletion_requested_at INTEGER
      CHECK (deletion_requested_at IS NULL OR deletion_requested_at > 0),
    UNIQUE (id, kind)
  );
  ${CREATE_ACCOUNTS_TABLE}
`;

const CREATE_ACCOUNT_SETTINGS_SCHEMA = `
  CREATE TABLE account_settings (
    singleton INTEGER PRIMARY KEY NOT NULL CHECK (singleton = 1),
    selected_account_id TEXT,
    FOREIGN KEY (selected_account_id) REFERENCES accounts(id) ON DELETE RESTRICT
  ) STRICT;
`;

const CREATE_PENDING_ACCOUNT_ACTIVATION_SCHEMA = `
  CREATE TABLE pending_account_activation (
    singleton INTEGER PRIMARY KEY NOT NULL CHECK (singleton = 1),
    account_id TEXT NOT NULL CHECK (
      (length(account_id) = 48 AND substr(account_id, 1, 6) = 'watch:') OR
      (length(account_id) = 81 AND substr(account_id, 1, 6) = 'local:')
    ),
    FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE RESTRICT
  ) STRICT;
`;

const CREATE_ACCOUNT_PROFILE_SCHEMA = `
  CREATE TABLE account_profiles (
    account_id TEXT PRIMARY KEY NOT NULL,
    label TEXT NOT NULL CHECK (length(label) >= 1 AND length(label) <= 80),
    updated_at INTEGER NOT NULL CHECK (updated_at > 0),
    FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE
  ) STRICT;
`;

const CREATE_ASSET_BALANCE_OBSERVATION_SCHEMA = `
  CREATE TABLE asset_balance_observations (
    account_id TEXT NOT NULL,
    account_address TEXT NOT NULL CHECK (length(account_address) = 42),
    chain_id TEXT NOT NULL,
    asset_id TEXT NOT NULL CHECK (length(asset_id) >= 1 AND length(asset_id) <= 160),
    config_fingerprint TEXT NOT NULL CHECK (length(config_fingerprint) = 66),
    kind TEXT NOT NULL CHECK (kind IN ('native', 'erc20')),
    base_units TEXT NOT NULL CHECK (length(base_units) >= 1 AND length(base_units) <= 78),
    decimals INTEGER NOT NULL CHECK (decimals >= 0 AND decimals <= 255),
    block_number TEXT NOT NULL CHECK (length(block_number) >= 1 AND length(block_number) <= 78),
    block_hash TEXT NOT NULL CHECK (length(block_hash) = 66),
    retrieved_at INTEGER NOT NULL CHECK (retrieved_at >= 0),
    updated_at INTEGER NOT NULL CHECK (updated_at > 0),
    PRIMARY KEY (account_id, chain_id, asset_id),
    FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE,
    FOREIGN KEY (chain_id) REFERENCES chains(id) ON DELETE CASCADE
  ) STRICT;
`;

const CREATE_ASSET_PRICE_OBSERVATION_SCHEMA = `
  CREATE TABLE asset_price_observations (
    chain_id TEXT NOT NULL,
    asset_id TEXT NOT NULL CHECK (length(asset_id) >= 1 AND length(asset_id) <= 160),
    kind TEXT NOT NULL CHECK (kind IN ('native', 'erc20')),
    entry_phase TEXT NOT NULL CHECK (entry_phase IN ('priced', 'missing', 'unavailable')),
    current_usd_micros TEXT,
    previous_usd_micros TEXT,
    unavailable_reason TEXT CHECK (unavailable_reason IS NULL OR unavailable_reason IN ('testnet', 'unsupported-chain')),
    retrieved_at INTEGER NOT NULL CHECK (retrieved_at >= 0),
    PRIMARY KEY (chain_id, asset_id),
    FOREIGN KEY (chain_id) REFERENCES chains(id) ON DELETE CASCADE,
    CHECK (
      (entry_phase = 'priced' AND current_usd_micros IS NOT NULL AND unavailable_reason IS NULL) OR
      (entry_phase = 'missing' AND current_usd_micros IS NULL AND previous_usd_micros IS NULL AND unavailable_reason IS NULL) OR
      (entry_phase = 'unavailable' AND current_usd_micros IS NULL AND previous_usd_micros IS NULL AND unavailable_reason IS NOT NULL)
    )
  ) STRICT;
`;

const CREATE_PRODUCT_STATE_SCHEMA = `
  CREATE TABLE product_state (
    singleton INTEGER PRIMARY KEY NOT NULL CHECK (singleton = 1),
    onboarding_state TEXT NOT NULL CHECK (onboarding_state IN ('fresh', 'complete')),
    onboarding_completed_at INTEGER
      CHECK (onboarding_completed_at IS NULL OR onboarding_completed_at > 0),
    CHECK (
      (onboarding_state = 'fresh' AND onboarding_completed_at IS NULL) OR
      (onboarding_state = 'complete' AND onboarding_completed_at IS NOT NULL)
    )
  ) STRICT;
`;

const CREATE_OUTBOUND_TARGET_MEMORY_SCHEMA = `
  CREATE TABLE outbound_target_memory (
    account_id TEXT NOT NULL,
    chain_id TEXT NOT NULL,
    profile TEXT NOT NULL CHECK (profile IN (
      'native-transfer-type2-v1', 'single-contract-call-type2-v1',
      'erc20-transfer-type2-v1'
    )),
    target_hash TEXT NOT NULL CHECK (
      length(target_hash) = 66 AND substr(target_hash, 1, 2) = '0x' AND
      substr(target_hash, 3) NOT GLOB '*[^0-9a-f]*'
    ),
    first_submitted_at INTEGER NOT NULL CHECK (first_submitted_at > 0),
    last_submitted_at INTEGER NOT NULL CHECK (last_submitted_at >= first_submitted_at),
    PRIMARY KEY (account_id, chain_id, profile, target_hash),
    FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE,
    FOREIGN KEY (chain_id) REFERENCES chains(id) ON DELETE CASCADE
  ) STRICT;
`;

const CREATE_BALANCE_PRIVACY_SCHEMA = `
  CREATE TABLE balance_privacy_settings (
    singleton INTEGER PRIMARY KEY NOT NULL CHECK (singleton = 1),
    preference TEXT NOT NULL CHECK (preference IN ('visible', 'hidden'))
  ) STRICT;

  CREATE TABLE hidden_balance_assets (
    account_id TEXT NOT NULL,
    chain_id TEXT NOT NULL,
    asset_id TEXT NOT NULL CHECK (
      length(asset_id) >= 51 AND length(asset_id) <= 160 AND
      instr(asset_id, '/erc20:0x') > 0
    ),
    PRIMARY KEY (account_id, chain_id, asset_id),
    FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE,
    FOREIGN KEY (chain_id) REFERENCES chains(id) ON DELETE CASCADE
  ) STRICT;
`;

const CREATE_VAULT_BACKUP_ORIGIN_SCHEMA = `
  CREATE TABLE vault_backup_origin (
    vault_id TEXT PRIMARY KEY NOT NULL
      CHECK (length(vault_id) = 32 AND vault_id NOT GLOB '*[^0-9a-f]*'),
    origin TEXT NOT NULL CHECK (
      origin IN ('created-seed', 'created-key', 'imported-mnemonic',
                 'imported-key', 'imported-keystore')
    ),
    FOREIGN KEY (vault_id) REFERENCES vaults(id) ON DELETE CASCADE
  ) STRICT;
`;

async function validateVaultBackupOriginPersistence(
  database: SQLiteDatabase,
): Promise<void> {
  const temporary = await database.getFirstAsync<{ readonly name: string }>(
    `SELECT name FROM sqlite_temp_master
     WHERE name = 'vault_backup_origin' COLLATE NOCASE LIMIT 1`,
  );
  if (temporary) {
    throw new Error(
      "Temporary vault backup origin persistence is not permitted",
    );
  }
  const columns = await database.getAllAsync<{
    readonly name: string;
    readonly type: string;
    readonly notnull: number;
    readonly pk: number;
  }>(
    `SELECT name, type, "notnull" AS "notnull", pk
     FROM pragma_table_info('vault_backup_origin') ORDER BY cid ASC`,
  );
  const expectedColumns = [
    ["vault_id", "TEXT", 1, 1],
    ["origin", "TEXT", 1, 0],
  ] as const;
  if (
    columns.length !== expectedColumns.length ||
    expectedColumns.some(([name, type, notnull, pk], index) => {
      const column = columns[index];
      return (
        column?.name !== name ||
        column.type.toUpperCase() !== type ||
        column.notnull !== notnull ||
        column.pk !== pk
      );
    }) ||
    (await tableSql(database, "vault_backup_origin")) !==
      normalizeOwnedTableSql(CREATE_VAULT_BACKUP_ORIGIN_SCHEMA)
  ) {
    throw new Error("Vault backup origin schema is missing or corrupt");
  }
  const foreignKeys = await database.getAllAsync<{
    readonly table: string;
    readonly from: string;
    readonly to: string;
    readonly on_delete: string;
  }>(
    `SELECT "table" AS "table", "from" AS "from", "to" AS "to", on_delete
     FROM pragma_foreign_key_list('vault_backup_origin')`,
  );
  if (
    foreignKeys.length !== 1 ||
    foreignKeys[0]?.table !== "vaults" ||
    foreignKeys[0].from !== "vault_id" ||
    foreignKeys[0].to !== "id" ||
    foreignKeys[0].on_delete !== "CASCADE"
  ) {
    throw new Error("Vault backup origin foreign key is missing or corrupt");
  }
  const trigger = await database.getFirstAsync<{ readonly name: string }>(
    `SELECT name FROM (
       SELECT name, tbl_name FROM sqlite_master WHERE type = 'trigger'
       UNION ALL
       SELECT name, tbl_name FROM sqlite_temp_master WHERE type = 'trigger'
     )
     WHERE tbl_name = 'vault_backup_origin' COLLATE NOCASE LIMIT 1`,
  );
  if (trigger) {
    throw new Error("Vault backup origin triggers are not permitted");
  }
  const rows = await database.getAllAsync<{
    readonly vault_id: string;
    readonly origin: string;
  }>(
    `SELECT vault_id, origin FROM vault_backup_origin
     ORDER BY vault_id ASC LIMIT 51`,
  );
  if (rows.length > 50) {
    throw new Error("Vault backup origin capacity is corrupt");
  }
  for (const row of rows) {
    revalidateVaultBackupOrigin(row.origin);
    if (!/^[0-9a-f]{32}$/.test(row.vault_id)) {
      throw new Error("Vault backup origin row is corrupt");
    }
  }
}

const CREATE_PRE_V23_TRANSACTION_NOTIFICATION_SCHEMA = `
  CREATE TABLE transaction_notification_preferences (
    singleton INTEGER PRIMARY KEY NOT NULL CHECK (singleton = 1),
    preference TEXT NOT NULL CHECK (preference IN ('off', 'on')),
    enabled_at INTEGER CHECK (
      (preference = 'off' AND enabled_at IS NULL) OR
      (preference = 'on' AND enabled_at > 0)
    )
  ) STRICT;

  CREATE TABLE transaction_notification_reservations (
    operation_id TEXT NOT NULL
      CHECK (length(operation_id) = 37 AND substr(operation_id, 1, 5) = 'txop:'),
    hash TEXT NOT NULL CHECK (
      length(hash) = 66 AND substr(hash, 1, 2) = '0x' AND
      substr(hash, 3) NOT GLOB '*[^0-9a-f]*'
    ),
    terminal_status TEXT NOT NULL CHECK (terminal_status IN ('confirmed', 'failed')),
    reserved_at INTEGER NOT NULL CHECK (reserved_at > 0),
    PRIMARY KEY (operation_id, hash, terminal_status),
    FOREIGN KEY (operation_id) REFERENCES transaction_operations(operation_id)
      ON DELETE CASCADE
  ) STRICT;
`;

const CREATE_TRANSACTION_NOTIFICATION_SCHEMA =
  CREATE_PRE_V23_TRANSACTION_NOTIFICATION_SCHEMA.replace(
    "terminal_status IN ('confirmed', 'failed')",
    "terminal_status IN ('confirmed', 'failed', 'reorged', 'long-pending', 'monitoring-stopped')",
  );

const CREATE_LOCAL_QOL_SCHEMA = `
  CREATE TABLE activity_archives (
    operation_id TEXT PRIMARY KEY NOT NULL CHECK (
      length(operation_id) = 37 AND substr(operation_id, 1, 5) = 'txop:' AND
      substr(operation_id, 6) NOT GLOB '*[^0-9a-f]*'
    ),
    archived_at INTEGER NOT NULL CHECK (archived_at > 0),
    FOREIGN KEY (operation_id) REFERENCES transaction_operations(operation_id)
      ON DELETE CASCADE
  ) STRICT;
  CREATE INDEX activity_archives_by_time
    ON activity_archives(archived_at DESC, operation_id ASC);

  CREATE TABLE recent_recipient_settings (
    singleton INTEGER PRIMARY KEY NOT NULL CHECK (singleton = 1),
    enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
    enabled_at INTEGER CHECK (
      (enabled = 0 AND enabled_at IS NULL) OR
      (enabled = 1 AND enabled_at > 0)
    )
  ) STRICT;

  CREATE TABLE recent_recipients (
    account_id TEXT NOT NULL,
    chain_id TEXT NOT NULL,
    address TEXT NOT NULL CHECK (length(address) = 42),
    confirmed_at INTEGER NOT NULL CHECK (confirmed_at > 0),
    PRIMARY KEY (account_id, chain_id, address),
    FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE,
    FOREIGN KEY (chain_id) REFERENCES chains(id) ON DELETE CASCADE
  ) STRICT;
  CREATE INDEX recent_recipients_by_scope
    ON recent_recipients(account_id, chain_id, confirmed_at DESC, address ASC);

  CREATE TABLE app_privacy_cover_settings (
    singleton INTEGER PRIMARY KEY NOT NULL CHECK (singleton = 1),
    preference TEXT NOT NULL CHECK (preference IN ('off', 'on'))
  ) STRICT;
`;

function validatedMigrationTimestamp(): number {
  const timestamp = Date.now();
  if (!Number.isSafeInteger(timestamp) || timestamp <= 0) {
    throw new Error("Invalid product-state migration timestamp");
  }
  return timestamp;
}

const ADD_VAULT_DELETION_INTENT = `
  ALTER TABLE vaults ADD COLUMN deletion_requested_at INTEGER
    CHECK (deletion_requested_at IS NULL OR deletion_requested_at > 0);
`;

const CREATE_CHAIN_SCHEMA = `
  CREATE TABLE chains (
    id TEXT PRIMARY KEY NOT NULL,
    name TEXT NOT NULL,
    native_currency_name TEXT NOT NULL,
    native_currency_symbol TEXT NOT NULL,
    native_currency_decimals INTEGER NOT NULL
      CHECK (native_currency_decimals >= 0 AND native_currency_decimals <= 255),
    explorer_url TEXT,
    source TEXT NOT NULL CHECK (source IN ('builtin', 'custom')),
    enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
    testnet INTEGER NOT NULL CHECK (testnet IN (0, 1))
  );
  CREATE TABLE rpc_endpoints (
    chain_id TEXT NOT NULL,
    endpoint_id TEXT NOT NULL,
    position INTEGER NOT NULL CHECK (position >= 0 AND position <= 4),
    url TEXT NOT NULL,
    enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
    PRIMARY KEY (chain_id, position),
    UNIQUE (chain_id, endpoint_id),
    FOREIGN KEY (chain_id) REFERENCES chains(id) ON DELETE CASCADE
  );
  CREATE TABLE wallet_settings (
    singleton INTEGER PRIMARY KEY NOT NULL CHECK (singleton = 1),
    selected_chain_id TEXT NOT NULL,
    FOREIGN KEY (selected_chain_id) REFERENCES chains(id) ON DELETE RESTRICT
  );
`;

const CREATE_CONTACT_SCHEMA = `
  CREATE TABLE contacts (
    id TEXT PRIMARY KEY NOT NULL
      CHECK (
        length(id) = 40 AND
        substr(id, 1, 8) = 'contact:' AND
        substr(id, 9) NOT GLOB '*[^0-9a-f]*'
      ),
    label TEXT NOT NULL CHECK (length(label) >= 1 AND length(label) <= 80),
    address TEXT NOT NULL CHECK (length(address) = 42),
    note TEXT CHECK (note IS NULL OR (length(note) >= 1 AND length(note) <= 280)),
    created_at INTEGER NOT NULL CHECK (created_at > 0),
    updated_at INTEGER NOT NULL CHECK (updated_at >= created_at),
    checked_outside_wren_at INTEGER CHECK (
      checked_outside_wren_at IS NULL OR (
        checked_outside_wren_at > 0 AND
        checked_outside_wren_at >= created_at AND
        checked_outside_wren_at <= updated_at
      )
    )
  ) STRICT;
  CREATE UNIQUE INDEX contacts_address_unique
    ON contacts(address COLLATE NOCASE);
  CREATE UNIQUE INDEX contacts_label_unique
    ON contacts(label COLLATE NOCASE);
`;

const ADD_CONTACT_OUTSIDE_WREN_CHECK = `
  ALTER TABLE contacts ADD COLUMN checked_outside_wren_at INTEGER CHECK (
    checked_outside_wren_at IS NULL OR (
      checked_outside_wren_at > 0 AND
      checked_outside_wren_at >= created_at AND
      checked_outside_wren_at <= updated_at
    )
  );
`;

const CREATE_LEGACY_TRANSACTION_OPERATION_SCHEMA = `
  CREATE TABLE transaction_operations (
    operation_id TEXT PRIMARY KEY NOT NULL
      CHECK (
        length(operation_id) = 37 AND
        substr(operation_id, 1, 5) = 'txop:' AND
        substr(operation_id, 6) NOT GLOB '*[^0-9a-f]*'
      ),
    chain_id TEXT NOT NULL,
    config_fingerprint TEXT NOT NULL
      CHECK (
        length(config_fingerprint) = 66 AND
        substr(config_fingerprint, 1, 2) = '0x' AND
        substr(config_fingerprint, 3) NOT GLOB '*[^0-9a-f]*'
      ),
    preflight_fingerprint TEXT NOT NULL
      CHECK (
        length(preflight_fingerprint) = 66 AND
        substr(preflight_fingerprint, 1, 2) = '0x' AND
        substr(preflight_fingerprint, 3) NOT GLOB '*[^0-9a-f]*'
      ),
    signer_id TEXT NOT NULL
      CHECK (
        length(signer_id) = 81 AND
        substr(signer_id, 1, 6) = 'local:' AND
        substr(signer_id, 7, 32) NOT GLOB '*[^0-9a-f]*' AND
        substr(signer_id, 39, 3) = ':0x' AND
        substr(signer_id, 42) NOT GLOB '*[^0-9a-f]*'
      ),
    signer_address TEXT NOT NULL CHECK (length(signer_address) = 42),
    unsigned_transaction TEXT NOT NULL CHECK (
      length(unsigned_transaction) >= 6 AND
      length(unsigned_transaction) <= ${MAX_RAW_TRANSACTION_BYTES * 2 + 2} AND
      length(unsigned_transaction) % 2 = 0 AND
      substr(unsigned_transaction, 1, 4) = '0x02' AND
      substr(unsigned_transaction, 5) NOT GLOB '*[^0-9a-f]*'
    ),
    state TEXT NOT NULL CHECK (
      state IN (
        'reviewing', 'interrupted', 'signed', 'submitting',
        'submission-uncertain', 'submitted'
      )
    ),
    raw_transaction TEXT,
    hash TEXT,
    created_at INTEGER NOT NULL CHECK (created_at > 0),
    updated_at INTEGER NOT NULL CHECK (updated_at >= created_at),
    CHECK (
      (
        state IN ('reviewing', 'interrupted') AND
        raw_transaction IS NULL AND hash IS NULL
      ) OR (
        state IN ('signed', 'submitting', 'submission-uncertain', 'submitted') AND
        raw_transaction IS NOT NULL AND
        length(raw_transaction) >= 6 AND
        length(raw_transaction) <= ${MAX_RAW_TRANSACTION_BYTES * 2 + 2} AND
        length(raw_transaction) % 2 = 0 AND
        substr(raw_transaction, 1, 4) = '0x02' AND
        substr(raw_transaction, 5) NOT GLOB '*[^0-9a-f]*' AND
        hash IS NOT NULL AND
        length(hash) = 66 AND
        substr(hash, 1, 2) = '0x' AND
        substr(hash, 3) NOT GLOB '*[^0-9a-f]*'
      )
    )
  ) STRICT;
`;

const CREATE_TRANSACTION_OPERATION_SCHEMA = `
  CREATE TABLE transaction_operations (
    operation_id TEXT PRIMARY KEY NOT NULL
      CHECK (
        length(operation_id) = 37 AND
        substr(operation_id, 1, 5) = 'txop:' AND
        substr(operation_id, 6) NOT GLOB '*[^0-9a-f]*'
      ),
    profile TEXT NOT NULL CHECK (
      profile IN (
        'native-transfer-type2-v1',
        'single-contract-call-type2-v1',
        'earn-workflow-contract-call-type2-v1',
        'erc20-transfer-type2-v1',
        'eip7702-self-revocation-type4-v1'
      )
    ),
    chain_id TEXT NOT NULL,
    config_fingerprint TEXT NOT NULL
      CHECK (
        length(config_fingerprint) = 66 AND
        substr(config_fingerprint, 1, 2) = '0x' AND
        substr(config_fingerprint, 3) NOT GLOB '*[^0-9a-f]*'
      ),
    preflight_fingerprint TEXT NOT NULL
      CHECK (
        length(preflight_fingerprint) = 66 AND
        substr(preflight_fingerprint, 1, 2) = '0x' AND
        substr(preflight_fingerprint, 3) NOT GLOB '*[^0-9a-f]*'
      ),
    signer_id TEXT NOT NULL
      CHECK (
        length(signer_id) = 81 AND
        substr(signer_id, 1, 6) = 'local:' AND
        substr(signer_id, 7, 32) NOT GLOB '*[^0-9a-f]*' AND
        substr(signer_id, 39, 3) = ':0x' AND
        substr(signer_id, 42) NOT GLOB '*[^0-9a-f]*'
      ),
    signer_address TEXT NOT NULL CHECK (length(signer_address) = 42),
    unsigned_transaction TEXT NOT NULL CHECK (
      length(unsigned_transaction) >= 6 AND
      length(unsigned_transaction) <= ${MAX_RAW_TRANSACTION_BYTES * 2 + 2} AND
      length(unsigned_transaction) % 2 = 0 AND
      substr(unsigned_transaction, 1, 4) IN ('0x02', '0x04') AND
      substr(unsigned_transaction, 5) NOT GLOB '*[^0-9a-f]*'
    ),
    state TEXT NOT NULL CHECK (
      state IN (
        'reviewing', 'interrupted', 'signed', 'submitting',
        'submission-uncertain', 'submitted'
      )
    ),
    raw_transaction TEXT,
    hash TEXT,
    created_at INTEGER NOT NULL CHECK (created_at > 0),
    updated_at INTEGER NOT NULL CHECK (updated_at >= created_at),
    CHECK (
      (
        state IN ('reviewing', 'interrupted') AND
        raw_transaction IS NULL AND hash IS NULL
      ) OR (
        state IN ('signed', 'submitting', 'submission-uncertain', 'submitted') AND
        raw_transaction IS NOT NULL AND
        length(raw_transaction) >= 6 AND
        length(raw_transaction) <= ${MAX_RAW_TRANSACTION_BYTES * 2 + 2} AND
        length(raw_transaction) % 2 = 0 AND
        substr(raw_transaction, 1, 4) IN ('0x02', '0x04') AND
        substr(raw_transaction, 5) NOT GLOB '*[^0-9a-f]*' AND
        hash IS NOT NULL AND
        length(hash) = 66 AND
        substr(hash, 1, 2) = '0x' AND
        substr(hash, 3) NOT GLOB '*[^0-9a-f]*'
      )
    )
  ) STRICT;
`;

const TRANSACTION_RPC_REFERENCE_COLUMN = "rpc_reference TEXT";
const CREATE_TRANSACTION_OPERATION_SCHEMA_V34 =
  CREATE_TRANSACTION_OPERATION_SCHEMA.replace(
    "updated_at INTEGER NOT NULL CHECK (updated_at >= created_at),",
    `updated_at INTEGER NOT NULL CHECK (updated_at >= created_at), ${TRANSACTION_RPC_REFERENCE_COLUMN},`,
  );

const CREATE_TRANSACTION_OPERATION_SCHEMA_V36 =
  CREATE_TRANSACTION_OPERATION_SCHEMA_V34.replaceAll(
    `<= ${MAX_RAW_TRANSACTION_BYTES * 2 + 2}`,
    `<= CASE WHEN profile = '${GENERIC_CONTRACT_CALL_PROFILE}'
             THEN ${MAX_CONTRACT_CALL_TRANSACTION_BYTES * 2 + 2}
             ELSE ${MAX_RAW_TRANSACTION_BYTES * 2 + 2} END`,
  );

async function migrateTransactionOperationsToV36(database: SQLiteDatabase) {
  const version = await database.getFirstAsync<UserVersionRow>(
    "PRAGMA user_version",
  );
  if (version && version.user_version >= 36) return;
  if (version?.user_version !== 35)
    throw new Error("The transaction outbox schema version changed");
  await validateTransactionOperationPersistence(
    database,
    CREATE_TRANSACTION_OPERATION_SCHEMA_V34,
  );
  await database.execAsync(`
    ${CREATE_TRANSACTION_OPERATION_SCHEMA_V36.replace(
      "CREATE TABLE transaction_operations",
      "CREATE TABLE transaction_operations_v36",
    )}
    INSERT INTO transaction_operations_v36
      SELECT operation_id, profile, chain_id, config_fingerprint, preflight_fingerprint,
             signer_id, signer_address, unsigned_transaction, state,
             raw_transaction, hash, created_at, updated_at, rpc_reference
      FROM transaction_operations;
    DROP TABLE transaction_operations;
    ALTER TABLE transaction_operations_v36 RENAME TO transaction_operations;
    PRAGMA user_version = 36;
  `);
  await validateTransactionOperationPersistence(
    database,
    CREATE_TRANSACTION_OPERATION_SCHEMA_V36,
  );
}

const MIGRATE_TRANSACTION_OPERATIONS_TO_V9 = `
  ALTER TABLE transaction_operations RENAME TO transaction_operations_v8;
  ${CREATE_TRANSACTION_OPERATION_SCHEMA}
  INSERT INTO transaction_operations (
    operation_id, profile, chain_id, config_fingerprint, preflight_fingerprint,
    signer_id, signer_address, unsigned_transaction, state,
    raw_transaction, hash, created_at, updated_at
  )
  SELECT operation_id, '${NATIVE_TRANSFER_TRANSACTION_PROFILE}', chain_id,
         config_fingerprint, preflight_fingerprint, signer_id, signer_address,
         unsigned_transaction, state, raw_transaction, hash, created_at, updated_at
  FROM transaction_operations_v8;
  DROP TABLE transaction_operations_v8;
`;

/** Adds one exact profile while preserving every prior immutable outbox row. */
const MIGRATE_TRANSACTION_OPERATIONS_TO_V14 = `
  ALTER TABLE transaction_operations RENAME TO transaction_operations_v13;
  ${CREATE_TRANSACTION_OPERATION_SCHEMA}
  INSERT INTO transaction_operations (
    operation_id, profile, chain_id, config_fingerprint, preflight_fingerprint,
    signer_id, signer_address, unsigned_transaction, state,
    raw_transaction, hash, created_at, updated_at
  )
  SELECT operation_id, profile, chain_id, config_fingerprint, preflight_fingerprint,
         signer_id, signer_address, unsigned_transaction, state,
         raw_transaction, hash, created_at, updated_at
  FROM transaction_operations_v13;
  DROP TABLE transaction_operations_v13;
`;

/** Adds the exact type-4 self-revocation profile without revising prior rows. */
const MIGRATE_TRANSACTION_OPERATIONS_TO_V19 = `
  ${CREATE_TRANSACTION_OPERATION_SCHEMA.replace(
    "CREATE TABLE transaction_operations",
    "CREATE TABLE transaction_operations_v19",
  )}
  INSERT INTO transaction_operations_v19 (
    operation_id, profile, chain_id, config_fingerprint, preflight_fingerprint,
    signer_id, signer_address, unsigned_transaction, state,
    raw_transaction, hash, created_at, updated_at
  )
  SELECT operation_id, profile, chain_id, config_fingerprint, preflight_fingerprint,
         signer_id, signer_address, unsigned_transaction, state,
         raw_transaction, hash, created_at, updated_at
  FROM transaction_operations;
  DROP TABLE transaction_operations;
  ALTER TABLE transaction_operations_v19 RENAME TO transaction_operations;
`;

const MIGRATE_TRANSACTION_OPERATIONS_TO_V22 = `
  ${CREATE_TRANSACTION_OPERATION_SCHEMA.replace(
    "CREATE TABLE transaction_operations",
    "CREATE TABLE transaction_operations_v22",
  )}
  INSERT INTO transaction_operations_v22 (
    operation_id, profile, chain_id, config_fingerprint, preflight_fingerprint,
    signer_id, signer_address, unsigned_transaction, state,
    raw_transaction, hash, created_at, updated_at
  ) SELECT operation_id, profile, chain_id, config_fingerprint, preflight_fingerprint,
           signer_id, signer_address, unsigned_transaction, state,
           raw_transaction, hash, created_at, updated_at
    FROM transaction_operations;
  DROP TABLE transaction_operations;
  ALTER TABLE transaction_operations_v22 RENAME TO transaction_operations;
`;

const CREATE_PRE_ERC20_TRANSACTION_OPERATION_SCHEMA =
  CREATE_TRANSACTION_OPERATION_SCHEMA.replace(
    ",\n        'erc20-transfer-type2-v1'",
    "",
  );

const CREATE_PRE_EIP7702_TRANSACTION_OPERATION_SCHEMA =
  CREATE_TRANSACTION_OPERATION_SCHEMA.replace(
    ",\n        'eip7702-self-revocation-type4-v1'",
    "",
  ).replaceAll("IN ('0x02', '0x04')", "= '0x02'");

const CREATE_PRE_EARN_TRANSACTION_OPERATION_SCHEMA =
  CREATE_TRANSACTION_OPERATION_SCHEMA.replace(
    "        'earn-workflow-contract-call-type2-v1',\n",
    "",
  );

const CREATE_WALLET_CALL_RECEIPT_LOG_SCHEMA = `
  CREATE UNIQUE INDEX wallet_call_bundle_sender_app_id_unique
    ON wallet_call_bundles(topic, account, id);

  CREATE TABLE wallet_call_receipt_logs (
    topic TEXT NOT NULL,
    account TEXT NOT NULL,
    chain_id TEXT NOT NULL,
    id TEXT NOT NULL,
    receipt_index INTEGER NOT NULL CHECK (receipt_index >= 0 AND receipt_index < 4),
    log_index INTEGER NOT NULL CHECK (log_index >= 0 AND log_index < ${MAX_WALLET_CALL_RECEIPT_LOGS}),
    address TEXT NOT NULL CHECK (
      length(address) = 42 AND substr(address, 1, 2) = '0x' AND
      substr(address, 3) NOT GLOB '*[^0-9a-f]*'
    ),
    data TEXT NOT NULL CHECK (
      length(data) >= 2 AND length(data) <= ${MAX_WALLET_CALL_RECEIPT_LOG_DATA_BYTES * 2 + 2} AND
      length(data) % 2 = 0 AND substr(data, 1, 2) = '0x' AND
      substr(data, 3) NOT GLOB '*[^0-9a-f]*'
    ),
    PRIMARY KEY (topic, account, chain_id, id, receipt_index, log_index),
    FOREIGN KEY (topic, account, chain_id, id, receipt_index)
      REFERENCES wallet_call_receipts(topic, account, chain_id, id, receipt_index)
      ON DELETE CASCADE
  ) STRICT;

  CREATE TABLE wallet_call_receipt_log_topics (
    topic TEXT NOT NULL,
    account TEXT NOT NULL,
    chain_id TEXT NOT NULL,
    id TEXT NOT NULL,
    receipt_index INTEGER NOT NULL CHECK (receipt_index >= 0 AND receipt_index < 4),
    log_index INTEGER NOT NULL CHECK (log_index >= 0 AND log_index < ${MAX_WALLET_CALL_RECEIPT_LOGS}),
    topic_index INTEGER NOT NULL CHECK (topic_index >= 0 AND topic_index < ${MAX_WALLET_CALL_RECEIPT_LOG_TOPICS}),
    topic_value TEXT NOT NULL CHECK (
      length(topic_value) = 66 AND substr(topic_value, 1, 2) = '0x' AND
      substr(topic_value, 3) NOT GLOB '*[^0-9a-f]*'
    ),
    PRIMARY KEY (
      topic, account, chain_id, id, receipt_index, log_index, topic_index
    ),
    FOREIGN KEY (topic, account, chain_id, id, receipt_index, log_index)
      REFERENCES wallet_call_receipt_logs(
        topic, account, chain_id, id, receipt_index, log_index
      ) ON DELETE CASCADE
  ) STRICT;
`;

/** EIP-5792 durable status metadata; no calldata or unrelated RPC fields. */
const CREATE_WALLET_CALL_OPERATION_SCHEMA = `
  CREATE TABLE wallet_call_bundles (
    topic TEXT NOT NULL CHECK (length(topic) = 64 AND topic NOT GLOB '*[^0-9a-f]*'),
    account TEXT NOT NULL CHECK (length(account) = 42),
    chain_id TEXT NOT NULL CHECK (
      substr(chain_id, 1, 7) = 'eip155:' AND
      length(chain_id) >= 8 AND substr(chain_id, 8) NOT GLOB '*[^0-9]*'
    ),
    id TEXT NOT NULL CHECK (length(id) >= 1 AND length(id) <= ${MAX_WALLET_CALL_STATUS_ID_BYTES}),
    authority_expires_at INTEGER NOT NULL CHECK (authority_expires_at > 0),
    call_count INTEGER NOT NULL CHECK (call_count >= 1 AND call_count <= 4),
    status INTEGER NOT NULL CHECK (status IN (100, 200, 400, 500, 600)),
    created_at INTEGER NOT NULL CHECK (created_at >= 0),
    updated_at INTEGER NOT NULL CHECK (updated_at >= created_at),
    expires_at INTEGER NOT NULL CHECK (expires_at - created_at = 86400),
    CHECK (authority_expires_at > created_at),
    PRIMARY KEY (topic, account, chain_id, id)
  ) STRICT;

  CREATE TABLE wallet_call_bundle_operations (
    topic TEXT NOT NULL,
    account TEXT NOT NULL,
    chain_id TEXT NOT NULL,
    id TEXT NOT NULL,
    call_index INTEGER NOT NULL CHECK (call_index >= 0 AND call_index < 4),
    operation_id TEXT NOT NULL UNIQUE,
    PRIMARY KEY (topic, account, chain_id, id, call_index),
    FOREIGN KEY (topic, account, chain_id, id)
      REFERENCES wallet_call_bundles(topic, account, chain_id, id) ON DELETE CASCADE,
    FOREIGN KEY (operation_id)
      REFERENCES transaction_operations(operation_id) ON DELETE CASCADE
  ) STRICT;

  CREATE TABLE wallet_call_receipts (
    topic TEXT NOT NULL,
    account TEXT NOT NULL,
    chain_id TEXT NOT NULL,
    id TEXT NOT NULL,
    receipt_index INTEGER NOT NULL CHECK (receipt_index >= 0 AND receipt_index < 4),
    status TEXT NOT NULL CHECK (status IN ('0x0', '0x1')),
    block_hash TEXT NOT NULL CHECK (length(block_hash) = 66 AND substr(block_hash, 1, 2) = '0x' AND substr(block_hash, 3) NOT GLOB '*[^0-9a-f]*'),
    block_number TEXT NOT NULL CHECK (length(block_number) >= 3 AND substr(block_number, 1, 2) = '0x' AND substr(block_number, 3) NOT GLOB '*[^0-9a-f]*' AND (block_number = '0x0' OR substr(block_number, 3, 1) <> '0')),
    gas_used TEXT NOT NULL CHECK (length(gas_used) >= 3 AND substr(gas_used, 1, 2) = '0x' AND substr(gas_used, 3) NOT GLOB '*[^0-9a-f]*' AND (gas_used = '0x0' OR substr(gas_used, 3, 1) <> '0')),
    transaction_hash TEXT NOT NULL CHECK (length(transaction_hash) = 66 AND substr(transaction_hash, 1, 2) = '0x' AND substr(transaction_hash, 3) NOT GLOB '*[^0-9a-f]*'),
    PRIMARY KEY (topic, account, chain_id, id, receipt_index),
    FOREIGN KEY (topic, account, chain_id, id)
      REFERENCES wallet_call_bundles(topic, account, chain_id, id) ON DELETE CASCADE
  ) STRICT;

  ${CREATE_WALLET_CALL_RECEIPT_LOG_SCHEMA}
`;

/**
 * Durable metadata for the dormant, fixed-catalog Earn path.  The exact
 * signed bytes stay in transaction_operations; this relation prevents an
 * outbox row from being repurposed as a different workflow step.
 */
const CREATE_EARN_WORKFLOW_OPERATION_SCHEMA_V26 = `
  CREATE TABLE earn_workflows (
    workflow_id TEXT PRIMARY KEY NOT NULL CHECK (
      length(workflow_id) = 39 AND substr(workflow_id, 1, 7) = 'earnwf:' AND
      substr(workflow_id, 8) NOT GLOB '*[^0-9a-f]*'
    ),
    account_id TEXT NOT NULL CHECK (length(account_id) >= 1 AND length(account_id) <= 256),
    account_address TEXT NOT NULL CHECK (length(account_address) = 42),
    chain_id TEXT NOT NULL CHECK (chain_id = 'eip155:1'),
    vault_id TEXT NOT NULL CHECK (length(vault_id) >= 1 AND length(vault_id) <= 128),
    variant_id TEXT NOT NULL CHECK (length(variant_id) >= 1 AND length(variant_id) <= 64),
    action TEXT NOT NULL CHECK (length(action) >= 1 AND length(action) <= 64),
    stage TEXT NOT NULL CHECK (stage IN ('single', 'locked-unlock')),
    amount_base_units TEXT NOT NULL CHECK (
      length(amount_base_units) >= 1 AND length(amount_base_units) <= 78 AND
      amount_base_units NOT GLOB '*[^0-9]*' AND
      (amount_base_units = '0' OR substr(amount_base_units, 1, 1) <> '0')
    ),
    policy_version INTEGER NOT NULL CHECK (policy_version = 1),
    config_fingerprint TEXT NOT NULL CHECK (
      length(config_fingerprint) = 66 AND substr(config_fingerprint, 1, 2) = '0x' AND
      substr(config_fingerprint, 3) NOT GLOB '*[^0-9a-f]*'
    ),
    state TEXT NOT NULL CHECK (state IN ('active', 'completed', 'failed', 'cancelled', 'uncertain')),
    created_at INTEGER NOT NULL CHECK (created_at > 0),
    updated_at INTEGER NOT NULL CHECK (updated_at >= created_at)
  ) STRICT;

  CREATE TABLE earn_workflow_steps (
    workflow_id TEXT NOT NULL,
    step_index INTEGER NOT NULL CHECK (step_index >= 0 AND step_index < 3),
    profile TEXT NOT NULL CHECK (profile IN ('approval-reset', 'approval-exact', 'action')),
    preflight_fingerprint TEXT NOT NULL CHECK (
      length(preflight_fingerprint) = 66 AND substr(preflight_fingerprint, 1, 2) = '0x' AND
      substr(preflight_fingerprint, 3) NOT GLOB '*[^0-9a-f]*'
    ),
    anchor_number TEXT NOT NULL CHECK (
      length(anchor_number) >= 3 AND length(anchor_number) <= 66 AND
      substr(anchor_number, 1, 2) = '0x' AND substr(anchor_number, 3) NOT GLOB '*[^0-9a-f]*' AND
      (anchor_number = '0x0' OR substr(anchor_number, 3, 1) <> '0')
    ),
    anchor_hash TEXT NOT NULL CHECK (
      length(anchor_hash) = 66 AND substr(anchor_hash, 1, 2) = '0x' AND
      substr(anchor_hash, 3) NOT GLOB '*[^0-9a-f]*'
    ),
    operation_id TEXT NOT NULL UNIQUE,
    state TEXT NOT NULL CHECK (state IN (
      'reviewing', 'signed', 'submitting', 'submitted', 'confirmed', 'failed', 'interrupted', 'uncertain'
    )),
    receipt_status TEXT CHECK (receipt_status IN ('0x0', '0x1')),
    receipt_block_number TEXT,
    receipt_block_hash TEXT,
    created_at INTEGER NOT NULL CHECK (created_at > 0),
    updated_at INTEGER NOT NULL CHECK (updated_at >= created_at),
    PRIMARY KEY (workflow_id, step_index),
    FOREIGN KEY (workflow_id) REFERENCES earn_workflows(workflow_id) ON DELETE RESTRICT,
    FOREIGN KEY (operation_id) REFERENCES transaction_operations(operation_id) ON DELETE RESTRICT,
    CHECK (
      (state = 'confirmed' AND receipt_status = '0x1' AND receipt_block_number IS NOT NULL AND receipt_block_hash IS NOT NULL) OR
      (state = 'failed' AND receipt_status = '0x0' AND receipt_block_number IS NOT NULL AND receipt_block_hash IS NOT NULL) OR
      (state NOT IN ('confirmed', 'failed') AND receipt_status IS NULL AND receipt_block_number IS NULL AND receipt_block_hash IS NULL)
    )
  ) STRICT;
  CREATE INDEX earn_workflow_steps_recovery
    ON earn_workflow_steps(state, workflow_id, step_index);
`;

/** v27 makes the catalog's already-pinned chain/stage identities durable. */
const CREATE_EARN_WORKFLOW_OPERATION_SCHEMA =
  CREATE_EARN_WORKFLOW_OPERATION_SCHEMA_V26.replace(
    "chain_id TEXT NOT NULL CHECK (chain_id = 'eip155:1'),",
    "chain_id TEXT NOT NULL CHECK (chain_id IN ('eip155:1', 'eip155:8453', 'eip155:747474')),",
  ).replace(
    "stage TEXT NOT NULL CHECK (stage IN ('single', 'locked-unlock')),",
    "stage TEXT NOT NULL CHECK (stage IN ('single', 'redeem', 'locked-unlock', 'locked-unlock-redeem')),",
  );

/**
 * Correlates the two independently admitted legs of a locked yvUSD exit.
 * This is receipt proof only: the second leg always obtains a fresh anchored
 * quote and creates its own immutable workflow/request before signing.
 */
const CREATE_EARN_LOCKED_EXIT_HANDOFF_SCHEMA = `
  CREATE TABLE earn_locked_exit_handoffs (
    parent_workflow_id TEXT PRIMARY KEY NOT NULL CHECK (
      length(parent_workflow_id) = 39 AND substr(parent_workflow_id, 1, 7) = 'earnwf:' AND
      substr(parent_workflow_id, 8) NOT GLOB '*[^0-9a-f]*'
    ),
    parent_operation_id TEXT NOT NULL UNIQUE CHECK (
      length(parent_operation_id) = 37 AND substr(parent_operation_id, 1, 5) = 'txop:' AND
      substr(parent_operation_id, 6) NOT GLOB '*[^0-9a-f]*'
    ),
    account_id TEXT NOT NULL CHECK (length(account_id) >= 1 AND length(account_id) <= 256),
    account_address TEXT NOT NULL CHECK (length(account_address) = 42),
    vault_id TEXT NOT NULL CHECK (vault_id = 'ethereum-yvusd'),
    receipt_transaction_hash TEXT NOT NULL CHECK (
      length(receipt_transaction_hash) = 66 AND substr(receipt_transaction_hash, 1, 2) = '0x' AND
      substr(receipt_transaction_hash, 3) NOT GLOB '*[^0-9a-f]*'
    ),
    receipt_block_number TEXT NOT NULL CHECK (
      length(receipt_block_number) >= 3 AND length(receipt_block_number) <= 66 AND
      substr(receipt_block_number, 1, 2) = '0x' AND substr(receipt_block_number, 3) NOT GLOB '*[^0-9a-f]*' AND
      (receipt_block_number = '0x0' OR substr(receipt_block_number, 3, 1) <> '0')
    ),
    receipt_block_hash TEXT NOT NULL CHECK (
      length(receipt_block_hash) = 66 AND substr(receipt_block_hash, 1, 2) = '0x' AND
      substr(receipt_block_hash, 3) NOT GLOB '*[^0-9a-f]*'
    ),
    child_workflow_id TEXT UNIQUE CHECK (
      child_workflow_id IS NULL OR (
        length(child_workflow_id) = 39 AND substr(child_workflow_id, 1, 7) = 'earnwf:' AND
        substr(child_workflow_id, 8) NOT GLOB '*[^0-9a-f]*'
      )
    ),
    created_at INTEGER NOT NULL CHECK (created_at > 0),
    updated_at INTEGER NOT NULL CHECK (updated_at >= created_at),
    FOREIGN KEY (parent_workflow_id) REFERENCES earn_workflows(workflow_id) ON DELETE RESTRICT,
    FOREIGN KEY (parent_operation_id) REFERENCES transaction_operations(operation_id) ON DELETE RESTRICT,
    FOREIGN KEY (child_workflow_id) REFERENCES earn_workflows(workflow_id) ON DELETE RESTRICT
  ) STRICT;
  CREATE INDEX earn_locked_exit_handoffs_account
    ON earn_locked_exit_handoffs(account_id, vault_id, child_workflow_id);
`;

/**
 * Local Activity projections. These are presentation evidence only: no table
 * holds a WalletConnect topic, request id/fingerprint, peer metadata, request
 * body, response, signature, calldata, or transfer sender. Incoming rows are
 * restricted to confirmed ERC-20 Transfer facts observed from configured RPC.
 */
const CREATE_ACTIVITY_DISCOVERY_SCHEMA = `
  CREATE TABLE wallet_connect_request_events (
    event_id TEXT PRIMARY KEY NOT NULL CHECK (
      length(event_id) = 38 AND substr(event_id, 1, 6) = 'wcevt:' AND
      substr(event_id, 7) NOT GLOB '*[^0-9a-f]*'
    ),
    account_id TEXT NOT NULL,
    account_address TEXT NOT NULL CHECK (length(account_address) = 42),
    chain_id TEXT NOT NULL,
    method_class TEXT NOT NULL CHECK (method_class IN (
      'accounts', 'personal-sign', 'eip712', 'send-transaction',
      'wallet-call', 'chain'
    )),
    outcome TEXT NOT NULL CHECK (outcome IN (
      'approved', 'rejected', 'unavailable', 'uncertain'
    )),
    occurred_at INTEGER NOT NULL CHECK (occurred_at > 0),
    FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE,
    FOREIGN KEY (chain_id) REFERENCES chains(id) ON DELETE CASCADE
  ) STRICT;
  CREATE INDEX wallet_connect_request_events_timeline
    ON wallet_connect_request_events(occurred_at DESC, event_id ASC);

  CREATE TABLE incoming_erc20_activity_cursors (
    account_id TEXT NOT NULL,
    account_address TEXT NOT NULL CHECK (length(account_address) = 42),
    chain_id TEXT NOT NULL,
    config_fingerprint TEXT NOT NULL CHECK (
      length(config_fingerprint) = 66 AND substr(config_fingerprint, 1, 2) = '0x' AND
      substr(config_fingerprint, 3) NOT GLOB '*[^0-9a-f]*'
    ),
    next_block_number TEXT NOT NULL CHECK (
      length(next_block_number) >= 3 AND length(next_block_number) <= 66 AND
      substr(next_block_number, 1, 2) = '0x' AND
      substr(next_block_number, 3) NOT GLOB '*[^0-9a-f]*' AND
      (next_block_number = '0x0' OR substr(next_block_number, 3, 1) <> '0')
    ),
    updated_at INTEGER NOT NULL CHECK (updated_at > 0),
    PRIMARY KEY (account_id, chain_id, config_fingerprint),
    FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE,
    FOREIGN KEY (chain_id) REFERENCES chains(id) ON DELETE CASCADE
  ) STRICT;

  CREATE TABLE incoming_erc20_activity (
    activity_id TEXT PRIMARY KEY NOT NULL CHECK (
      length(activity_id) >= 72 AND length(activity_id) <= 144 AND substr(activity_id, 1, 6) = 'inc20:' AND
      substr(activity_id, 7, 64) NOT GLOB '*[^0-9a-f]*' AND
      substr(activity_id, 71, 1) = ':' AND
      substr(activity_id, 72) NOT GLOB '*[^0-9]*'
    ),
    account_id TEXT NOT NULL,
    account_address TEXT NOT NULL CHECK (length(account_address) = 42),
    chain_id TEXT NOT NULL,
    config_fingerprint TEXT NOT NULL CHECK (
      length(config_fingerprint) = 66 AND substr(config_fingerprint, 1, 2) = '0x' AND
      substr(config_fingerprint, 3) NOT GLOB '*[^0-9a-f]*'
    ),
    contract_address_key TEXT NOT NULL CHECK (
      length(contract_address_key) = 42 AND substr(contract_address_key, 1, 2) = '0x' AND
      substr(contract_address_key, 3) NOT GLOB '*[^0-9a-f]*'
    ),
    contract_address TEXT NOT NULL CHECK (length(contract_address) = 42),
    amount_base_units TEXT NOT NULL CHECK (
      length(amount_base_units) >= 1 AND length(amount_base_units) <= 78 AND
      amount_base_units NOT GLOB '*[^0-9]*' AND
      (amount_base_units = '0' OR substr(amount_base_units, 1, 1) <> '0')
    ),
    transaction_hash TEXT NOT NULL CHECK (
      length(transaction_hash) = 66 AND substr(transaction_hash, 1, 2) = '0x' AND
      substr(transaction_hash, 3) NOT GLOB '*[^0-9a-f]*'
    ),
    log_index TEXT NOT NULL CHECK (
      length(log_index) >= 3 AND length(log_index) <= 66 AND
      substr(log_index, 1, 2) = '0x' AND substr(log_index, 3) NOT GLOB '*[^0-9a-f]*' AND
      (log_index = '0x0' OR substr(log_index, 3, 1) <> '0')
    ),
    block_number TEXT NOT NULL CHECK (
      length(block_number) >= 3 AND length(block_number) <= 66 AND
      substr(block_number, 1, 2) = '0x' AND substr(block_number, 3) NOT GLOB '*[^0-9a-f]*' AND
      (block_number = '0x0' OR substr(block_number, 3, 1) <> '0')
    ),
    block_hash TEXT NOT NULL CHECK (
      length(block_hash) = 66 AND substr(block_hash, 1, 2) = '0x' AND
      substr(block_hash, 3) NOT GLOB '*[^0-9a-f]*'
    ),
    observed_at INTEGER NOT NULL CHECK (observed_at > 0),
    UNIQUE(account_id, chain_id, transaction_hash, log_index),
    FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE,
    FOREIGN KEY (chain_id) REFERENCES chains(id) ON DELETE CASCADE
  ) STRICT;
  CREATE INDEX incoming_erc20_activity_timeline
    ON incoming_erc20_activity(observed_at DESC, activity_id ASC);
`;

const CREATE_CUSTOM_ERC20_DEFINITION_SCHEMA = `
  CREATE TABLE custom_erc20_definitions (
    chain_id TEXT NOT NULL,
    contract_address_key TEXT NOT NULL CHECK (
      length(contract_address_key) = 42 AND
      substr(contract_address_key, 1, 2) = '0x' AND
      substr(contract_address_key, 3) NOT GLOB '*[^0-9a-f]*'
    ),
    contract_address TEXT NOT NULL CHECK (length(contract_address) = 42),
    name TEXT NOT NULL CHECK (length(name) >= 1 AND length(name) <= 128),
    symbol TEXT NOT NULL CHECK (length(symbol) >= 1 AND length(symbol) <= 32),
    decimals INTEGER NOT NULL CHECK (decimals >= 0 AND decimals <= 255),
    metadata_trust TEXT NOT NULL CHECK (metadata_trust = 'local-unverified'),
    observation_source TEXT NOT NULL
      CHECK (observation_source = 'configured-rpc-observation'),
    total_supply_word TEXT NOT NULL CHECK (
      length(total_supply_word) = 66 AND
      substr(total_supply_word, 1, 2) = '0x' AND
      substr(total_supply_word, 3) NOT GLOB '*[^0-9a-f]*'
    ),
    config_fingerprint TEXT NOT NULL CHECK (
      length(config_fingerprint) = 66 AND
      substr(config_fingerprint, 1, 2) = '0x' AND
      substr(config_fingerprint, 3) NOT GLOB '*[^0-9a-f]*'
    ),
    evidence_fingerprint TEXT NOT NULL CHECK (
      length(evidence_fingerprint) = 66 AND
      substr(evidence_fingerprint, 1, 2) = '0x' AND
      substr(evidence_fingerprint, 3) NOT GLOB '*[^0-9a-f]*'
    ),
    anchor_number TEXT NOT NULL CHECK (
      length(anchor_number) >= 3 AND length(anchor_number) <= 66 AND
      substr(anchor_number, 1, 2) = '0x' AND
      substr(anchor_number, 3) NOT GLOB '*[^0-9a-f]*' AND
      (anchor_number = '0x0' OR substr(anchor_number, 3, 1) <> '0')
    ),
    anchor_hash TEXT NOT NULL CHECK (
      length(anchor_hash) = 66 AND
      substr(anchor_hash, 1, 2) = '0x' AND
      substr(anchor_hash, 3) NOT GLOB '*[^0-9a-f]*'
    ),
    observed_at INTEGER NOT NULL CHECK (observed_at >= 0),
    user_accepted_at INTEGER NOT NULL
      CHECK (user_accepted_at >= observed_at),
    created_at INTEGER NOT NULL CHECK (created_at >= 0),
    updated_at INTEGER NOT NULL CHECK (updated_at >= created_at),
    PRIMARY KEY (chain_id, contract_address_key),
    FOREIGN KEY (chain_id) REFERENCES chains(id) ON DELETE CASCADE
  ) STRICT;
  CREATE INDEX custom_erc20_definitions_contract_lookup
    ON custom_erc20_definitions(contract_address_key, chain_id);
`;

interface ChainRow {
  readonly id: string;
  readonly name: string;
  readonly native_currency_name: string;
  readonly native_currency_symbol: string;
  readonly native_currency_decimals: number;
  readonly explorer_url: string | null;
  readonly source: string;
  readonly enabled: number;
  readonly testnet: number;
}

interface EndpointRow {
  readonly endpoint_id: string;
  readonly url: string;
  readonly enabled: number;
  readonly position: number;
}

interface SettingsRow {
  readonly singleton: number;
  readonly selected_chain_id: string;
}

async function seedDefaultChains(database: SQLiteDatabase) {
  for (const chain of DEFAULT_EVM_CHAINS) {
    const inserted = await database.runAsync(
      `INSERT INTO chains (
         id, name, native_currency_name, native_currency_symbol,
         native_currency_decimals, explorer_url, source, enabled, testnet
       ) VALUES (
         $id, $name, $nativeCurrencyName, $nativeCurrencySymbol,
         $nativeCurrencyDecimals, $explorerUrl, $source, $enabled, $testnet
       ) ON CONFLICT(id) DO NOTHING`,
      chainParameters(chain),
    );
    if (inserted.changes === 0) continue;
    for (const [position, endpoint] of chain.rpcEndpoints.entries()) {
      await database.runAsync(
        `INSERT INTO rpc_endpoints (chain_id, endpoint_id, position, url, enabled)
         VALUES ($chainId, $endpointId, $position, $url, $enabled)
         ON CONFLICT(chain_id, position) DO NOTHING`,
        {
          $chainId: chain.id,
          $endpointId: endpoint.id,
          $position: position,
          $url: endpoint.url,
          $enabled: endpoint.enabled ? 1 : 0,
        },
      );
    }
  }

  const mainnet = DEFAULT_EVM_CHAINS.find((chain) => chain.id === "eip155:1");
  if (!mainnet) throw new Error("Default EVM mainnet is missing");
  await database.runAsync(
    `INSERT INTO wallet_settings (singleton, selected_chain_id)
     VALUES (1, $selectedChainId)
     ON CONFLICT(singleton) DO NOTHING`,
    { $selectedChainId: mainnet.id },
  );
}

async function retireLegacyBuiltInChains(database: SQLiteDatabase) {
  // Keep the rows and endpoints for history and foreign-key references.
  for (const id of RETIRED_BUILT_IN_CHAIN_IDS) {
    await database.runAsync(
      "UPDATE chains SET enabled = 0 WHERE source = 'builtin' AND id = $id",
      { $id: id },
    );
  }
  const selectionNeedsRepair = await database.getFirstAsync(
    `SELECT 1 FROM wallet_settings
     JOIN chains ON chains.id = wallet_settings.selected_chain_id
     WHERE singleton = 1 AND chains.enabled = 0`,
  );
  if (!selectionNeedsRepair) return;

  const fallback = await database.getFirstAsync<{ readonly id: string }>(
    `SELECT id FROM chains WHERE enabled = 1
     ORDER BY (id = 'eip155:1') DESC, rowid ASC LIMIT 1`,
  );
  const fallbackId = fallback?.id ?? "eip155:1";
  if (!fallback) {
    await database.runAsync("UPDATE chains SET enabled = 1 WHERE id = $id", {
      $id: fallbackId,
    });
  }
  await database.runAsync(
    "UPDATE wallet_settings SET selected_chain_id = $id WHERE singleton = 1",
    { $id: fallbackId },
  );
}

function chainParameters(chain: EvmChainConfig) {
  return {
    $id: chain.id,
    $name: chain.name,
    $nativeCurrencyName: chain.nativeCurrency.name,
    $nativeCurrencySymbol: chain.nativeCurrency.symbol,
    $nativeCurrencyDecimals: chain.nativeCurrency.decimals,
    $explorerUrl: chain.explorer ?? null,
    $source: chain.source,
    $enabled: chain.enabled ? 1 : 0,
    $testnet: chain.testnet ? 1 : 0,
  };
}

async function validateChainPersistence(database: SQLiteDatabase) {
  await validateRequiredChainTables(database);
  const foreignKeyProblems = await database.getFirstAsync<{
    readonly count: number;
  }>("SELECT count(*) AS count FROM pragma_foreign_key_check");
  if ((foreignKeyProblems?.count ?? 1) !== 0) {
    throw new Error("Public chain foreign-key integrity check failed");
  }

  const rows = await database.getAllAsync<ChainRow>(
    `SELECT id, name, native_currency_name, native_currency_symbol,
            native_currency_decimals, explorer_url, source, enabled, testnet
     FROM chains ORDER BY id ASC`,
  );
  if (rows.length === 0) throw new Error("Public chain registry is empty");

  const chains = new Map<string, EvmChainConfig>();
  for (const row of rows) {
    const endpoints = await database.getAllAsync<EndpointRow>(
      `SELECT endpoint_id, url, enabled, position FROM rpc_endpoints
       WHERE chain_id = $chainId ORDER BY position ASC`,
      { $chainId: row.id },
    );
    const chain = decodeChainRow(row, endpoints);
    if (chains.has(chain.id))
      throw new Error("Duplicate public chain identity");
    chains.set(chain.id, chain);
  }

  const settings = await database.getAllAsync<SettingsRow>(
    "SELECT singleton, selected_chain_id FROM wallet_settings",
  );
  if (settings.length !== 1 || settings[0]?.singleton !== 1) {
    throw new Error("Public selected-chain setting is missing or corrupt");
  }
  const selected = chains.get(settings[0].selected_chain_id);
  if (!selected || !selected.enabled) {
    throw new Error("Public selected chain is missing or disabled");
  }
}

function decodeChainRow(
  row: ChainRow,
  endpoints: readonly EndpointRow[],
): EvmChainConfig {
  if (
    !Number.isSafeInteger(row.enabled) ||
    (row.enabled !== 0 && row.enabled !== 1)
  ) {
    throw new Error("Invalid persisted chain enabled flag");
  }
  if (
    !Number.isSafeInteger(row.testnet) ||
    (row.testnet !== 0 && row.testnet !== 1)
  ) {
    throw new Error("Invalid persisted chain testnet flag");
  }
  if (endpoints.length === 0 || endpoints.length > 5) {
    throw new Error("Invalid persisted RPC endpoint count");
  }
  return createEvmChain({
    id: row.id,
    name: row.name,
    nativeCurrency: {
      name: row.native_currency_name,
      symbol: row.native_currency_symbol,
      decimals: row.native_currency_decimals,
    },
    ...(row.explorer_url === null ? {} : { explorer: row.explorer_url }),
    source: row.source as EvmChainConfig["source"],
    enabled: row.enabled === 1,
    testnet: row.testnet === 1,
    rpcEndpoints: endpoints.map((endpoint, position) => {
      if (
        endpoint.position !== position ||
        !Number.isSafeInteger(endpoint.enabled) ||
        (endpoint.enabled !== 0 && endpoint.enabled !== 1)
      ) {
        throw new Error("Invalid persisted RPC endpoint ordering");
      }
      return {
        id: endpoint.endpoint_id,
        url: endpoint.url,
        enabled: endpoint.enabled === 1,
      };
    }),
  });
}

async function validateRequiredChainTables(database: SQLiteDatabase) {
  const required = [
    [
      "chains",
      [
        "id",
        "name",
        "native_currency_name",
        "native_currency_symbol",
        "native_currency_decimals",
        "explorer_url",
        "source",
        "enabled",
        "testnet",
      ],
    ],
    [
      "rpc_endpoints",
      ["chain_id", "endpoint_id", "position", "url", "enabled"],
    ],
    ["wallet_settings", ["singleton", "selected_chain_id"]],
  ] as const;
  for (const [table, columns] of required) {
    const found = await database.getAllAsync<{ readonly name: string }>(
      "SELECT name FROM pragma_table_info($table)",
      { $table: table },
    );
    if (
      found.length !== columns.length ||
      !columns.every((column) => found.some((entry) => entry.name === column))
    ) {
      throw new Error(`Public ${table} schema is missing or corrupt`);
    }
  }
  const chainColumns = await database.getAllAsync<{
    readonly name: string;
    readonly pk: number;
  }>("SELECT name, pk FROM pragma_table_info('chains')");
  const endpointColumns = await database.getAllAsync<{
    readonly name: string;
    readonly pk: number;
  }>("SELECT name, pk FROM pragma_table_info('rpc_endpoints')");
  const settingsColumns = await database.getAllAsync<{
    readonly name: string;
    readonly pk: number;
  }>("SELECT name, pk FROM pragma_table_info('wallet_settings')");
  if (
    chainColumns.find((column) => column.name === "id")?.pk !== 1 ||
    endpointColumns.find((column) => column.name === "chain_id")?.pk !== 1 ||
    endpointColumns.find((column) => column.name === "position")?.pk !== 2 ||
    settingsColumns.find((column) => column.name === "singleton")?.pk !== 1
  ) {
    throw new Error("Public chain primary-key schema is missing or corrupt");
  }
  const endpointIndexes = await database.getAllAsync<{
    readonly name: string;
    readonly unique: number;
  }>("SELECT name, \"unique\" FROM pragma_index_list('rpc_endpoints')");
  const endpointIdUnique = await Promise.all(
    endpointIndexes
      .filter((index) => index.unique === 1)
      .map(async (index) => {
        const columns = await database.getAllAsync<{ readonly name: string }>(
          "SELECT name FROM pragma_index_info($index)",
          { $index: index.name },
        );
        return columns.map((column) => column.name).join(",");
      }),
  );
  if (!endpointIdUnique.includes("chain_id,endpoint_id")) {
    throw new Error(
      "Public RPC endpoint uniqueness schema is missing or corrupt",
    );
  }
  const endpointForeignKeys = await database.getAllAsync<{
    readonly table: string;
    readonly on_delete: string;
  }>(
    'SELECT "table" AS "table", on_delete FROM pragma_foreign_key_list(\'rpc_endpoints\')',
  );
  const settingsForeignKeys = await database.getAllAsync<{
    readonly table: string;
    readonly on_delete: string;
  }>(
    'SELECT "table" AS "table", on_delete FROM pragma_foreign_key_list(\'wallet_settings\')',
  );
  if (
    !endpointForeignKeys.some(
      (foreignKey) =>
        foreignKey.table === "chains" && foreignKey.on_delete === "CASCADE",
    ) ||
    !settingsForeignKeys.some(
      (foreignKey) =>
        foreignKey.table === "chains" && foreignKey.on_delete === "RESTRICT",
    )
  ) {
    throw new Error("Public chain foreign-key schema is missing or corrupt");
  }
  const chainSql = await tableSql(database, "chains");
  const endpointSql = await tableSql(database, "rpc_endpoints");
  const settingsSql = await tableSql(database, "wallet_settings");
  if (
    !chainSql.includes("check (source in ('builtin', 'custom'))") ||
    !chainSql.includes("check (enabled in (0, 1))") ||
    !chainSql.includes("check (testnet in (0, 1))") ||
    !endpointSql.includes("check (position >= 0 and position <= 4)") ||
    !endpointSql.includes("check (enabled in (0, 1))") ||
    !settingsSql.includes("check (singleton = 1)")
  ) {
    throw new Error("Public chain constraint schema is missing or corrupt");
  }
}

async function tableSql(
  database: SQLiteDatabase,
  table: string,
): Promise<string> {
  const row = await database.getFirstAsync<{ readonly sql: string | null }>(
    "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = $table",
    { $table: table },
  );
  if (!row?.sql)
    throw new Error(`Public ${table} schema is missing or corrupt`);
  return normalizeOwnedTableSql(row.sql);
}

function normalizeOwnedTableSql(sql: string): string {
  const source = sql.trim();
  let normalized = "";
  let quote: "'" | '"' | "`" | "]" | null = null;
  let pendingSpace = false;

  for (let index = 0; index < source.length; index += 1) {
    const character = source[index]!;
    if (quote !== null) {
      normalized += character;
      if (character === quote) {
        if (quote !== "]" && source[index + 1] === quote) {
          normalized += source[index + 1];
          index += 1;
        } else {
          quote = null;
        }
      }
      continue;
    }
    if (
      character === "'" ||
      character === '"' ||
      character === "`" ||
      character === "["
    ) {
      if (pendingSpace && normalized.length > 0) normalized += " ";
      pendingSpace = false;
      quote = character === "[" ? "]" : character;
      normalized += character;
      continue;
    }
    if (/\s/.test(character)) {
      pendingSpace = normalized.length > 0;
      continue;
    }
    if (pendingSpace && normalized.length > 0) normalized += " ";
    pendingSpace = false;
    normalized += character.toLowerCase();
  }

  normalized = normalized.trim();
  return normalized.endsWith(";") ? normalized.slice(0, -1).trim() : normalized;
}

async function rejectPreexistingChainTables(database: SQLiteDatabase) {
  const tables = await database.getAllAsync<{ readonly name: string }>(
    `SELECT name FROM sqlite_master
     WHERE type = 'table' AND name IN ('chains', 'rpc_endpoints', 'wallet_settings')`,
  );
  if (tables.length !== 0) {
    throw new Error("Pre-v4 public database contains unexpected chain tables");
  }
}

interface ContactRow {
  readonly id: string;
  readonly label: string;
  readonly address: string;
  readonly note: string | null;
  readonly created_at: number;
  readonly updated_at: number;
  readonly checked_outside_wren_at: number | null;
}

function decodeContactRow(row: ContactRow): Contact {
  return revalidateContact({
    id: row.id,
    label: row.label,
    address: row.address,
    ...(row.note === null ? {} : { note: row.note }),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.checked_outside_wren_at === null
      ? {}
      : { checkedOutsideWrenAt: row.checked_outside_wren_at }),
  });
}

async function validateContactPersistence(database: SQLiteDatabase) {
  const columns = await database.getAllAsync<{
    readonly name: string;
    readonly type: string;
    readonly notnull: number;
    readonly pk: number;
  }>(
    `SELECT name, type, "notnull" AS "notnull", pk
     FROM pragma_table_info('contacts')`,
  );
  const expected = [
    ["id", "TEXT", 1, 1],
    ["label", "TEXT", 1, 0],
    ["address", "TEXT", 1, 0],
    ["note", "TEXT", 0, 0],
    ["created_at", "INTEGER", 1, 0],
    ["updated_at", "INTEGER", 1, 0],
    ["checked_outside_wren_at", "INTEGER", 0, 0],
  ] as const;
  if (
    columns.length !== expected.length ||
    expected.some(([name, type, notnull, pk], position) => {
      const column = columns[position];
      return (
        column?.name !== name ||
        column.type.toUpperCase() !== type ||
        column.notnull !== notnull ||
        column.pk !== pk
      );
    })
  ) {
    throw new Error("Public contacts schema is missing or corrupt");
  }

  const indexes = await database.getAllAsync<{
    readonly name: string;
    readonly unique: number;
    readonly partial: number;
  }>("SELECT name, \"unique\", partial FROM pragma_index_list('contacts')");
  const uniqueKeys = await Promise.all(
    indexes
      .filter((index) => index.unique === 1 && index.partial === 0)
      .map(async (index) => {
        const parts = await database.getAllAsync<{
          readonly seqno: number;
          readonly cid: number;
          readonly name: string | null;
          readonly coll: string;
          readonly key: number;
        }>(
          "SELECT seqno, cid, name, coll, key FROM pragma_index_xinfo($index)",
          {
            $index: index.name,
          },
        );
        return parts
          .filter((part) => part.key === 1)
          .sort((left, right) => left.seqno - right.seqno)
          .map((part) => `${part.cid}:${part.name}:${part.coll.toUpperCase()}`)
          .join(",");
      }),
  );
  if (
    !uniqueKeys.includes("2:address:NOCASE") ||
    !uniqueKeys.includes("1:label:NOCASE")
  ) {
    throw new Error("Public contact uniqueness schema is missing or corrupt");
  }

  const sql = await tableSql(database, "contacts");
  if (
    !sql.endsWith(" strict") ||
    !sql.includes("length(id) = 40") ||
    !sql.includes("substr(id, 1, 8) = 'contact:'") ||
    !sql.includes("substr(id, 9) not glob '*[^0-9a-f]*'") ||
    !sql.includes("length(label) >= 1 and length(label) <= 80") ||
    !sql.includes("length(address) = 42") ||
    !sql.includes(
      "note is null or (length(note) >= 1 and length(note) <= 280)",
    ) ||
    !sql.includes("created_at > 0") ||
    !sql.includes("updated_at >= created_at") ||
    !sql.includes("checked_outside_wren_at is null or (") ||
    !sql.includes("checked_outside_wren_at > 0") ||
    !sql.includes("checked_outside_wren_at >= created_at") ||
    !sql.includes("checked_outside_wren_at <= updated_at")
  ) {
    throw new Error("Public contact constraint schema is missing or corrupt");
  }

  const rows = await database.getAllAsync<ContactRow>(
    `SELECT id, label, address, note, created_at, updated_at,
            checked_outside_wren_at
     FROM contacts ORDER BY id ASC`,
  );
  const book = {} as Record<ContactId, Contact>;
  for (const row of rows) {
    const contact = decodeContactRow(row);
    if (Object.hasOwn(book, contact.id)) {
      throw new Error("Duplicate public contact identity");
    }
    book[contact.id] = contact;
  }
  revalidateContactBook(book);
}

async function rejectPreexistingContactTable(database: SQLiteDatabase) {
  const table = await database.getFirstAsync<{ readonly name: string }>(
    `SELECT name FROM sqlite_master
     WHERE type = 'table' AND name = 'contacts'`,
  );
  if (table) {
    throw new Error(
      "Pre-v5 public database contains unexpected contacts table",
    );
  }
}

async function migrateLegacyContactOutsideWrenCheck(database: SQLiteDatabase) {
  const column = await database.getFirstAsync<{ readonly name: string }>(
    `SELECT name FROM pragma_table_info('contacts')
     WHERE name = 'checked_outside_wren_at'`,
  );
  if (!column) {
    await database.execAsync(ADD_CONTACT_OUTSIDE_WREN_CHECK);
    return;
  }
  const checked = await database.getFirstAsync<{ readonly count: number }>(
    `SELECT count(*) AS count FROM contacts
     WHERE checked_outside_wren_at IS NOT NULL`,
  );
  if (checked?.count !== 0) {
    throw new Error("Public contact provenance migration state is corrupt");
  }
}

async function rejectPreexistingTransactionOperations(
  database: SQLiteDatabase,
) {
  const object = await database.getFirstAsync<{
    readonly name: string;
    readonly type: string;
  }>(
    `SELECT name, type FROM sqlite_master
     WHERE name = 'transaction_operations'`,
  );
  if (object) {
    throw new Error(
      "Pre-v7 public database contains unexpected transaction operation state",
    );
  }
}

async function rejectTransactionOperationMigrationArtifact(
  database: SQLiteDatabase,
) {
  const object = await database.getFirstAsync<{
    readonly name: string;
  }>(
    `SELECT name FROM (
       SELECT name FROM sqlite_master
       UNION ALL
       SELECT name FROM sqlite_temp_master
     )
     WHERE name COLLATE NOCASE IN (
       'transaction_operations_v8', 'transaction_operations_v13',
       'transaction_operations_v18', 'transaction_operations_v19',
       'transaction_operations_v36'
     )
     LIMIT 1`,
  );
  if (object) {
    throw new Error("Public transaction migration artifact already exists");
  }
}

async function validateOutboundTargetMemoryPersistence(
  database: SQLiteDatabase,
): Promise<void> {
  const columns = await database.getAllAsync<{
    readonly name: string;
    readonly type: string;
    readonly notnull: number;
    readonly pk: number;
  }>(
    `SELECT name, type, "notnull" AS "notnull", pk
     FROM pragma_table_info('outbound_target_memory')`,
  );
  const expected = [
    ["account_id", "TEXT", 1, 1],
    ["chain_id", "TEXT", 1, 2],
    ["profile", "TEXT", 1, 3],
    ["target_hash", "TEXT", 1, 4],
    ["first_submitted_at", "INTEGER", 1, 0],
    ["last_submitted_at", "INTEGER", 1, 0],
  ] as const;
  if (
    columns.length !== expected.length ||
    expected.some(([name, type, notnull, pk], index) => {
      const column = columns[index];
      return (
        column?.name !== name ||
        column.type.toUpperCase() !== type ||
        column.notnull !== notnull ||
        column.pk !== pk
      );
    }) ||
    (await tableSql(database, "outbound_target_memory")) !==
      normalizeOwnedTableSql(CREATE_OUTBOUND_TARGET_MEMORY_SCHEMA)
  )
    throw new Error(
      "Public outbound target memory schema is missing or corrupt",
    );
  const foreignKeys = await database.getAllAsync<{
    readonly table: string;
    readonly on_delete: string;
  }>(
    'SELECT "table" AS "table", on_delete FROM pragma_foreign_key_list(\'outbound_target_memory\')',
  );
  if (
    !foreignKeys.some(
      (key) => key.table === "accounts" && key.on_delete === "CASCADE",
    ) ||
    !foreignKeys.some(
      (key) => key.table === "chains" && key.on_delete === "CASCADE",
    )
  )
    throw new Error(
      "Public outbound target memory foreign keys are missing or corrupt",
    );
  const plaintext = await database.getFirstAsync<{
    readonly sql: string | null;
  }>(
    "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'outbound_target_memory'",
  );
  if (!plaintext?.sql || /address|recipient/iu.test(plaintext.sql)) {
    throw new Error("Public outbound target memory privacy schema is corrupt");
  }
  const trigger = await database.getFirstAsync<{ readonly name: string }>(
    `SELECT name FROM sqlite_master
     WHERE type = 'trigger' AND tbl_name = 'outbound_target_memory' LIMIT 1`,
  );
  if (trigger)
    throw new Error("Public outbound target memory triggers are not permitted");
  const rows = await database.getAllAsync<{
    readonly account_id: unknown;
    readonly chain_id: unknown;
    readonly profile: unknown;
    readonly target_hash: unknown;
    readonly first_submitted_at: unknown;
    readonly last_submitted_at: unknown;
  }>(
    `SELECT account_id, chain_id, profile, target_hash, first_submitted_at, last_submitted_at
     FROM outbound_target_memory ORDER BY last_submitted_at ASC, target_hash ASC LIMIT 1001`,
  );
  if (rows.length > 1_000)
    throw new Error("Public outbound target memory capacity is corrupt");
  for (const row of rows) {
    if (
      typeof row.account_id !== "string" ||
      !/^local:[0-9a-f]{32}:0x[0-9a-f]{40}$/.test(row.account_id) ||
      typeof row.chain_id !== "string" ||
      !/^eip155:[1-9][0-9]*$/.test(row.chain_id) ||
      (row.profile !== NATIVE_TRANSFER_TRANSACTION_PROFILE &&
        row.profile !== "single-contract-call-type2-v1" &&
        row.profile !== "erc20-transfer-type2-v1") ||
      typeof row.target_hash !== "string" ||
      !/^0x[0-9a-f]{64}$/.test(row.target_hash) ||
      !Number.isSafeInteger(row.first_submitted_at) ||
      !Number.isSafeInteger(row.last_submitted_at) ||
      (row.first_submitted_at as number) <= 0 ||
      (row.last_submitted_at as number) < (row.first_submitted_at as number)
    )
      throw new Error("Public outbound target memory row is corrupt");
  }
}

async function assertNoTransactionOperationTriggers(database: SQLiteDatabase) {
  const trigger = await database.getFirstAsync<{ readonly name: string }>(
    `SELECT name FROM (
       SELECT name, tbl_name FROM sqlite_master WHERE type = 'trigger'
       UNION ALL
       SELECT name, tbl_name FROM sqlite_temp_master WHERE type = 'trigger'
     )
     WHERE tbl_name = 'transaction_operations' COLLATE NOCASE
     LIMIT 1`,
  );
  if (trigger) {
    throw new Error("Public transaction operation triggers are not permitted");
  }
}

type LegacyTransactionOperationRow = Omit<TransactionOperationRow, "profile">;

async function validateLegacyTransactionOperationPersistence(
  database: SQLiteDatabase,
) {
  const columns = await database.getAllAsync<{
    readonly name: string;
    readonly type: string;
    readonly notnull: number;
    readonly pk: number;
  }>(
    `SELECT name, type, "notnull" AS "notnull", pk
     FROM pragma_table_info('transaction_operations')`,
  );
  const expected = [
    ["operation_id", "TEXT", 1, 1],
    ["chain_id", "TEXT", 1, 0],
    ["config_fingerprint", "TEXT", 1, 0],
    ["preflight_fingerprint", "TEXT", 1, 0],
    ["signer_id", "TEXT", 1, 0],
    ["signer_address", "TEXT", 1, 0],
    ["unsigned_transaction", "TEXT", 1, 0],
    ["state", "TEXT", 1, 0],
    ["raw_transaction", "TEXT", 0, 0],
    ["hash", "TEXT", 0, 0],
    ["created_at", "INTEGER", 1, 0],
    ["updated_at", "INTEGER", 1, 0],
  ] as const;
  if (
    columns.length !== expected.length ||
    expected.some(([name, type, notnull, pk], position) => {
      const column = columns[position];
      return (
        column?.name !== name ||
        column.type.toUpperCase() !== type ||
        column.notnull !== notnull ||
        column.pk !== pk
      );
    })
  ) {
    throw new Error(
      "Legacy transaction operation schema is missing or corrupt",
    );
  }
  const sql = await tableSql(database, "transaction_operations");
  if (
    sql !== normalizeOwnedTableSql(CREATE_LEGACY_TRANSACTION_OPERATION_SCHEMA)
  ) {
    throw new Error(
      "Legacy transaction operation constraints are missing or corrupt",
    );
  }
  await assertNoTransactionOperationTriggers(database);
  const rows = await database.getAllAsync<LegacyTransactionOperationRow>(
    `SELECT operation_id, chain_id, config_fingerprint, preflight_fingerprint,
            signer_id, signer_address, unsigned_transaction, state,
            raw_transaction, hash, created_at, updated_at
     FROM transaction_operations ORDER BY operation_id ASC
     LIMIT ${MAX_TRANSACTION_OPERATIONS + 1}`,
  );
  if (rows.length > MAX_TRANSACTION_OPERATIONS) {
    throw new Error("Legacy transaction operation capacity is corrupt");
  }
  for (const row of rows) {
    revalidateTransactionOperation({
      ...row,
      profile: NATIVE_TRANSFER_TRANSACTION_PROFILE,
    });
  }
}

function isCurrentTransactionOperationSchema(
  sql: string,
  schema: string,
): boolean {
  return (
    sql === normalizeOwnedTableSql(schema) ||
    sql ===
      normalizeOwnedTableSql(
        schema.replace(
          "CREATE TABLE transaction_operations",
          'CREATE TABLE "transaction_operations"',
        ),
      )
  );
}

async function validateTransactionOperationPersistence(
  database: SQLiteDatabase,
  schema: string,
) {
  const columns = await database.getAllAsync<{
    readonly name: string;
    readonly type: string;
    readonly notnull: number;
    readonly pk: number;
  }>(
    `SELECT name, type, "notnull" AS "notnull", pk
     FROM pragma_table_info('transaction_operations')`,
  );
  const expected = [
    ["operation_id", "TEXT", 1, 1],
    ["profile", "TEXT", 1, 0],
    ["chain_id", "TEXT", 1, 0],
    ["config_fingerprint", "TEXT", 1, 0],
    ["preflight_fingerprint", "TEXT", 1, 0],
    ["signer_id", "TEXT", 1, 0],
    ["signer_address", "TEXT", 1, 0],
    ["unsigned_transaction", "TEXT", 1, 0],
    ["state", "TEXT", 1, 0],
    ["raw_transaction", "TEXT", 0, 0],
    ["hash", "TEXT", 0, 0],
    ["created_at", "INTEGER", 1, 0],
    ["updated_at", "INTEGER", 1, 0],
    ["rpc_reference", "TEXT", 0, 0],
  ] as const;
  if (
    columns.length !== expected.length ||
    expected.some(([name, type, notnull, pk], position) => {
      const column = columns[position];
      return (
        column?.name !== name ||
        column.type.toUpperCase() !== type ||
        column.notnull !== notnull ||
        column.pk !== pk
      );
    })
  ) {
    throw new Error(
      "Public transaction operation schema is missing or corrupt",
    );
  }

  const sql = await tableSql(database, "transaction_operations");
  if (!isCurrentTransactionOperationSchema(sql, schema)) {
    throw new Error(
      "Public transaction operation constraints are missing or corrupt",
    );
  }

  await assertNoTransactionOperationTriggers(database);
  await requireOutboxSizeWithinBudget(database);

  const rows = await database.getAllAsync<TransactionOperationRow>(
    `SELECT operation_id, profile, chain_id, config_fingerprint, preflight_fingerprint,
            signer_id, signer_address, unsigned_transaction, state,
            raw_transaction, hash,
            created_at, updated_at, rpc_reference
     FROM transaction_operations ORDER BY operation_id ASC
     LIMIT ${MAX_TRANSACTION_OPERATIONS + 1}`,
  );
  if (rows.length > MAX_TRANSACTION_OPERATIONS) {
    throw new Error("Public transaction operation capacity is corrupt");
  }
  const identities = new Set<string>();
  for (const row of rows) {
    const operation = revalidateTransactionOperation(row);
    if (identities.has(operation.operationId)) {
      throw new Error("Duplicate public transaction operation identity");
    }
    identities.add(operation.operationId);
  }
}

async function validatePreEarnTransactionOperationPersistence(
  database: SQLiteDatabase,
): Promise<void> {
  const sql = await tableSql(database, "transaction_operations");
  if (
    sql !==
      normalizeOwnedTableSql(CREATE_PRE_EARN_TRANSACTION_OPERATION_SCHEMA) &&
    sql !== normalizeOwnedTableSql(CREATE_TRANSACTION_OPERATION_SCHEMA) &&
    sql !==
      normalizeOwnedTableSql(
        CREATE_PRE_EARN_TRANSACTION_OPERATION_SCHEMA.replace(
          "CREATE TABLE transaction_operations",
          'CREATE TABLE "transaction_operations"',
        ),
      ) &&
    sql !==
      normalizeOwnedTableSql(
        CREATE_TRANSACTION_OPERATION_SCHEMA.replace(
          "CREATE TABLE transaction_operations",
          'CREATE TABLE "transaction_operations"',
        ),
      )
  ) {
    throw new Error(
      "Historical v21 transaction operation schema is missing or corrupt",
    );
  }
  const rows = await database.getAllAsync<TransactionOperationRow>(
    `SELECT operation_id, profile, chain_id, config_fingerprint, preflight_fingerprint,
            signer_id, signer_address, unsigned_transaction, state, raw_transaction, hash,
            created_at, updated_at FROM transaction_operations LIMIT ${MAX_TRANSACTION_OPERATIONS + 1}`,
  );
  if (rows.length > MAX_TRANSACTION_OPERATIONS)
    throw new Error("Historical v21 transaction operation capacity is corrupt");
  // A table rebuild would otherwise silently discard a hostile/corrupt trigger.
  // Historical profile migrations have the same fail-closed rule.
  await assertNoTransactionOperationTriggers(database);
  for (const row of rows) revalidateTransactionOperation(row);
}

function walletCallTableSchema(name: string): string {
  const start = CREATE_WALLET_CALL_OPERATION_SCHEMA.indexOf(
    `CREATE TABLE ${name}`,
  );
  const end = CREATE_WALLET_CALL_OPERATION_SCHEMA.indexOf(";", start);
  if (start < 0 || end < 0)
    throw new Error("Wallet call schema definition is corrupt");
  return CREATE_WALLET_CALL_OPERATION_SCHEMA.slice(start, end + 1);
}

/**
 * v21 wallet-call associations reference the outbox parent. Preserve them
 * explicitly while widening that parent's CHECK; renaming/dropping the parent
 * while the child exists would otherwise rewrite or cascade the FK.
 */
async function migrateTransactionOperationsToV22(
  database: SQLiteDatabase,
  historicalVersion: number,
) {
  // Validate dependent owned persistence before snapshot/drop.  Recreating a
  // malformed child table would turn corruption into a clean-looking schema.
  // v20 predates ordered receipt-log storage; its own upgrade validator runs
  // immediately after this parent CHECK rebuild. v21 already has the exact
  // current wallet child shape and must fail closed before snapshotting.
  if (historicalVersion >= 21)
    await validateWalletCallOperationPersistence(database);
  if (historicalVersion >= 17)
    await validatePreV23TransactionNotificationPersistence(database);
  const associations =
    historicalVersion >= 20
      ? await database.getAllAsync<{
          readonly topic: string;
          readonly account: string;
          readonly chain_id: string;
          readonly id: string;
          readonly call_index: number;
          readonly operation_id: string;
        }>(
          "SELECT topic, account, chain_id, id, call_index, operation_id FROM wallet_call_bundle_operations ORDER BY topic, account, chain_id, id, call_index",
        )
      : [];
  const reservations =
    historicalVersion >= 17
      ? await database.getAllAsync<{
          readonly operation_id: string;
          readonly hash: string;
          readonly terminal_status: string;
          readonly reserved_at: number;
        }>(
          "SELECT operation_id, hash, terminal_status, reserved_at FROM transaction_notification_reservations ORDER BY operation_id",
        )
      : [];
  if (historicalVersion >= 20)
    await database.execAsync("DROP TABLE wallet_call_bundle_operations;");
  if (historicalVersion >= 17)
    await database.execAsync(
      "DROP TABLE transaction_notification_reservations;",
    );
  await database.execAsync(MIGRATE_TRANSACTION_OPERATIONS_TO_V22);
  if (historicalVersion >= 20) {
    await database.execAsync(
      walletCallTableSchema("wallet_call_bundle_operations"),
    );
  }
  if (historicalVersion >= 17) {
    const reservationStart = CREATE_TRANSACTION_NOTIFICATION_SCHEMA.indexOf(
      "CREATE TABLE transaction_notification_reservations",
    );
    const reservationEnd = CREATE_TRANSACTION_NOTIFICATION_SCHEMA.indexOf(
      ";",
      reservationStart,
    );
    await database.execAsync(
      CREATE_TRANSACTION_NOTIFICATION_SCHEMA.slice(
        reservationStart,
        reservationEnd + 1,
      ),
    );
  }
  for (const association of associations) {
    await database.runAsync(
      `INSERT INTO wallet_call_bundle_operations (topic, account, chain_id, id, call_index, operation_id)
       VALUES ($topic, $account, $chainId, $id, $callIndex, $operationId)`,
      {
        $topic: association.topic,
        $account: association.account,
        $chainId: association.chain_id,
        $id: association.id,
        $callIndex: association.call_index,
        $operationId: association.operation_id,
      },
    );
  }
  for (const reservation of reservations) {
    await database.runAsync(
      "INSERT INTO transaction_notification_reservations (operation_id, hash, terminal_status, reserved_at) VALUES ($operationId, $hash, $status, $reservedAt)",
      {
        $operationId: reservation.operation_id,
        $hash: reservation.hash,
        $status: reservation.terminal_status,
        $reservedAt: reservation.reserved_at,
      },
    );
  }
}

function earnWorkflowTableSchema(
  name: string,
  schema: string = CREATE_EARN_WORKFLOW_OPERATION_SCHEMA,
): string {
  const start = schema.indexOf(`CREATE TABLE ${name}`);
  const end = schema.indexOf(";", start);
  if (start < 0 || end < 0)
    throw new Error("Earn workflow schema definition is corrupt");
  return schema.slice(start, end + 1);
}

/** The dormant workflow tables are strict durable associations, not a cache. */
async function validateEarnWorkflowOperationPersistenceAgainst(
  database: SQLiteDatabase,
  schema: string,
): Promise<void> {
  const expected = new Map<string, readonly string[]>([
    [
      "earn_workflows",
      [
        "workflow_id",
        "account_id",
        "account_address",
        "chain_id",
        "vault_id",
        "variant_id",
        "action",
        "stage",
        "amount_base_units",
        "policy_version",
        "config_fingerprint",
        "state",
        "created_at",
        "updated_at",
      ],
    ],
    [
      "earn_workflow_steps",
      [
        "workflow_id",
        "step_index",
        "profile",
        "preflight_fingerprint",
        "anchor_number",
        "anchor_hash",
        "operation_id",
        "state",
        "receipt_status",
        "receipt_block_number",
        "receipt_block_hash",
        "created_at",
        "updated_at",
      ],
    ],
  ]);
  for (const [name, columns] of expected) {
    const actual = await database.getAllAsync<{ readonly name: string }>(
      `SELECT name FROM pragma_table_info('${name}') ORDER BY cid ASC`,
    );
    if (
      actual.length !== columns.length ||
      actual.some((column, index) => column.name !== columns[index])
    ) {
      throw new Error("Earn workflow persistence schema is missing or corrupt");
    }
    if (
      (await tableSql(database, name)) !==
      normalizeOwnedTableSql(earnWorkflowTableSchema(name, schema))
    ) {
      throw new Error(
        "Earn workflow persistence constraints are missing or corrupt",
      );
    }
  }
  const foreignKeyProblems = await database.getFirstAsync<{
    readonly count: number;
  }>("SELECT count(*) AS count FROM pragma_foreign_key_check");
  if ((foreignKeyProblems?.count ?? 1) !== 0) {
    throw new Error("Earn workflow persistence foreign-key integrity failed");
  }
}

async function validateEarnWorkflowOperationPersistence(
  database: SQLiteDatabase,
): Promise<void> {
  await validateEarnWorkflowOperationPersistenceAgainst(
    database,
    CREATE_EARN_WORKFLOW_OPERATION_SCHEMA,
  );
}

/**
 * Rebuilds the only mutable-check Earn parent while preserving every durable
 * workflow, step, and receipt-only locked-exit relation.  Child tables are
 * intentionally recreated before their parent is dropped: SQLite retargets
 * foreign keys during a parent rename, which is unsafe for this relation.
 */
async function migrateEarnWorkflowOperationsToV27(
  database: SQLiteDatabase,
): Promise<void> {
  try {
    await validateEarnWorkflowOperationPersistenceAgainst(
      database,
      CREATE_EARN_WORKFLOW_OPERATION_SCHEMA_V26,
    );
  } catch (v26Error) {
    // Historical-fixture and interrupted-development databases can already
    // carry the exact current empty/valid relation while their user_version
    // still predates it. Never downgrade/rebuild that known strict superset.
    try {
      await validateEarnWorkflowOperationPersistence(database);
      return;
    } catch {
      throw v26Error;
    }
  }
  const handoffTable = await database.getFirstAsync<{ readonly name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'earn_locked_exit_handoffs'",
  );
  if (handoffTable) await validateEarnLockedExitHandoffPersistence(database);

  const extraObjects = await database.getAllAsync<{
    readonly name: string;
    readonly type: "index" | "trigger";
  }>(
    "SELECT name, type FROM sqlite_master WHERE type IN ('index', 'trigger') AND sql IS NOT NULL AND tbl_name IN ('earn_workflows', 'earn_workflow_steps', 'earn_locked_exit_handoffs') ORDER BY type ASC, name ASC",
  );
  const expectedIndexes = new Set([
    "earn_workflow_steps_recovery",
    ...(handoffTable ? ["earn_locked_exit_handoffs_account"] : []),
  ]);
  if (
    extraObjects.some(
      (object) => object.type !== "index" || !expectedIndexes.has(object.name),
    )
  ) {
    throw new Error(
      "Earn workflow migration cannot discard unknown schema objects",
    );
  }

  type StoredRow = Record<string, string | number | null>;
  const workflowRows = await database.getAllAsync<StoredRow>(
    "SELECT workflow_id, account_id, account_address, chain_id, vault_id, variant_id, action, stage, amount_base_units, policy_version, config_fingerprint, state, created_at, updated_at FROM earn_workflows ORDER BY created_at ASC, workflow_id ASC",
  );
  const stepRows = await database.getAllAsync<StoredRow>(
    "SELECT workflow_id, step_index, profile, preflight_fingerprint, anchor_number, anchor_hash, operation_id, state, receipt_status, receipt_block_number, receipt_block_hash, created_at, updated_at FROM earn_workflow_steps ORDER BY workflow_id ASC, step_index ASC",
  );
  const handoffRows = handoffTable
    ? await database.getAllAsync<StoredRow>(
        "SELECT parent_workflow_id, parent_operation_id, account_id, account_address, vault_id, receipt_transaction_hash, receipt_block_number, receipt_block_hash, child_workflow_id, created_at, updated_at FROM earn_locked_exit_handoffs ORDER BY parent_workflow_id ASC",
      )
    : [];

  if (handoffTable)
    await database.execAsync("DROP TABLE earn_locked_exit_handoffs;");
  await database.execAsync(
    "DROP TABLE earn_workflow_steps; DROP TABLE earn_workflows;\n" +
      CREATE_EARN_WORKFLOW_OPERATION_SCHEMA,
  );
  for (const row of workflowRows) {
    await database.runAsync(
      "INSERT INTO earn_workflows (workflow_id, account_id, account_address, chain_id, vault_id, variant_id, action, stage, amount_base_units, policy_version, config_fingerprint, state, created_at, updated_at) VALUES ($workflowId, $accountId, $accountAddress, $chainId, $vaultId, $variantId, $action, $stage, $amount, $policyVersion, $configFingerprint, $state, $createdAt, $updatedAt)",
      {
        $workflowId: row.workflow_id,
        $accountId: row.account_id,
        $accountAddress: row.account_address,
        $chainId: row.chain_id,
        $vaultId: row.vault_id,
        $variantId: row.variant_id,
        $action: row.action,
        $stage: row.stage,
        $amount: row.amount_base_units,
        $policyVersion: row.policy_version,
        $configFingerprint: row.config_fingerprint,
        $state: row.state,
        $createdAt: row.created_at,
        $updatedAt: row.updated_at,
      } as SQLiteBindParams,
    );
  }
  for (const row of stepRows) {
    await database.runAsync(
      "INSERT INTO earn_workflow_steps (workflow_id, step_index, profile, preflight_fingerprint, anchor_number, anchor_hash, operation_id, state, receipt_status, receipt_block_number, receipt_block_hash, created_at, updated_at) VALUES ($workflowId, $stepIndex, $profile, $preflightFingerprint, $anchorNumber, $anchorHash, $operationId, $state, $receiptStatus, $receiptBlockNumber, $receiptBlockHash, $createdAt, $updatedAt)",
      {
        $workflowId: row.workflow_id,
        $stepIndex: row.step_index,
        $profile: row.profile,
        $preflightFingerprint: row.preflight_fingerprint,
        $anchorNumber: row.anchor_number,
        $anchorHash: row.anchor_hash,
        $operationId: row.operation_id,
        $state: row.state,
        $receiptStatus: row.receipt_status,
        $receiptBlockNumber: row.receipt_block_number,
        $receiptBlockHash: row.receipt_block_hash,
        $createdAt: row.created_at,
        $updatedAt: row.updated_at,
      } as SQLiteBindParams,
    );
  }
  if (handoffTable) {
    await database.execAsync(CREATE_EARN_LOCKED_EXIT_HANDOFF_SCHEMA);
    for (const row of handoffRows) {
      await database.runAsync(
        "INSERT INTO earn_locked_exit_handoffs (parent_workflow_id, parent_operation_id, account_id, account_address, vault_id, receipt_transaction_hash, receipt_block_number, receipt_block_hash, child_workflow_id, created_at, updated_at) VALUES ($parentWorkflowId, $parentOperationId, $accountId, $accountAddress, $vaultId, $receiptTransactionHash, $receiptBlockNumber, $receiptBlockHash, $childWorkflowId, $createdAt, $updatedAt)",
        {
          $parentWorkflowId: row.parent_workflow_id,
          $parentOperationId: row.parent_operation_id,
          $accountId: row.account_id,
          $accountAddress: row.account_address,
          $vaultId: row.vault_id,
          $receiptTransactionHash: row.receipt_transaction_hash,
          $receiptBlockNumber: row.receipt_block_number,
          $receiptBlockHash: row.receipt_block_hash,
          $childWorkflowId: row.child_workflow_id,
          $createdAt: row.created_at,
          $updatedAt: row.updated_at,
        } as SQLiteBindParams,
      );
    }
  }
}

function earnLockedExitHandoffTableSchema(): string {
  const start = CREATE_EARN_LOCKED_EXIT_HANDOFF_SCHEMA.indexOf(
    "CREATE TABLE earn_locked_exit_handoffs",
  );
  const end = CREATE_EARN_LOCKED_EXIT_HANDOFF_SCHEMA.indexOf(";", start);
  if (start < 0 || end < 0)
    throw new Error("Earn locked-exit schema definition is corrupt");
  return CREATE_EARN_LOCKED_EXIT_HANDOFF_SCHEMA.slice(start, end + 1);
}

/** Receipt correlation is durable proof, never a persisted quote or intent. */
async function validateEarnLockedExitHandoffPersistence(
  database: SQLiteDatabase,
): Promise<void> {
  const columns = await database.getAllAsync<{ readonly name: string }>(
    "SELECT name FROM pragma_table_info('earn_locked_exit_handoffs') ORDER BY cid ASC",
  );
  const expected = [
    "parent_workflow_id",
    "parent_operation_id",
    "account_id",
    "account_address",
    "vault_id",
    "receipt_transaction_hash",
    "receipt_block_number",
    "receipt_block_hash",
    "child_workflow_id",
    "created_at",
    "updated_at",
  ];
  if (
    columns.length !== expected.length ||
    columns.some((column, index) => column.name !== expected[index])
  ) {
    throw new Error("Earn locked-exit handoff schema is missing or corrupt");
  }
  if (
    (await tableSql(database, "earn_locked_exit_handoffs")) !==
    normalizeOwnedTableSql(earnLockedExitHandoffTableSchema())
  ) {
    throw new Error(
      "Earn locked-exit handoff constraints are missing or corrupt",
    );
  }
  const foreignKeyProblems = await database.getFirstAsync<{
    readonly count: number;
  }>("SELECT count(*) AS count FROM pragma_foreign_key_check");
  if ((foreignKeyProblems?.count ?? 1) !== 0) {
    throw new Error("Earn locked-exit handoff foreign-key integrity failed");
  }
}

/** Older claimed schemas may carry only an empty interrupted-development table. */
async function removeEmptyFutureEarnLockedExitHandoffArtifacts(
  database: SQLiteDatabase,
): Promise<void> {
  const table = await database.getFirstAsync<{ readonly name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'earn_locked_exit_handoffs'",
  );
  if (!table) return;
  const count = await database.getFirstAsync<{ readonly count: number }>(
    "SELECT count(*) AS count FROM earn_locked_exit_handoffs",
  );
  if ((count?.count ?? -1) !== 0) {
    throw new Error(
      "Pre-v24 public database contains locked-exit handoff state",
    );
  }
  await database.execAsync("DROP TABLE earn_locked_exit_handoffs;");
}

function activityDiscoveryObjectSql(
  name: string,
  type: "table" | "index",
): string {
  const marker = `${type === "table" ? "CREATE TABLE" : "CREATE INDEX"} ${name}${
    type === "table" ? " (" : "\n"
  }`;
  const start = CREATE_ACTIVITY_DISCOVERY_SCHEMA.indexOf(marker);
  const end = CREATE_ACTIVITY_DISCOVERY_SCHEMA.indexOf(";", start);
  if (start < 0 || end < 0)
    throw new Error("Activity discovery schema definition is corrupt");
  return CREATE_ACTIVITY_DISCOVERY_SCHEMA.slice(start, end + 1);
}

/** Validate owned Activity projections exactly; they are public local metadata. */
async function validateActivityDiscoveryPersistence(
  database: SQLiteDatabase,
): Promise<void> {
  const expected = new Map<string, readonly string[]>([
    [
      "wallet_connect_request_events",
      [
        "event_id",
        "account_id",
        "account_address",
        "chain_id",
        "method_class",
        "outcome",
        "occurred_at",
      ],
    ],
    [
      "incoming_erc20_activity_cursors",
      [
        "account_id",
        "account_address",
        "chain_id",
        "config_fingerprint",
        "next_block_number",
        "updated_at",
      ],
    ],
    [
      "incoming_erc20_activity",
      [
        "activity_id",
        "account_id",
        "account_address",
        "chain_id",
        "config_fingerprint",
        "contract_address_key",
        "contract_address",
        "amount_base_units",
        "transaction_hash",
        "log_index",
        "block_number",
        "block_hash",
        "observed_at",
      ],
    ],
  ]);
  for (const [name, columns] of expected) {
    const actual = await database.getAllAsync<{ readonly name: string }>(
      `SELECT name FROM pragma_table_info('${name}') ORDER BY cid ASC`,
    );
    const actualSql = await tableSql(database, name);
    const expectedSql = normalizeOwnedTableSql(
      activityDiscoveryObjectSql(name, "table"),
    );
    if (
      actual.length !== columns.length ||
      actual.some((column, index) => column.name !== columns[index]) ||
      actualSql !== expectedSql
    ) {
      throw new Error(
        "Activity discovery persistence schema is missing or corrupt",
      );
    }
    const trigger = await database.getFirstAsync<{ readonly name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = $name LIMIT 1",
      { $name: name },
    );
    if (trigger)
      throw new Error(
        "Activity discovery persistence triggers are not permitted",
      );
  }
  for (const name of [
    "wallet_connect_request_events_timeline",
    "incoming_erc20_activity_timeline",
  ]) {
    const index = await database.getFirstAsync<{ readonly sql: string | null }>(
      "SELECT sql FROM sqlite_master WHERE type = 'index' AND name = $name",
      { $name: name },
    );
    if (
      !index?.sql ||
      normalizeOwnedTableSql(index.sql) !==
        normalizeOwnedTableSql(activityDiscoveryObjectSql(name, "index"))
    ) {
      throw new Error(
        "Activity discovery persistence index is missing or corrupt",
      );
    }
  }
  for (const name of [
    "wallet_connect_request_events",
    "incoming_erc20_activity_cursors",
    "incoming_erc20_activity",
  ]) {
    const keys = await database.getAllAsync<{
      readonly table: string;
      readonly from: string;
      readonly to: string;
      readonly on_delete: string;
    }>(
      `SELECT "table" AS "table", "from" AS "from", "to" AS "to", on_delete
       FROM pragma_foreign_key_list('${name}') ORDER BY "from" ASC`,
    );
    if (
      keys.length !== 2 ||
      !keys.some(
        (key) =>
          key.table === "accounts" &&
          key.from === "account_id" &&
          key.to === "id" &&
          key.on_delete === "CASCADE",
      ) ||
      !keys.some(
        (key) =>
          key.table === "chains" &&
          key.from === "chain_id" &&
          key.to === "id" &&
          key.on_delete === "CASCADE",
      )
    ) {
      throw new Error(
        "Activity discovery persistence foreign keys are corrupt",
      );
    }
  }
  const foreignKeyProblems = await database.getFirstAsync<{
    readonly count: number;
  }>("SELECT count(*) AS count FROM pragma_foreign_key_check");
  if ((foreignKeyProblems?.count ?? 1) !== 0) {
    throw new Error(
      "Activity discovery persistence foreign-key integrity failed",
    );
  }
}

/** Historical versions may contain only empty unfinished v25 tables. */
async function removeEmptyFutureActivityDiscoveryArtifacts(
  database: SQLiteDatabase,
): Promise<void> {
  const names = [
    "wallet_connect_request_events",
    "wallet_connect_request_events_timeline",
    "incoming_erc20_activity_cursors",
    "incoming_erc20_activity",
    "incoming_erc20_activity_timeline",
  ];
  const objects = await database.getAllAsync<{
    readonly name: string;
    readonly type: string;
  }>(
    `SELECT name, type FROM sqlite_master WHERE name IN (
      'wallet_connect_request_events', 'wallet_connect_request_events_timeline',
      'incoming_erc20_activity_cursors', 'incoming_erc20_activity',
      'incoming_erc20_activity_timeline'
    )`,
  );
  if (objects.length === 0) return;
  for (const table of [
    "wallet_connect_request_events",
    "incoming_erc20_activity_cursors",
    "incoming_erc20_activity",
  ]) {
    const existing = objects.some((object) => object.name === table);
    if (!existing) continue;
    const row = await database.getFirstAsync<{ readonly count: number }>(
      `SELECT count(*) AS count FROM ${table}`,
    );
    if ((row?.count ?? -1) !== 0) {
      throw new Error(
        "Pre-v25 public database contains Activity discovery state",
      );
    }
  }
  // Drop only known objects after confirming tables hold no state. SQL names are
  // literals, not input, and owned indexes disappear with their table as well.
  await database.execAsync(
    `DROP TABLE IF EXISTS wallet_connect_request_events;
     DROP TABLE IF EXISTS incoming_erc20_activity_cursors;
     DROP TABLE IF EXISTS incoming_erc20_activity;`,
  );
  void names;
}

const CREATE_PHASE_ONE_PERSISTENCE_SCHEMA = [
  CREATE_SESSION_GUARDRAILS_SCHEMA,
  CREATE_WALLETCONNECT_SAFE_PERMISSIONS_TABLE_SCHEMA,
  CREATE_WALLETCONNECT_SAFE_PERMISSIONS_EXPIRY_INDEX_SCHEMA,
  CREATE_SWEEP_OPERATION_SCHEMA,
  TRANSACTION_REPLACEMENT_SCHEMA_SQL,
].join("\n");

type OwnedColumn = readonly [
  name: string,
  type: "TEXT" | "INTEGER",
  notnull: 0 | 1,
  pk: number,
];

type OwnedForeignKey = Readonly<{
  readonly table: string;
  readonly from: string;
  readonly to: string;
  readonly onDelete: "CASCADE" | "RESTRICT" | "SET NULL" | "NO ACTION";
}>;

const SESSION_GUARDRAIL_COLUMNS: readonly OwnedColumn[] = [
  ["session_scope", "TEXT", 1, 1],
  ["account", "TEXT", 1, 2],
  ["chain_id", "TEXT", 1, 3],
  ["policy_version", "INTEGER", 1, 0],
  ["mode", "TEXT", 1, 0],
  ["targets_json", "TEXT", 0, 0],
  ["spenders_json", "TEXT", 0, 0],
  ["native_value_ceiling", "TEXT", 0, 0],
  ["token_ceilings_json", "TEXT", 0, 0],
  ["expires_at", "INTEGER", 0, 0],
  ["created_at", "INTEGER", 1, 0],
  ["updated_at", "INTEGER", 1, 0],
  ["revision", "INTEGER", 1, 0],
];

const WALLETCONNECT_SAFE_PERMISSION_COLUMNS: readonly OwnedColumn[] = [
  ["session_scope", "TEXT", 1, 1],
  ["account", "TEXT", 1, 2],
  ["grant_version", "INTEGER", 1, 0],
  ["chains_json", "TEXT", 1, 0],
  ["methods_json", "TEXT", 1, 0],
  ["expires_at", "INTEGER", 1, 0],
  ["granted_at", "INTEGER", 1, 0],
];

const SWEEP_OPERATION_COLUMNS: readonly OwnedColumn[] = [
  ["sweep_id", "TEXT", 1, 1],
  ["account", "TEXT", 1, 0],
  ["chain_id", "TEXT", 1, 0],
  ["recipient", "TEXT", 1, 0],
  ["call_count", "INTEGER", 1, 0],
  ["evidence_fingerprint", "TEXT", 1, 0],
  ["evidence_json", "TEXT", 1, 0],
  ["config_fingerprint", "TEXT", 1, 0],
  ["created_at", "INTEGER", 1, 0],
  ["updated_at", "INTEGER", 1, 0],
  ["expires_at", "INTEGER", 1, 0],
];

const SWEEP_OPERATION_CALL_COLUMNS: readonly OwnedColumn[] = [
  ["sweep_id", "TEXT", 1, 1],
  ["call_index", "INTEGER", 1, 2],
  ["call_fingerprint", "TEXT", 1, 0],
  ["transaction_operation_id", "TEXT", 1, 0],
  ["receipt_transaction_hash", "TEXT", 0, 0],
  ["receipt_status", "TEXT", 0, 0],
  ["receipt_block_number", "TEXT", 0, 0],
  ["receipt_block_hash", "TEXT", 0, 0],
  ["created_at", "INTEGER", 1, 0],
  ["updated_at", "INTEGER", 1, 0],
];

const TRANSACTION_REPLACEMENT_LINEAGE_COLUMNS: readonly OwnedColumn[] = [
  ["lineage_id", "TEXT", 1, 1],
  ["original_operation_id", "TEXT", 1, 0],
  ["original_hash", "TEXT", 1, 0],
  ["chain_id", "TEXT", 1, 0],
  ["signer_address", "TEXT", 1, 0],
  ["signer_account_id", "TEXT", 1, 0],
  ["config_fingerprint", "TEXT", 1, 0],
  ["original_unsigned_transaction", "TEXT", 1, 0],
  ["original_raw_transaction", "TEXT", 1, 0],
  ["original_envelope_fingerprint", "TEXT", 1, 0],
  ["created_at", "INTEGER", 1, 0],
];

const TRANSACTION_REPLACEMENT_ATTEMPT_COLUMNS: readonly OwnedColumn[] = [
  ["attempt_id", "TEXT", 1, 1],
  ["lineage_id", "TEXT", 1, 0],
  ["replacement_kind", "TEXT", 1, 0],
  ["state", "TEXT", 1, 0],
  ["config_fingerprint", "TEXT", 1, 0],
  ["preflight_fingerprint", "TEXT", 1, 0],
  ["observed_at", "INTEGER", 1, 0],
  ["expires_at", "INTEGER", 1, 0],
  ["candidate_fingerprints_json", "TEXT", 1, 0],
  ["candidate_unsigned_transactions_json", "TEXT", 1, 0],
  ["market_max_base_fee_per_gas", "TEXT", 1, 0],
  ["market_max_priority_fee_per_gas", "TEXT", 1, 0],
  ["replacement_unsigned_transaction", "TEXT", 1, 0],
  ["replacement_envelope_fingerprint", "TEXT", 1, 0],
  ["raw_transaction", "TEXT", 0, 0],
  ["hash", "TEXT", 0, 0],
  ["submission_started_at", "INTEGER", 0, 0],
  ["submission_uncertain_at", "INTEGER", 0, 0],
  ["submission_retry_count", "INTEGER", 1, 0],
  ["submitted_at", "INTEGER", 0, 0],
  ["receipt_transaction_hash", "TEXT", 0, 0],
  ["receipt_block_hash", "TEXT", 0, 0],
  ["receipt_block_number", "TEXT", 0, 0],
  ["receipt_status", "INTEGER", 0, 0],
  ["created_at", "INTEGER", 1, 0],
  ["updated_at", "INTEGER", 1, 0],
];

function phaseOneObjectSql(
  schema: string,
  name: string,
  type: "table" | "index",
): string {
  const markers =
    type === "table"
      ? [`CREATE TABLE ${name}`]
      : [`CREATE INDEX ${name}`, `CREATE UNIQUE INDEX ${name}`];
  const start =
    markers
      .map((marker) => schema.indexOf(marker))
      .find((candidate) => candidate >= 0) ?? -1;
  const end = schema.indexOf(";", start);
  if (start < 0 || end < 0) {
    throw new Error("Phase-1 persistence schema definition is corrupt");
  }
  return schema.slice(start, end + 1);
}

async function validateExactOwnedColumns(
  database: SQLiteDatabase,
  table: string,
  expected: readonly OwnedColumn[],
): Promise<void> {
  const actual = await database.getAllAsync<{
    readonly name: string;
    readonly type: string;
    readonly notnull: number;
    readonly pk: number;
  }>(
    `SELECT name, type, "notnull" AS "notnull", pk
       FROM pragma_table_info('${table}') ORDER BY cid ASC`,
  );
  if (
    actual.length !== expected.length ||
    expected.some(([name, type, notnull, pk], index) => {
      const column = actual[index];
      return (
        column?.name !== name ||
        column.type.toUpperCase() !== type ||
        column.notnull !== notnull ||
        column.pk !== pk
      );
    })
  ) {
    throw new Error("Phase-1 persistence columns are missing or corrupt");
  }
}

async function validateExactOwnedForeignKeys(
  database: SQLiteDatabase,
  table: string,
  expected: readonly OwnedForeignKey[],
): Promise<void> {
  const actual = await database.getAllAsync<{
    readonly table: string;
    readonly from: string;
    readonly to: string;
    readonly on_delete: string;
  }>(
    `SELECT "table" AS "table", "from" AS "from", "to" AS "to", on_delete
       FROM pragma_foreign_key_list('${table}')
       ORDER BY "table" ASC, "from" ASC, "to" ASC, on_delete ASC`,
  );
  const normalizedExpected = [...expected].sort(
    (left, right) =>
      left.table.localeCompare(right.table) ||
      left.from.localeCompare(right.from) ||
      left.to.localeCompare(right.to) ||
      left.onDelete.localeCompare(right.onDelete),
  );
  if (
    actual.length !== normalizedExpected.length ||
    normalizedExpected.some((foreignKey, index) => {
      const candidate = actual[index];
      return (
        candidate?.table !== foreignKey.table ||
        candidate.from !== foreignKey.from ||
        candidate.to !== foreignKey.to ||
        candidate.on_delete.toUpperCase() !== foreignKey.onDelete
      );
    })
  ) {
    throw new Error("Phase-1 persistence foreign keys are missing or corrupt");
  }
}

async function validateExactPhaseOneTable(
  database: SQLiteDatabase,
  input: Readonly<{
    readonly name: string;
    readonly schema: string;
    readonly columns: readonly OwnedColumn[];
    readonly foreignKeys: readonly OwnedForeignKey[];
  }>,
): Promise<void> {
  await validateExactOwnedColumns(database, input.name, input.columns);
  if (
    (await tableSql(database, input.name)) !==
    normalizeOwnedTableSql(phaseOneObjectSql(input.schema, input.name, "table"))
  ) {
    throw new Error("Phase-1 persistence constraints are missing or corrupt");
  }
  await validateExactOwnedForeignKeys(database, input.name, input.foreignKeys);
}

async function validateExactPhaseOneIndexes(
  database: SQLiteDatabase,
): Promise<void> {
  const actual = await database.getAllAsync<{
    readonly name: string;
    readonly tbl_name: string;
    readonly sql: string | null;
  }>(
    `SELECT name, tbl_name, sql FROM sqlite_master
      WHERE type = 'index' AND tbl_name IN (
        'session_guardrails', 'walletconnect_session_permissions',
        'sweep_operations', 'sweep_operation_calls',
        'transaction_replacement_lineages', 'transaction_replacement_attempts'
      ) AND sql IS NOT NULL
      ORDER BY name ASC`,
  );
  const expected = [
    {
      name: "sweep_operation_calls_recovery",
      table: "sweep_operation_calls",
      sql: phaseOneObjectSql(
        CREATE_SWEEP_OPERATION_SCHEMA,
        "sweep_operation_calls_recovery",
        "index",
      ),
    },
    {
      name: "transaction_replacement_attempts_one_active_lineage",
      table: "transaction_replacement_attempts",
      sql: phaseOneObjectSql(
        TRANSACTION_REPLACEMENT_SCHEMA_SQL,
        "transaction_replacement_attempts_one_active_lineage",
        "index",
      ),
    },
    {
      name: "transaction_replacement_attempts_recovery",
      table: "transaction_replacement_attempts",
      sql: phaseOneObjectSql(
        TRANSACTION_REPLACEMENT_SCHEMA_SQL,
        "transaction_replacement_attempts_recovery",
        "index",
      ),
    },
    {
      name: "walletconnect_session_permissions_expires_at",
      table: "walletconnect_session_permissions",
      sql: CREATE_WALLETCONNECT_SAFE_PERMISSIONS_EXPIRY_INDEX_SCHEMA,
    },
  ].sort((left, right) => left.name.localeCompare(right.name));
  if (
    actual.length !== expected.length ||
    expected.some((index, position) => {
      const candidate = actual[position];
      return (
        candidate?.name !== index.name ||
        candidate.tbl_name !== index.table ||
        candidate.sql === null ||
        normalizeOwnedTableSql(candidate.sql) !==
          normalizeOwnedTableSql(index.sql)
      );
    })
  ) {
    throw new Error("Phase-1 persistence indexes are missing or corrupt");
  }
}

async function assertNoPhaseOnePersistenceTriggers(
  database: SQLiteDatabase,
): Promise<void> {
  const trigger = await database.getFirstAsync<{ readonly name: string }>(
    `SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name IN (
       'session_guardrails', 'walletconnect_session_permissions',
       'sweep_operations', 'sweep_operation_calls',
       'transaction_replacement_lineages', 'transaction_replacement_attempts'
     ) LIMIT 1`,
  );
  if (trigger) {
    throw new Error("Phase-1 persistence triggers are not permitted");
  }
}

async function validateWalletConnectSafePermissionPersistence(
  database: SQLiteDatabase,
): Promise<void> {
  const rows = await database.getAllAsync<unknown>(
    `SELECT session_scope, account, grant_version, chains_json, methods_json,
            expires_at, granted_at
       FROM walletconnect_session_permissions
      ORDER BY session_scope ASC, account ASC
      LIMIT ${MAX_WALLETCONNECT_SAFE_PERMISSION_GRANTS + 1}`,
  );
  if (rows.length > MAX_WALLETCONNECT_SAFE_PERMISSION_GRANTS) {
    throw new Error("WalletConnect safe permission capacity is corrupt");
  }
  const principals = new Set<string>();
  for (const row of rows) {
    const stored = decodeWalletConnectSafePermissionRow(row);
    const principal = `${stored.grant.sessionScope}:${stored.grant.account}`;
    if (principals.has(principal)) {
      throw new Error("WalletConnect safe permission identity is corrupt");
    }
    principals.add(principal);
  }
}

async function validatePhaseOnePersistence(
  database: SQLiteDatabase,
): Promise<void> {
  if (
    SESSION_GUARDRAIL_SCHEMA_COLUMNS.length !==
      SESSION_GUARDRAIL_COLUMNS.length ||
    SESSION_GUARDRAIL_SCHEMA_COLUMNS.some(
      (name, index) => name !== SESSION_GUARDRAIL_COLUMNS[index]?.[0],
    ) ||
    WALLETCONNECT_SAFE_PERMISSION_SCHEMA_COLUMNS.length !==
      WALLETCONNECT_SAFE_PERMISSION_COLUMNS.length ||
    WALLETCONNECT_SAFE_PERMISSION_SCHEMA_COLUMNS.some(
      (name, index) =>
        name !== WALLETCONNECT_SAFE_PERMISSION_COLUMNS[index]?.[0],
    )
  ) {
    throw new Error("Phase-1 persistence validator contract is corrupt");
  }
  await validateExactPhaseOneTable(database, {
    name: "session_guardrails",
    schema: CREATE_SESSION_GUARDRAILS_SCHEMA,
    columns: SESSION_GUARDRAIL_COLUMNS,
    foreignKeys: [],
  });
  await validateExactPhaseOneTable(database, {
    name: "walletconnect_session_permissions",
    schema: CREATE_WALLETCONNECT_SAFE_PERMISSIONS_TABLE_SCHEMA,
    columns: WALLETCONNECT_SAFE_PERMISSION_COLUMNS,
    foreignKeys: [],
  });
  await validateExactPhaseOneTable(database, {
    name: "sweep_operations",
    schema: CREATE_SWEEP_OPERATION_SCHEMA,
    columns: SWEEP_OPERATION_COLUMNS,
    foreignKeys: [],
  });
  await validateExactPhaseOneTable(database, {
    name: "sweep_operation_calls",
    schema: CREATE_SWEEP_OPERATION_SCHEMA,
    columns: SWEEP_OPERATION_CALL_COLUMNS,
    foreignKeys: [
      {
        table: "sweep_operations",
        from: "sweep_id",
        to: "sweep_id",
        onDelete: "RESTRICT",
      },
      {
        table: "transaction_operations",
        from: "transaction_operation_id",
        to: "operation_id",
        onDelete: "RESTRICT",
      },
    ],
  });
  if (
    MAX_TRANSACTION_REPLACEMENT_LINEAGES !== 64 ||
    MAX_TRANSACTION_REPLACEMENT_ATTEMPTS_PER_LINEAGE !== 4
  ) {
    throw new Error("Phase-1 transaction replacement capacity is corrupt");
  }
  await validateExactPhaseOneTable(database, {
    name: "transaction_replacement_lineages",
    schema: TRANSACTION_REPLACEMENT_SCHEMA_SQL,
    columns: TRANSACTION_REPLACEMENT_LINEAGE_COLUMNS,
    foreignKeys: [
      {
        table: "transaction_operations",
        from: "original_operation_id",
        to: "operation_id",
        onDelete: "RESTRICT",
      },
    ],
  });
  await validateExactPhaseOneTable(database, {
    name: "transaction_replacement_attempts",
    schema: TRANSACTION_REPLACEMENT_SCHEMA_SQL,
    columns: TRANSACTION_REPLACEMENT_ATTEMPT_COLUMNS,
    foreignKeys: [
      {
        table: "transaction_replacement_lineages",
        from: "lineage_id",
        to: "lineage_id",
        onDelete: "RESTRICT",
      },
    ],
  });
  await validateExactPhaseOneIndexes(database);
  await assertNoPhaseOnePersistenceTriggers(database);
  await listSessionGuardrailsInTransaction(database);
  await validateWalletConnectSafePermissionPersistence(database);
  await validateSweepOperationsInTransaction(database);
  await validateTransactionReplacementPersistenceInTransaction(database);
  const foreignKeyProblems = await database.getFirstAsync<{
    readonly count: number;
  }>("SELECT count(*) AS count FROM pragma_foreign_key_check");
  if ((foreignKeyProblems?.count ?? 1) !== 0) {
    throw new Error("Phase-1 persistence foreign-key integrity failed");
  }
}

/** v25 and older databases must not carry claimed or substitute v26 state. */
async function rejectPreexistingPhaseOnePersistence(
  database: SQLiteDatabase,
): Promise<void> {
  const object = await database.getFirstAsync<{ readonly name: string }>(
    `SELECT name FROM sqlite_master WHERE
       (type IN ('table', 'index') AND name IN (
         'session_guardrails', 'walletconnect_session_permissions',
         'walletconnect_session_permissions_expires_at', 'sweep_operations',
         'sweep_operation_calls', 'sweep_operation_calls_recovery',
         'transaction_replacement_lineages', 'transaction_replacement_attempts',
         'transaction_replacement_attempts_one_active_lineage',
         'transaction_replacement_attempts_recovery'
       )) OR
       (type = 'trigger' AND tbl_name IN (
         'session_guardrails', 'walletconnect_session_permissions',
         'sweep_operations', 'sweep_operation_calls',
         'transaction_replacement_lineages', 'transaction_replacement_attempts'
       ))
     LIMIT 1`,
  );
  if (object) {
    throw new Error("Pre-v26 public database contains Phase-1 persistence");
  }
}

/**
 * Old-version fixtures must never carry wallet-call state. We tolerate only empty,
 * empty future artifacts so interrupted developer fixtures can be rebuilt
 * through their claimed migration path; any rows fail closed and the rebuilt
 * v20 schema is validated normally before commit.
 */
async function removeEmptyFutureWalletCallArtifacts(database: SQLiteDatabase) {
  const objects = await database.getAllAsync<{ readonly name: string }>(
    `SELECT name FROM sqlite_master WHERE name IN (
     'wallet_call_bundles', 'wallet_call_bundle_operations', 'wallet_call_receipts'
       , 'wallet_call_receipt_logs', 'wallet_call_receipt_log_topics'
     )`,
  );
  if (objects.length === 0) return;
  if (objects.length !== 3 && objects.length !== 5) {
    throw new Error(
      "Pre-v20 public database contains partial wallet-call state",
    );
  }
  const hasLogTables = objects.length === 5;
  const counts = await database.getFirstAsync<{ readonly count: number }>(`
    SELECT (SELECT count(*) FROM wallet_call_bundles) +
           (SELECT count(*) FROM wallet_call_bundle_operations) +
           (SELECT count(*) FROM wallet_call_receipts)
           ${hasLogTables ? "+ (SELECT count(*) FROM wallet_call_receipt_logs) + (SELECT count(*) FROM wallet_call_receipt_log_topics)" : ""}
           AS count
  `);
  if (counts?.count !== 0)
    throw new Error("Pre-v20 public database contains wallet-call state");
  await database.execAsync(
    `${
      hasLogTables
        ? "DROP TABLE wallet_call_receipt_log_topics; DROP TABLE wallet_call_receipt_logs;"
        : ""
    } DROP TABLE wallet_call_receipts; DROP TABLE wallet_call_bundle_operations; DROP TABLE wallet_call_bundles;`,
  );
}

async function removeEmptyFutureEarnWorkflowArtifacts(
  database: SQLiteDatabase,
) {
  const tables = await database.getAllAsync<{ readonly name: string }>(
    `SELECT name FROM sqlite_master WHERE type = 'table'
     AND name IN ('earn_workflows', 'earn_workflow_steps') ORDER BY name ASC`,
  );
  if (tables.length === 0) return;
  for (const table of tables) {
    const row = await database.getFirstAsync<{ readonly count: number }>(
      `SELECT count(*) AS count FROM ${table.name}`,
    );
    if ((row?.count ?? -1) !== 0)
      throw new Error(
        "Pre-v22 public database contains nonempty Earn workflow state",
      );
  }
  // Children first; this tolerates only empty interrupted-development artifacts.
  await database.execAsync(
    "DROP TABLE IF EXISTS earn_workflow_steps; DROP TABLE IF EXISTS earn_workflows;",
  );
}

async function validateWalletCallOperationPersistence(
  database: SQLiteDatabase,
) {
  const tables = [
    [
      "wallet_call_bundles",
      [
        ["topic", "TEXT", 1, 1],
        ["account", "TEXT", 1, 2],
        ["chain_id", "TEXT", 1, 3],
        ["id", "TEXT", 1, 4],
        ["authority_expires_at", "INTEGER", 1, 0],
        ["call_count", "INTEGER", 1, 0],
        ["status", "INTEGER", 1, 0],
        ["created_at", "INTEGER", 1, 0],
        ["updated_at", "INTEGER", 1, 0],
        ["expires_at", "INTEGER", 1, 0],
      ],
    ],
    [
      "wallet_call_bundle_operations",
      [
        ["topic", "TEXT", 1, 1],
        ["account", "TEXT", 1, 2],
        ["chain_id", "TEXT", 1, 3],
        ["id", "TEXT", 1, 4],
        ["call_index", "INTEGER", 1, 5],
        ["operation_id", "TEXT", 1, 0],
      ],
    ],
    [
      "wallet_call_receipts",
      [
        ["topic", "TEXT", 1, 1],
        ["account", "TEXT", 1, 2],
        ["chain_id", "TEXT", 1, 3],
        ["id", "TEXT", 1, 4],
        ["receipt_index", "INTEGER", 1, 5],
        ["status", "TEXT", 1, 0],
        ["block_hash", "TEXT", 1, 0],
        ["block_number", "TEXT", 1, 0],
        ["gas_used", "TEXT", 1, 0],
        ["transaction_hash", "TEXT", 1, 0],
      ],
    ],
    [
      "wallet_call_receipt_logs",
      [
        ["topic", "TEXT", 1, 1],
        ["account", "TEXT", 1, 2],
        ["chain_id", "TEXT", 1, 3],
        ["id", "TEXT", 1, 4],
        ["receipt_index", "INTEGER", 1, 5],
        ["log_index", "INTEGER", 1, 6],
        ["address", "TEXT", 1, 0],
        ["data", "TEXT", 1, 0],
      ],
    ],
    [
      "wallet_call_receipt_log_topics",
      [
        ["topic", "TEXT", 1, 1],
        ["account", "TEXT", 1, 2],
        ["chain_id", "TEXT", 1, 3],
        ["id", "TEXT", 1, 4],
        ["receipt_index", "INTEGER", 1, 5],
        ["log_index", "INTEGER", 1, 6],
        ["topic_index", "INTEGER", 1, 7],
        ["topic_value", "TEXT", 1, 0],
      ],
    ],
  ] as const;
  for (const [name, expected] of tables) {
    const columns = await database.getAllAsync<{
      readonly name: string;
      readonly type: string;
      readonly notnull: number;
      readonly pk: number;
    }>(
      `SELECT name, type, "notnull" AS "notnull", pk FROM pragma_table_info('${name}')`,
    );
    if (
      columns.length !== expected.length ||
      expected.some(([columnName, type, notnull, pk], index) => {
        const column = columns[index];
        return (
          column?.name !== columnName ||
          column.type.toUpperCase() !== type ||
          column.notnull !== notnull ||
          column.pk !== pk
        );
      }) ||
      (await tableSql(database, name)) !==
        normalizeOwnedTableSql(walletCallTableSchema(name))
    )
      throw new Error("Wallet-call persistence schema is missing or corrupt");
    const trigger = await database.getFirstAsync<{ readonly name: string }>(
      `SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = $name LIMIT 1`,
      { $name: name },
    );
    if (trigger)
      throw new Error("Wallet-call persistence triggers are not permitted");
  }
  const foreignKeys = await database.getAllAsync<{
    readonly table: string;
    readonly from: string;
    readonly to: string;
    readonly on_delete: string;
  }>(
    `SELECT "table" AS "table", "from" AS "from", "to" AS "to", on_delete FROM pragma_foreign_key_list('wallet_call_bundle_operations')`,
  );
  const operationKey = foreignKeys.filter(
    (key) => key.table === "transaction_operations",
  );
  const bundleKeys = foreignKeys.filter(
    (key) => key.table === "wallet_call_bundles",
  );
  if (
    foreignKeys.length !== 5 ||
    operationKey.length !== 1 ||
    operationKey[0]?.from !== "operation_id" ||
    operationKey[0]?.to !== "operation_id" ||
    operationKey[0]?.on_delete !== "CASCADE" ||
    bundleKeys.length !== 4 ||
    bundleKeys.some((key) => key.on_delete !== "CASCADE")
  )
    throw new Error("Wallet-call operation foreign keys are corrupt");
  const receiptKeys = await database.getAllAsync<{
    readonly table: string;
    readonly on_delete: string;
  }>(
    `SELECT "table" AS "table", on_delete FROM pragma_foreign_key_list('wallet_call_receipts')`,
  );
  if (
    receiptKeys.length !== 4 ||
    receiptKeys.some(
      (key) =>
        key.table !== "wallet_call_bundles" || key.on_delete !== "CASCADE",
    )
  ) {
    throw new Error("Wallet-call receipt foreign keys are corrupt");
  }
  const logKeys = await database.getAllAsync<{
    readonly table: string;
    readonly on_delete: string;
  }>(
    `SELECT "table" AS "table", on_delete FROM pragma_foreign_key_list('wallet_call_receipt_logs')`,
  );
  const topicKeys = await database.getAllAsync<{
    readonly table: string;
    readonly on_delete: string;
  }>(
    `SELECT "table" AS "table", on_delete FROM pragma_foreign_key_list('wallet_call_receipt_log_topics')`,
  );
  if (
    logKeys.length !== 5 ||
    logKeys.some(
      (key) =>
        key.table !== "wallet_call_receipts" || key.on_delete !== "CASCADE",
    ) ||
    topicKeys.length !== 6 ||
    topicKeys.some(
      (key) =>
        key.table !== "wallet_call_receipt_logs" || key.on_delete !== "CASCADE",
    )
  ) {
    throw new Error("Wallet-call receipt-log foreign keys are corrupt");
  }
  const uniqueIndexes = await database.getAllAsync<{
    readonly name: string;
    readonly unique: number;
  }>("SELECT name, \"unique\" FROM pragma_index_list('wallet_call_bundles')");
  const senderAppIdentities = await Promise.all(
    uniqueIndexes
      .filter((index) => index.unique === 1)
      .map(async (index) => {
        const columns = await database.getAllAsync<{ readonly name: string }>(
          "SELECT name FROM pragma_index_info($index)",
          { $index: index.name },
        );
        return columns.map((column) => column.name).join(",");
      }),
  );
  if (!senderAppIdentities.includes("topic,account,id")) {
    throw new Error("Wallet-call sender/app identity index is corrupt");
  }
  const rows = await database.getAllAsync<WalletCallBundleRow>(
    "SELECT id, topic, account, chain_id, authority_expires_at, call_count, status, created_at, updated_at, expires_at FROM wallet_call_bundles LIMIT 257",
  );
  if (rows.length > 256)
    throw new Error("Wallet-call persistence capacity is corrupt");
  for (const row of rows) {
    const receipts = await database.getAllAsync<WalletCallReceiptRow>(
      `SELECT receipt_index, status, block_hash, block_number, gas_used, transaction_hash FROM wallet_call_receipts
       WHERE topic = $topic AND account = $account AND chain_id = $chainId AND id = $id ORDER BY receipt_index ASC`,
      {
        $topic: row.topic as string,
        $account: row.account as string,
        $chainId: row.chain_id as string,
        $id: row.id as string,
      },
    );
    const decodedReceipts = [];
    for (const [receiptIndex, receipt] of receipts.entries()) {
      if (receipt.receipt_index !== receiptIndex)
        throw new Error("Wallet-call receipt order is corrupt");
      const logs = await database.getAllAsync<WalletCallReceiptLogRow>(
        `SELECT log_index, address, data FROM wallet_call_receipt_logs
         WHERE topic = $topic AND account = $account AND chain_id = $chainId
           AND id = $id AND receipt_index = $receiptIndex ORDER BY log_index ASC`,
        {
          $topic: row.topic as string,
          $account: row.account as string,
          $chainId: row.chain_id as string,
          $id: row.id as string,
          $receiptIndex: receiptIndex,
        },
      );
      if (
        logs.length > MAX_WALLET_CALL_RECEIPT_LOGS ||
        logs.some((log, index) => log.log_index !== index)
      )
        throw new Error("Wallet-call receipt-log order is corrupt");
      const decodedLogs = [];
      for (const [logIndex, log] of logs.entries()) {
        const topics = await database.getAllAsync<WalletCallReceiptLogTopicRow>(
          `SELECT topic_index, topic_value FROM wallet_call_receipt_log_topics
             WHERE topic = $topic AND account = $account AND chain_id = $chainId
               AND id = $id AND receipt_index = $receiptIndex AND log_index = $logIndex
             ORDER BY topic_index ASC`,
          {
            $topic: row.topic as string,
            $account: row.account as string,
            $chainId: row.chain_id as string,
            $id: row.id as string,
            $receiptIndex: receiptIndex,
            $logIndex: logIndex,
          },
        );
        if (
          topics.length > MAX_WALLET_CALL_RECEIPT_LOG_TOPICS ||
          topics.some((topic, index) => topic.topic_index !== index)
        )
          throw new Error("Wallet-call receipt-log topic order is corrupt");
        decodedLogs.push({
          address: log.address,
          data: log.data,
          topics: topics.map((topic) => topic.topic_value),
        });
      }
      decodedReceipts.push({
        status: receipt.status,
        logs: decodedLogs,
        blockHash: receipt.block_hash,
        blockNumber: receipt.block_number,
        gasUsed: receipt.gas_used,
        transactionHash: receipt.transaction_hash,
      });
    }
    const record = createWalletCallOperationRecord({
      id: row.id,
      topic: row.topic,
      account: row.account,
      chainId: row.chain_id,
      authorityExpiresAt: row.authority_expires_at,
      callCount: row.call_count,
      status: row.status,
      receipts: decodedReceipts,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      expiresAt: row.expires_at,
    });
    const associations = await database.getAllAsync<{
      readonly call_index: unknown;
    }>(
      `SELECT call_index FROM wallet_call_bundle_operations
       WHERE topic = $topic AND account = $account AND chain_id = $chainId AND id = $id ORDER BY call_index ASC`,
      {
        $topic: record.topic,
        $account: record.account,
        $chainId: record.chainId,
        $id: record.id,
      },
    );
    // Pending bundles are admitted before per-call signing, so an interrupted
    // batch may have a strict prefix of associations. The txop FK also
    // deliberately cascades old terminal outbox pruning.
    if (
      associations.length > record.callCount ||
      associations.some(
        (association, index) => association.call_index !== index,
      )
    ) {
      throw new Error("Wallet-call operation association is corrupt");
    }
  }
  const mismatch = await database.getFirstAsync<{ readonly id: string }>(
    `SELECT association.id FROM wallet_call_bundle_operations AS association
     JOIN wallet_call_bundles AS bundle ON bundle.topic = association.topic AND bundle.account = association.account AND bundle.chain_id = association.chain_id AND bundle.id = association.id
     LEFT JOIN transaction_operations AS operation ON operation.operation_id = association.operation_id
     WHERE operation.operation_id IS NULL OR operation.chain_id != bundle.chain_id OR operation.signer_address != bundle.account
     LIMIT 1`,
  );
  if (mismatch)
    throw new Error("Wallet-call operation association authority is corrupt");
}

/** Strictly admits the only historical profile-aware outbox schema. */
async function validatePreErc20TransactionOperationPersistence(
  database: SQLiteDatabase,
) {
  const columns = await database.getAllAsync<{
    readonly name: string;
    readonly type: string;
    readonly notnull: number;
    readonly pk: number;
  }>(
    `SELECT name, type, "notnull" AS "notnull", pk
     FROM pragma_table_info('transaction_operations')`,
  );
  const expected = [
    ["operation_id", "TEXT", 1, 1],
    ["profile", "TEXT", 1, 0],
    ["chain_id", "TEXT", 1, 0],
    ["config_fingerprint", "TEXT", 1, 0],
    ["preflight_fingerprint", "TEXT", 1, 0],
    ["signer_id", "TEXT", 1, 0],
    ["signer_address", "TEXT", 1, 0],
    ["unsigned_transaction", "TEXT", 1, 0],
    ["state", "TEXT", 1, 0],
    ["raw_transaction", "TEXT", 0, 0],
    ["hash", "TEXT", 0, 0],
    ["created_at", "INTEGER", 1, 0],
    ["updated_at", "INTEGER", 1, 0],
  ] as const;
  if (
    columns.length !== expected.length ||
    expected.some(([name, type, notnull, pk], position) => {
      const column = columns[position];
      return (
        column?.name !== name ||
        column.type.toUpperCase() !== type ||
        column.notnull !== notnull ||
        column.pk !== pk
      );
    })
  ) {
    throw new Error(
      "Historical transaction operation schema is missing or corrupt",
    );
  }
  const storedSql = await tableSql(database, "transaction_operations");
  if (
    storedSql !==
      normalizeOwnedTableSql(CREATE_PRE_ERC20_TRANSACTION_OPERATION_SCHEMA) &&
    storedSql !==
      normalizeOwnedTableSql(CREATE_PRE_EIP7702_TRANSACTION_OPERATION_SCHEMA) &&
    // Some development fixtures already carry the widened table while their
    // user_version models an older adjacent schema. It remains safe to rebuild
    // that exact owned schema, while arbitrary variants still fail closed.
    storedSql !== normalizeOwnedTableSql(CREATE_TRANSACTION_OPERATION_SCHEMA)
  ) {
    throw new Error(
      "Historical transaction operation constraints are missing or corrupt",
    );
  }
  await assertNoTransactionOperationTriggers(database);
  const rows = await database.getAllAsync<TransactionOperationRow>(
    `SELECT operation_id, profile, chain_id, config_fingerprint, preflight_fingerprint,
            signer_id, signer_address, unsigned_transaction, state,
            raw_transaction, hash, created_at, updated_at
     FROM transaction_operations ORDER BY operation_id ASC
     LIMIT ${MAX_TRANSACTION_OPERATIONS + 1}`,
  );
  if (rows.length > MAX_TRANSACTION_OPERATIONS) {
    throw new Error("Historical transaction operation capacity is corrupt");
  }
  for (const row of rows) revalidateTransactionOperation(row);
}

/** Strictly admits the v14-v18 type-2-only outbox before adding type 4. */
async function validatePreEip7702TransactionOperationPersistence(
  database: SQLiteDatabase,
) {
  await validatePreErc20TransactionOperationPersistence(database);
}

async function rejectPreexistingCustomErc20Definitions(
  database: SQLiteDatabase,
) {
  const objects = await database.getAllAsync<{
    readonly name: string;
    readonly type: string;
  }>(
    `SELECT name, type FROM sqlite_master
     WHERE name IN (
       'custom_erc20_definitions',
       'custom_erc20_definitions_contract_lookup'
     )`,
  );
  if (objects.length !== 0) {
    throw new Error(
      "Pre-v8 public database contains unexpected custom ERC-20 state",
    );
  }
}

async function validateCustomErc20DefinitionPersistence(
  database: SQLiteDatabase,
) {
  const columns = await database.getAllAsync<{
    readonly name: string;
    readonly type: string;
    readonly notnull: number;
    readonly pk: number;
  }>(
    `SELECT name, type, "notnull" AS "notnull", pk
     FROM pragma_table_info('custom_erc20_definitions')`,
  );
  const expected = [
    ["chain_id", "TEXT", 1, 1],
    ["contract_address_key", "TEXT", 1, 2],
    ["contract_address", "TEXT", 1, 0],
    ["name", "TEXT", 1, 0],
    ["symbol", "TEXT", 1, 0],
    ["decimals", "INTEGER", 1, 0],
    ["metadata_trust", "TEXT", 1, 0],
    ["observation_source", "TEXT", 1, 0],
    ["total_supply_word", "TEXT", 1, 0],
    ["config_fingerprint", "TEXT", 1, 0],
    ["evidence_fingerprint", "TEXT", 1, 0],
    ["anchor_number", "TEXT", 1, 0],
    ["anchor_hash", "TEXT", 1, 0],
    ["observed_at", "INTEGER", 1, 0],
    ["user_accepted_at", "INTEGER", 1, 0],
    ["created_at", "INTEGER", 1, 0],
    ["updated_at", "INTEGER", 1, 0],
  ] as const;
  if (
    columns.length !== expected.length ||
    expected.some(([name, type, notnull, pk], position) => {
      const column = columns[position];
      return (
        column?.name !== name ||
        column.type.toUpperCase() !== type ||
        column.notnull !== notnull ||
        column.pk !== pk
      );
    })
  ) {
    throw new Error("Public custom ERC-20 schema is missing or corrupt");
  }

  const sql = await tableSql(database, "custom_erc20_definitions");
  const expectedTableSql = normalizeOwnedTableSql(
    CREATE_CUSTOM_ERC20_DEFINITION_SCHEMA.slice(
      0,
      CREATE_CUSTOM_ERC20_DEFINITION_SCHEMA.indexOf("CREATE INDEX"),
    ),
  );
  if (sql !== expectedTableSql) {
    throw new Error("Public custom ERC-20 constraints are missing or corrupt");
  }

  const trigger = await database.getFirstAsync<{ readonly name: string }>(
    `SELECT name FROM (
       SELECT name, tbl_name FROM sqlite_master WHERE type = 'trigger'
       UNION ALL
       SELECT name, tbl_name FROM sqlite_temp_master WHERE type = 'trigger'
     )
     WHERE tbl_name = 'custom_erc20_definitions' COLLATE NOCASE
     LIMIT 1`,
  );
  if (trigger) {
    throw new Error("Public custom ERC-20 triggers are not permitted");
  }

  const foreignKeys = await database.getAllAsync<{
    readonly table: string;
    readonly from: string;
    readonly to: string;
    readonly on_delete: string;
  }>(
    `SELECT "table" AS "table", "from" AS "from", "to" AS "to", on_delete
     FROM pragma_foreign_key_list('custom_erc20_definitions')`,
  );
  if (
    foreignKeys.length !== 1 ||
    foreignKeys[0]?.table !== "chains" ||
    foreignKeys[0].from !== "chain_id" ||
    foreignKeys[0].to !== "id" ||
    foreignKeys[0].on_delete !== "CASCADE"
  ) {
    throw new Error(
      "Public custom ERC-20 foreign-key schema is missing or corrupt",
    );
  }
  const foreignKeyProblems = await database.getFirstAsync<{
    readonly count: number;
  }>("SELECT count(*) AS count FROM pragma_foreign_key_check");
  if ((foreignKeyProblems?.count ?? 1) !== 0) {
    throw new Error("Public custom ERC-20 foreign-key integrity failed");
  }

  const indexes = await database.getAllAsync<{
    readonly name: string;
    readonly unique: number;
    readonly origin: string;
    readonly partial: number;
  }>(
    "SELECT name, \"unique\", origin, partial FROM pragma_index_list('custom_erc20_definitions')",
  );
  const explicitIndexes = indexes.filter((index) => index.origin === "c");
  const lookup = explicitIndexes[0];
  if (
    explicitIndexes.length !== 1 ||
    lookup?.name !== "custom_erc20_definitions_contract_lookup" ||
    lookup.unique !== 0 ||
    lookup.partial !== 0
  ) {
    throw new Error("Public custom ERC-20 index schema is missing or corrupt");
  }
  const indexColumns = await database.getAllAsync<{
    readonly seqno: number;
    readonly name: string;
  }>(
    "SELECT seqno, name FROM pragma_index_info('custom_erc20_definitions_contract_lookup') ORDER BY seqno ASC",
  );
  if (
    indexColumns.length !== 2 ||
    indexColumns[0]?.name !== "contract_address_key" ||
    indexColumns[1]?.name !== "chain_id"
  ) {
    throw new Error(
      "Public custom ERC-20 index columns are missing or corrupt",
    );
  }
  const indexSql = await database.getFirstAsync<{
    readonly sql: string | null;
  }>(
    `SELECT sql FROM sqlite_master
     WHERE type = 'index' AND name = 'custom_erc20_definitions_contract_lookup'`,
  );
  const expectedIndexSql = normalizeOwnedTableSql(
    CREATE_CUSTOM_ERC20_DEFINITION_SCHEMA.slice(
      CREATE_CUSTOM_ERC20_DEFINITION_SCHEMA.indexOf("CREATE INDEX"),
    ),
  );
  if (
    !indexSql?.sql ||
    normalizeOwnedTableSql(indexSql.sql) !== expectedIndexSql
  ) {
    throw new Error("Public custom ERC-20 index SQL is missing or corrupt");
  }

  const rows = await database.getAllAsync<CustomErc20DefinitionRow>(
    `SELECT chain_id, contract_address_key, contract_address, name, symbol,
            decimals, metadata_trust, observation_source, total_supply_word,
            config_fingerprint, evidence_fingerprint, anchor_number, anchor_hash,
            observed_at, user_accepted_at, created_at, updated_at
     FROM custom_erc20_definitions
     ORDER BY chain_id ASC, contract_address_key ASC
     LIMIT ${MAX_CUSTOM_ERC20_DEFINITIONS + 1}`,
  );
  if (rows.length > MAX_CUSTOM_ERC20_DEFINITIONS) {
    throw new Error("Public custom ERC-20 capacity is corrupt");
  }
  const identities = new Set<string>();
  for (const row of rows) {
    const record = decodeStoredCustomErc20DefinitionRow(row);
    const identity = `${record.observation.definition.chainId}:${record.observation.definition.contractAddress.toLowerCase()}`;
    if (identities.has(identity)) {
      throw new Error("Duplicate public custom ERC-20 identity");
    }
    identities.add(identity);
  }
}

async function rejectPreexistingVaultDeletionIntent(database: SQLiteDatabase) {
  const columns = await database.getAllAsync<{ readonly name: string }>(
    "SELECT name FROM pragma_table_info('vaults')",
  );
  const expected = ["id", "kind", "created_at"];
  if (
    columns.length !== expected.length ||
    expected.some((name, position) => columns[position]?.name !== name)
  ) {
    throw new Error(
      "Pre-v6 public database contains unexpected vault deletion state",
    );
  }
}

interface VaultDeletionRow {
  readonly id: string;
  readonly kind: string;
  readonly created_at: number;
  readonly deletion_requested_at: number | null;
}

async function validateVaultDeletionPersistence(database: SQLiteDatabase) {
  const columns = await database.getAllAsync<{
    readonly name: string;
    readonly type: string;
    readonly notnull: number;
    readonly pk: number;
  }>(
    `SELECT name, type, "notnull" AS "notnull", pk
     FROM pragma_table_info('vaults')`,
  );
  const expected = [
    ["id", "TEXT", 1, 1],
    ["kind", "TEXT", 1, 0],
    ["created_at", "INTEGER", 1, 0],
    ["deletion_requested_at", "INTEGER", 0, 0],
  ] as const;
  if (
    columns.length !== expected.length ||
    expected.some(([name, type, notnull, pk], position) => {
      const column = columns[position];
      return (
        column?.name !== name ||
        column.type.toUpperCase() !== type ||
        column.notnull !== notnull ||
        column.pk !== pk
      );
    })
  ) {
    throw new Error("Public vault deletion schema is missing or corrupt");
  }

  const sql = await tableSql(database, "vaults");
  if (
    !sql.includes("deletion_requested_at integer") ||
    !sql.includes(
      "check (deletion_requested_at is null or deletion_requested_at > 0)",
    )
  ) {
    throw new Error(
      "Public vault deletion constraint schema is missing or corrupt",
    );
  }

  const rows = await database.getAllAsync<VaultDeletionRow>(
    `SELECT id, kind, created_at, deletion_requested_at
     FROM vaults ORDER BY id ASC`,
  );
  for (const row of rows) validateVaultDeletionRow(row);
}

function validateVaultDeletionRow(row: VaultDeletionRow) {
  if (!/^[0-9a-f]{32}$/.test(row.id)) {
    throw new Error("Invalid persisted vault identifier");
  }
  if (row.kind !== "seed" && row.kind !== "private-key") {
    throw new Error("Invalid persisted vault kind");
  }
  if (!Number.isSafeInteger(row.created_at) || row.created_at <= 0) {
    throw new Error("Invalid persisted vault creation time");
  }
  if (
    row.deletion_requested_at !== null &&
    (!Number.isSafeInteger(row.deletion_requested_at) ||
      row.deletion_requested_at <= 0)
  ) {
    throw new Error("Invalid persisted vault deletion time");
  }
}

async function validateAccountPersistence(database: SQLiteDatabase) {
  const columns = await database.getAllAsync<{
    readonly name: string;
    readonly type: string;
    readonly notnull: number;
    readonly pk: number;
  }>(
    'SELECT name, type, "notnull" AS "notnull", pk FROM pragma_table_info(\'accounts\')',
  );
  const expected = [
    ["id", "TEXT", 1, 1],
    ["type", "TEXT", 1, 0],
    ["address", "TEXT", 1, 0],
    ["vault_id", "TEXT", 0, 0],
    ["derivation_path", "TEXT", 0, 0],
    ["created_at", "INTEGER", 1, 0],
  ] as const;
  if (
    columns.length !== expected.length ||
    expected.some(([name, type, notnull, pk], index) => {
      const column = columns[index];
      return (
        column?.name !== name ||
        column.type.toUpperCase() !== type ||
        column.notnull !== notnull ||
        column.pk !== pk
      );
    })
  )
    throw new Error("Public accounts schema is missing or corrupt");
  const foreignKeys = await database.getAllAsync<{
    readonly id: number;
    readonly seq: number;
    readonly table: string;
    readonly from: string;
    readonly to: string;
    readonly on_delete: string;
  }>(
    'SELECT id, seq, "table" AS "table", "from" AS "from", "to" AS "to", on_delete FROM pragma_foreign_key_list(\'accounts\')',
  );
  const vaultKey = foreignKeys
    .filter((key) => key.table === "vaults" && key.on_delete === "CASCADE")
    .sort((left, right) => left.seq - right.seq);
  if (
    vaultKey.length !== 2 ||
    vaultKey[0]?.from !== "vault_id" ||
    vaultKey[0]?.to !== "id" ||
    vaultKey[1]?.from !== "type" ||
    vaultKey[1]?.to !== "kind"
  ) {
    throw new Error(
      "Public accounts vault foreign-key schema is missing or corrupt",
    );
  }
  const sql = await tableSql(database, "accounts");
  if (
    !sql.includes("check (type in ('watch', 'seed', 'private-key'))") ||
    !sql.includes(
      "type = 'watch' and vault_id is null and derivation_path is null",
    ) ||
    !sql.includes(
      "type = 'seed' and vault_id is not null and derivation_path is not null",
    ) ||
    !sql.includes(
      "type = 'private-key' and vault_id is not null and derivation_path is null",
    )
  ) {
    throw new Error("Public accounts constraint schema is missing or corrupt");
  }
  const indexes = await database.getAllAsync<{
    readonly name: string;
    readonly unique: number;
    readonly partial: number;
  }>(
    'SELECT name, "unique" AS "unique", partial FROM pragma_index_list(\'accounts\')',
  );
  const keys = await Promise.all(
    indexes
      .filter((index) => index.unique === 1)
      .map(async (index) => {
        const parts = await database.getAllAsync<{ readonly name: string }>(
          "SELECT name FROM pragma_index_info($index)",
          { $index: index.name },
        );
        return `${index.partial}:${parts.map((part) => part.name).join(",")}`;
      }),
  );
  if (
    !keys.includes("1:vault_id,derivation_path") ||
    !keys.includes("1:vault_id")
  ) {
    throw new Error(
      "Public account signer uniqueness schema is missing or corrupt",
    );
  }
}

async function rejectPreexistingAccountSettings(database: SQLiteDatabase) {
  const object = await database.getFirstAsync<{
    readonly name: string;
  }>(
    `SELECT name FROM (
       SELECT name FROM sqlite_master
       UNION ALL
       SELECT name FROM sqlite_temp_master
     )
     WHERE name = 'account_settings' COLLATE NOCASE
     LIMIT 1`,
  );
  if (object) {
    throw new Error(
      "Pre-v10 public database contains unexpected account selection state",
    );
  }
}

async function rejectPreexistingAccountProfiles(database: SQLiteDatabase) {
  const object = await database.getFirstAsync<{ readonly name: string }>(
    `SELECT name FROM (
       SELECT name FROM sqlite_master
       UNION ALL
       SELECT name FROM sqlite_temp_master
     )
     WHERE name = 'account_profiles' COLLATE NOCASE
     LIMIT 1`,
  );
  if (object) {
    throw new Error(
      "Pre-v11 public database contains unexpected account profile state",
    );
  }
}

async function validateAccountProfilePersistence(database: SQLiteDatabase) {
  const columns = await database.getAllAsync<{
    readonly name: string;
    readonly type: string;
    readonly notnull: number;
    readonly pk: number;
  }>(
    `SELECT name, type, "notnull" AS "notnull", pk
     FROM pragma_table_info('account_profiles')`,
  );
  const expected = [
    ["account_id", "TEXT", 1, 1],
    ["label", "TEXT", 1, 0],
    ["updated_at", "INTEGER", 1, 0],
  ] as const;
  if (
    columns.length !== expected.length ||
    expected.some(([name, type, notnull, pk], position) => {
      const column = columns[position];
      return (
        column?.name !== name ||
        column.type.toUpperCase() !== type ||
        column.notnull !== notnull ||
        column.pk !== pk
      );
    })
  ) {
    throw new Error("Public account profile schema is missing or corrupt");
  }
  if (
    (await tableSql(database, "account_profiles")) !==
    normalizeOwnedTableSql(CREATE_ACCOUNT_PROFILE_SCHEMA)
  ) {
    throw new Error(
      "Public account profile constraints are missing or corrupt",
    );
  }
  const foreignKeys = await database.getAllAsync<{
    readonly table: string;
    readonly from: string;
    readonly to: string;
    readonly on_delete: string;
  }>(
    `SELECT "table" AS "table", "from" AS "from", "to" AS "to", on_delete
     FROM pragma_foreign_key_list('account_profiles')`,
  );
  if (
    foreignKeys.length !== 1 ||
    foreignKeys[0]?.table !== "accounts" ||
    foreignKeys[0].from !== "account_id" ||
    foreignKeys[0].to !== "id" ||
    foreignKeys[0].on_delete !== "CASCADE"
  ) {
    throw new Error(
      "Public account profile foreign-key schema is missing or corrupt",
    );
  }
  const rows = await database.getAllAsync<{
    readonly account_id: string;
    readonly label: string;
    readonly updated_at: number;
  }>(
    `SELECT account_id, label, updated_at
     FROM account_profiles`,
  );
  if (rows.length > 10_000) {
    throw new Error("Public account profile capacity is corrupt");
  }
  for (const row of rows) {
    if (
      typeof row.account_id !== "string" ||
      canonicalizeAccountLabel(row.label) !== row.label ||
      !Number.isSafeInteger(row.updated_at) ||
      row.updated_at <= 0
    ) {
      throw new Error("Public account profile row is corrupt");
    }
  }
}

async function rejectPreexistingAssetBalanceObservations(
  database: SQLiteDatabase,
) {
  const object = await database.getFirstAsync<{ readonly name: string }>(
    `SELECT name FROM (
       SELECT name FROM sqlite_master
       UNION ALL
       SELECT name FROM sqlite_temp_master
     )
     WHERE name = 'asset_balance_observations' COLLATE NOCASE
     LIMIT 1`,
  );
  if (object) {
    throw new Error(
      "Pre-v12 public database contains unexpected asset balance observations",
    );
  }
}

async function rejectPreexistingAssetPriceObservations(
  database: SQLiteDatabase,
) {
  const object = await database.getFirstAsync<{ readonly name: string }>(
    `SELECT name FROM (
       SELECT name FROM sqlite_master
       UNION ALL
       SELECT name FROM sqlite_temp_master
     )
     WHERE name = 'asset_price_observations' COLLATE NOCASE
     LIMIT 1`,
  );
  if (object) {
    throw new Error(
      "Pre-v12 public database contains unexpected asset price observations",
    );
  }
}

async function validateAssetBalanceObservationPersistence(
  database: SQLiteDatabase,
) {
  if (
    (await tableSql(database, "asset_balance_observations")) !==
    normalizeOwnedTableSql(CREATE_ASSET_BALANCE_OBSERVATION_SCHEMA)
  ) {
    throw new Error(
      "Public asset balance observation schema is missing or corrupt",
    );
  }
  const foreignKeys = await database.getAllAsync<{
    readonly table: string;
    readonly from: string;
    readonly to: string;
    readonly on_delete: string;
  }>(
    `SELECT "table" AS "table", "from" AS "from", "to" AS "to", on_delete
     FROM pragma_foreign_key_list('asset_balance_observations')`,
  );
  const keyFor = (column: string) =>
    foreignKeys.find(({ from }) => from === column);
  if (
    foreignKeys.length !== 2 ||
    keyFor("account_id")?.table !== "accounts" ||
    keyFor("account_id")?.to !== "id" ||
    keyFor("account_id")?.on_delete !== "CASCADE" ||
    keyFor("chain_id")?.table !== "chains" ||
    keyFor("chain_id")?.to !== "id" ||
    keyFor("chain_id")?.on_delete !== "CASCADE"
  ) {
    throw new Error(
      "Public asset balance observation foreign keys are missing or corrupt",
    );
  }
  const count = await database.getFirstAsync<{ readonly count: number }>(
    "SELECT count(*) AS count FROM asset_balance_observations",
  );
  if (!Number.isSafeInteger(count?.count) || (count?.count ?? 5_001) > 5_000) {
    throw new Error("Public asset balance observation capacity is corrupt");
  }
}

async function validateAssetPriceObservationPersistence(
  database: SQLiteDatabase,
) {
  if (
    (await tableSql(database, "asset_price_observations")) !==
    normalizeOwnedTableSql(CREATE_ASSET_PRICE_OBSERVATION_SCHEMA)
  ) {
    throw new Error(
      "Public asset price observation schema is missing or corrupt",
    );
  }
  const foreignKeys = await database.getAllAsync<{
    readonly table: string;
    readonly from: string;
    readonly to: string;
    readonly on_delete: string;
  }>(
    `SELECT "table" AS "table", "from" AS "from", "to" AS "to", on_delete
     FROM pragma_foreign_key_list('asset_price_observations')`,
  );
  if (
    foreignKeys.length !== 1 ||
    foreignKeys[0]?.table !== "chains" ||
    foreignKeys[0].from !== "chain_id" ||
    foreignKeys[0].to !== "id" ||
    foreignKeys[0].on_delete !== "CASCADE"
  ) {
    throw new Error(
      "Public asset price observation foreign key is missing or corrupt",
    );
  }
  const count = await database.getFirstAsync<{ readonly count: number }>(
    "SELECT count(*) AS count FROM asset_price_observations",
  );
  if (!Number.isSafeInteger(count?.count) || (count?.count ?? 5_001) > 5_000) {
    throw new Error("Public asset price observation capacity is corrupt");
  }
}

async function validateBalancePrivacyPersistence(
  database: SQLiteDatabase,
): Promise<void> {
  const temporaryObject = await database.getFirstAsync<{
    readonly name: string;
  }>(
    `SELECT name FROM sqlite_temp_master
     WHERE (
       type IN ('table', 'view') AND name COLLATE NOCASE IN (
         'balance_privacy_settings', 'hidden_balance_assets'
       )
     ) OR (
       type = 'trigger' AND tbl_name COLLATE NOCASE IN (
         'balance_privacy_settings', 'hidden_balance_assets'
       )
     )
     LIMIT 1`,
  );
  if (temporaryObject) {
    throw new Error(
      "Public balance privacy temporary objects are not permitted",
    );
  }
  const globalColumns = await database.getAllAsync<{
    readonly name: string;
    readonly type: string;
    readonly notnull: number;
    readonly pk: number;
  }>(
    `SELECT name, type, "notnull" AS "notnull", pk
     FROM pragma_table_info('balance_privacy_settings')`,
  );
  const expectedGlobal = [
    ["singleton", "INTEGER", 1, 1],
    ["preference", "TEXT", 1, 0],
  ] as const;
  if (
    globalColumns.length !== expectedGlobal.length ||
    expectedGlobal.some(([name, type, notnull, pk], index) => {
      const column = globalColumns[index];
      return (
        column?.name !== name ||
        column.type.toUpperCase() !== type ||
        column.notnull !== notnull ||
        column.pk !== pk
      );
    }) ||
    (await tableSql(database, "balance_privacy_settings")) !==
      normalizeOwnedTableSql(CREATE_BALANCE_PRIVACY_SCHEMA.split(";")[0] ?? "")
  ) {
    throw new Error(
      "Public balance privacy settings schema is missing or corrupt",
    );
  }
  const globalKeys = await database.getAllAsync<{ readonly table: string }>(
    'SELECT "table" AS "table" FROM pragma_foreign_key_list(\'balance_privacy_settings\')',
  );
  if (globalKeys.length !== 0) {
    throw new Error(
      "Public balance privacy settings foreign keys are not permitted",
    );
  }
  const globalRows = await database.getAllAsync<{
    readonly singleton: unknown;
    readonly preference: unknown;
  }>("SELECT singleton, preference FROM balance_privacy_settings");
  if (
    globalRows.length !== 1 ||
    globalRows[0]?.singleton !== 1 ||
    (globalRows[0].preference !== "visible" &&
      globalRows[0].preference !== "hidden")
  ) {
    throw new Error(
      "Public balance privacy settings row is missing or corrupt",
    );
  }

  const hiddenColumns = await database.getAllAsync<{
    readonly name: string;
    readonly type: string;
    readonly notnull: number;
    readonly pk: number;
  }>(
    `SELECT name, type, "notnull" AS "notnull", pk
     FROM pragma_table_info('hidden_balance_assets')`,
  );
  const expectedHidden = [
    ["account_id", "TEXT", 1, 1],
    ["chain_id", "TEXT", 1, 2],
    ["asset_id", "TEXT", 1, 3],
  ] as const;
  const hiddenSql = CREATE_BALANCE_PRIVACY_SCHEMA.slice(
    CREATE_BALANCE_PRIVACY_SCHEMA.indexOf("CREATE TABLE hidden_balance_assets"),
  );
  if (
    hiddenColumns.length !== expectedHidden.length ||
    expectedHidden.some(([name, type, notnull, pk], index) => {
      const column = hiddenColumns[index];
      return (
        column?.name !== name ||
        column.type.toUpperCase() !== type ||
        column.notnull !== notnull ||
        column.pk !== pk
      );
    }) ||
    (await tableSql(database, "hidden_balance_assets")) !==
      normalizeOwnedTableSql(hiddenSql)
  ) {
    throw new Error(
      "Public hidden balance assets schema is missing or corrupt",
    );
  }
  const hiddenKeys = await database.getAllAsync<{
    readonly table: string;
    readonly from: string;
    readonly to: string;
    readonly on_delete: string;
  }>(
    `SELECT "table" AS "table", "from" AS "from", "to" AS "to", on_delete
     FROM pragma_foreign_key_list('hidden_balance_assets')`,
  );
  const hiddenKeyFor = (column: string) =>
    hiddenKeys.find(({ from }) => from === column);
  if (
    hiddenKeys.length !== 2 ||
    hiddenKeyFor("account_id")?.table !== "accounts" ||
    hiddenKeyFor("account_id")?.to !== "id" ||
    hiddenKeyFor("account_id")?.on_delete !== "CASCADE" ||
    hiddenKeyFor("chain_id")?.table !== "chains" ||
    hiddenKeyFor("chain_id")?.to !== "id" ||
    hiddenKeyFor("chain_id")?.on_delete !== "CASCADE"
  ) {
    throw new Error(
      "Public hidden balance assets foreign keys are missing or corrupt",
    );
  }
  const hiddenRows = await database.getAllAsync<{
    readonly account_id: unknown;
    readonly chain_id: unknown;
    readonly asset_id: unknown;
  }>(
    `SELECT account_id, chain_id, asset_id
     FROM hidden_balance_assets
     ORDER BY account_id ASC, chain_id ASC, asset_id ASC LIMIT 501`,
  );
  if (hiddenRows.length > 500) {
    throw new Error("Public hidden balance assets capacity is corrupt");
  }
  for (const row of hiddenRows) {
    if (
      typeof row.account_id !== "string" ||
      !/^(?:watch:0x[0-9a-f]{40}|local:[0-9a-f]{32}:0x[0-9a-f]{40})$/.test(
        row.account_id,
      ) ||
      typeof row.chain_id !== "string" ||
      !/^eip155:[1-9][0-9]*$/.test(row.chain_id) ||
      typeof row.asset_id !== "string" ||
      !/^eip155:[1-9][0-9]*\/erc20:0x[0-9a-f]{40}$/.test(row.asset_id) ||
      !row.asset_id.startsWith(`${row.chain_id}/`) ||
      row.asset_id.endsWith("0x0000000000000000000000000000000000000000")
    ) {
      throw new Error("Public hidden balance asset row is corrupt");
    }
  }
  for (const table of ["balance_privacy_settings", "hidden_balance_assets"]) {
    const trigger = await database.getFirstAsync<{ readonly name: string }>(
      `SELECT name FROM sqlite_master
       WHERE type = 'trigger' AND tbl_name = $table LIMIT 1`,
      { $table: table },
    );
    if (trigger)
      throw new Error("Public balance privacy triggers are not permitted");
  }
}

async function validateTransactionNotificationPersistence(
  database: SQLiteDatabase,
): Promise<void> {
  return validateTransactionNotificationPersistenceAgainst(
    database,
    CREATE_TRANSACTION_NOTIFICATION_SCHEMA,
    new Set([
      "confirmed",
      "failed",
      "reorged",
      "long-pending",
      "monitoring-stopped",
    ]),
  );
}

async function migrateTransactionNotificationReservationsToV23(
  database: SQLiteDatabase,
): Promise<void> {
  await validatePreV23TransactionNotificationPersistence(database);
  const rows = await database.getAllAsync<{
    readonly operation_id: string;
    readonly hash: string;
    readonly terminal_status: string;
    readonly reserved_at: number;
  }>(
    "SELECT operation_id, hash, terminal_status, reserved_at FROM transaction_notification_reservations ORDER BY operation_id, hash, terminal_status",
  );
  if (rows.length > 1_000)
    throw new Error("Transaction notification reservation capacity is corrupt");
  await database.execAsync("DROP TABLE transaction_notification_reservations;");
  const start = CREATE_TRANSACTION_NOTIFICATION_SCHEMA.indexOf(
    "CREATE TABLE transaction_notification_reservations",
  );
  const end = CREATE_TRANSACTION_NOTIFICATION_SCHEMA.indexOf(";", start);
  if (start < 0 || end < 0)
    throw new Error("Transaction notification schema definition is corrupt");
  await database.execAsync(
    CREATE_TRANSACTION_NOTIFICATION_SCHEMA.slice(start, end + 1),
  );
  for (const row of rows) {
    const result = await database.runAsync(
      `INSERT INTO transaction_notification_reservations (
         operation_id, hash, terminal_status, reserved_at
       ) VALUES ($operationId, $hash, $status, $reservedAt)`,
      {
        $operationId: row.operation_id,
        $hash: row.hash,
        $status: row.terminal_status,
        $reservedAt: row.reserved_at,
      },
    );
    if (result.changes !== 1)
      throw new Error("Transaction notification reservation migration failed");
  }
}

async function validatePreV23TransactionNotificationPersistence(
  database: SQLiteDatabase,
): Promise<void> {
  try {
    await validateTransactionNotificationPersistenceAgainst(
      database,
      CREATE_PRE_V23_TRANSACTION_NOTIFICATION_SCHEMA,
      new Set(["confirmed", "failed"]),
    );
    return;
  } catch (legacyError) {
    // Test fixtures and interrupted development builds may carry the exact
    // future table with only historical rows while their user_version still
    // names v17–v22. Accept that one strict superset, never a partial schema or
    // a future outcome row, then rebuild it through the normal v23 path.
    await validateTransactionNotificationPersistence(database);
    const future = await database.getFirstAsync<{
      readonly terminal_status: string;
    }>(
      `SELECT terminal_status FROM transaction_notification_reservations
       WHERE terminal_status NOT IN ('confirmed', 'failed') LIMIT 1`,
    );
    if (future) throw legacyError;
  }
}

function localQolObjectSql(name: string, type: "table" | "index"): string {
  const marker = `${type === "table" ? "CREATE TABLE" : "CREATE INDEX"} ${name}`;
  const start = CREATE_LOCAL_QOL_SCHEMA.indexOf(marker);
  const end = CREATE_LOCAL_QOL_SCHEMA.indexOf(";", start);
  if (start < 0 || end < 0)
    throw new Error("Local QoL schema definition is corrupt");
  return CREATE_LOCAL_QOL_SCHEMA.slice(start, end + 1);
}

async function rejectPreexistingLocalQolPersistence(
  database: SQLiteDatabase,
): Promise<void> {
  const object = await database.getFirstAsync<{ readonly name: string }>(
    `SELECT name FROM (
       SELECT name, type FROM sqlite_master
       UNION ALL
       SELECT name, type FROM sqlite_temp_master
     ) WHERE name COLLATE NOCASE IN (
       'activity_archives', 'activity_archives_by_time',
       'recent_recipient_settings', 'recent_recipients',
       'recent_recipients_by_scope', 'app_privacy_cover_settings'
     ) LIMIT 1`,
  );
  if (!object) return;
  await validateLocalQolPersistence(database);
  const archives = await database.getFirstAsync<{ readonly count: number }>(
    "SELECT count(*) AS count FROM activity_archives",
  );
  const recipients = await database.getFirstAsync<{ readonly count: number }>(
    "SELECT count(*) AS count FROM recent_recipients",
  );
  const recentSetting = await database.getFirstAsync<{
    readonly singleton: number;
    readonly enabled: number;
    readonly enabled_at: number | null;
  }>("SELECT singleton, enabled, enabled_at FROM recent_recipient_settings");
  const coverSetting = await database.getFirstAsync<{
    readonly singleton: number;
    readonly preference: string;
  }>("SELECT singleton, preference FROM app_privacy_cover_settings");
  if (
    archives?.count !== 0 ||
    recipients?.count !== 0 ||
    recentSetting?.singleton !== 1 ||
    recentSetting.enabled !== 0 ||
    recentSetting.enabled_at !== null ||
    coverSetting?.singleton !== 1 ||
    coverSetting.preference !== "off"
  )
    throw new Error("Pre-v23 public database contains local QoL state");
  await database.execAsync(
    `DROP TABLE activity_archives;
     DROP TABLE recent_recipients;
     DROP TABLE recent_recipient_settings;
     DROP TABLE app_privacy_cover_settings;`,
  );
}

async function validateLocalQolPersistence(
  database: SQLiteDatabase,
): Promise<void> {
  const temporary = await database.getFirstAsync<{ readonly name: string }>(
    `SELECT name FROM sqlite_temp_master WHERE name COLLATE NOCASE IN (
       'activity_archives', 'activity_archives_by_time',
       'recent_recipient_settings', 'recent_recipients',
       'recent_recipients_by_scope', 'app_privacy_cover_settings'
     ) LIMIT 1`,
  );
  if (temporary)
    throw new Error("Local QoL temporary persistence is not permitted");

  const expectedColumns = new Map<string, readonly string[]>([
    ["activity_archives", ["operation_id", "archived_at"]],
    ["recent_recipient_settings", ["singleton", "enabled", "enabled_at"]],
    [
      "recent_recipients",
      ["account_id", "chain_id", "address", "confirmed_at"],
    ],
    ["app_privacy_cover_settings", ["singleton", "preference"]],
  ]);
  for (const [name, expected] of expectedColumns) {
    const columns = await database.getAllAsync<{ readonly name: string }>(
      `SELECT name FROM pragma_table_info('${name}') ORDER BY cid ASC`,
    );
    if (
      columns.length !== expected.length ||
      columns.some((column, index) => column.name !== expected[index]) ||
      (await tableSql(database, name)) !==
        normalizeOwnedTableSql(localQolObjectSql(name, "table"))
    ) {
      throw new Error("Local QoL persistence schema is missing or corrupt");
    }
    const trigger = await database.getFirstAsync<{ readonly name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = $name LIMIT 1",
      { $name: name },
    );
    if (trigger)
      throw new Error("Local QoL persistence triggers are not permitted");
  }

  for (const name of [
    "activity_archives_by_time",
    "recent_recipients_by_scope",
  ]) {
    const row = await database.getFirstAsync<{ readonly sql: string | null }>(
      "SELECT sql FROM sqlite_master WHERE type = 'index' AND name = $name",
      { $name: name },
    );
    if (
      !row?.sql ||
      normalizeOwnedTableSql(row.sql) !==
        normalizeOwnedTableSql(localQolObjectSql(name, "index"))
    ) {
      throw new Error("Local QoL persistence index is missing or corrupt");
    }
  }

  const archiveKeys = await database.getAllAsync<{
    readonly table: string;
    readonly from: string;
    readonly to: string;
    readonly on_delete: string;
  }>(
    `SELECT "table" AS "table", "from" AS "from", "to" AS "to", on_delete
     FROM pragma_foreign_key_list('activity_archives')`,
  );
  if (
    archiveKeys.length !== 1 ||
    archiveKeys[0]?.table !== "transaction_operations" ||
    archiveKeys[0].from !== "operation_id" ||
    archiveKeys[0].to !== "operation_id" ||
    archiveKeys[0].on_delete !== "CASCADE"
  )
    throw new Error("Activity archive foreign key is corrupt");

  const recipientKeys = await database.getAllAsync<{
    readonly table: string;
    readonly from: string;
    readonly to: string;
    readonly on_delete: string;
  }>(
    `SELECT "table" AS "table", "from" AS "from", "to" AS "to", on_delete
     FROM pragma_foreign_key_list('recent_recipients') ORDER BY "from" ASC`,
  );
  if (
    recipientKeys.length !== 2 ||
    recipientKeys[0]?.table !== "accounts" ||
    recipientKeys[0].from !== "account_id" ||
    recipientKeys[0].to !== "id" ||
    recipientKeys[0].on_delete !== "CASCADE" ||
    recipientKeys[1]?.table !== "chains" ||
    recipientKeys[1].from !== "chain_id" ||
    recipientKeys[1].to !== "id" ||
    recipientKeys[1].on_delete !== "CASCADE"
  )
    throw new Error("Recent recipient foreign keys are corrupt");

  const archiveRows = await database.getAllAsync<{
    readonly operation_id: unknown;
    readonly archived_at: unknown;
  }>("SELECT operation_id, archived_at FROM activity_archives LIMIT 1001");
  if (
    archiveRows.length > 1_000 ||
    archiveRows.some(
      (row) =>
        typeof row.operation_id !== "string" ||
        !/^txop:[0-9a-f]{32}$/u.test(row.operation_id) ||
        !Number.isSafeInteger(row.archived_at) ||
        (row.archived_at as number) <= 0,
    )
  )
    throw new Error("Activity archive persistence is corrupt");

  const recipientSettings = await database.getAllAsync<{
    readonly singleton: unknown;
    readonly enabled: unknown;
    readonly enabled_at: unknown;
  }>("SELECT singleton, enabled, enabled_at FROM recent_recipient_settings");
  if (
    recipientSettings.length !== 1 ||
    recipientSettings[0]?.singleton !== 1 ||
    (recipientSettings[0].enabled !== 0 &&
      recipientSettings[0].enabled !== 1) ||
    (recipientSettings[0].enabled === 0 &&
      recipientSettings[0].enabled_at !== null) ||
    (recipientSettings[0].enabled === 1 &&
      (!Number.isSafeInteger(recipientSettings[0].enabled_at) ||
        (recipientSettings[0].enabled_at as number) <= 0))
  )
    throw new Error("Recent recipient preference is corrupt");

  const recipientRows = await database.getAllAsync<{
    readonly account_id: unknown;
    readonly chain_id: unknown;
    readonly address: unknown;
    readonly confirmed_at: unknown;
  }>(
    `SELECT account_id, chain_id, address, confirmed_at FROM recent_recipients
     LIMIT ${MAX_RECENT_RECIPIENTS + 1}`,
  );
  if (recipientRows.length > MAX_RECENT_RECIPIENTS)
    throw new Error("Recent recipient capacity is corrupt");
  for (const row of recipientRows) {
    const canonical = canonicalRecentRecipient({
      accountId: row.account_id,
      chainId: row.chain_id,
      address: row.address,
      confirmedAt: row.confirmed_at,
    });
    if (canonical.address !== row.address)
      throw new Error("Recent recipient address is not canonical");
  }

  const coverRows = await database.getAllAsync<{
    readonly singleton: unknown;
    readonly preference: unknown;
  }>("SELECT singleton, preference FROM app_privacy_cover_settings");
  if (coverRows.length !== 1 || coverRows[0]?.singleton !== 1)
    throw new Error("App privacy cover preference is corrupt");
  revalidateAppPrivacyCoverPreference(coverRows[0].preference);

  const foreignKeyProblems = await database.getFirstAsync<{
    readonly count: number;
  }>("SELECT count(*) AS count FROM pragma_foreign_key_check");
  if ((foreignKeyProblems?.count ?? 1) !== 0)
    throw new Error("Local QoL foreign-key integrity failed");
}

async function validateTransactionNotificationPersistenceAgainst(
  database: SQLiteDatabase,
  schema: string,
  statuses: ReadonlySet<string>,
): Promise<void> {
  const temporary = await database.getFirstAsync<{ readonly name: string }>(
    `SELECT name FROM sqlite_temp_master
     WHERE type IN ('table', 'view')
       AND name COLLATE NOCASE IN (
         'transaction_notification_preferences',
         'transaction_notification_reservations'
       )
     LIMIT 1`,
  );
  if (temporary) {
    throw new Error(
      "Transaction notification preference temporary object is not permitted",
    );
  }
  const columns = await database.getAllAsync<{
    readonly name: string;
    readonly type: string;
    readonly notnull: number;
    readonly pk: number;
  }>(
    `SELECT name, type, "notnull" AS "notnull", pk
     FROM pragma_table_info('transaction_notification_preferences')`,
  );
  const expected = [
    ["singleton", "INTEGER", 1, 1],
    ["preference", "TEXT", 1, 0],
    ["enabled_at", "INTEGER", 0, 0],
  ] as const;
  if (
    columns.length !== expected.length ||
    expected.some(([name, type, notnull, pk], index) => {
      const column = columns[index];
      return (
        column?.name !== name ||
        column.type.toUpperCase() !== type ||
        column.notnull !== notnull ||
        column.pk !== pk
      );
    }) ||
    (await tableSql(database, "transaction_notification_preferences")) !==
      normalizeOwnedTableSql(schema.split(";")[0] ?? "")
  ) {
    throw new Error(
      "Transaction notification preference schema is missing or corrupt",
    );
  }
  const rows = await database.getAllAsync<PreferenceRow>(
    "SELECT singleton, preference, enabled_at FROM transaction_notification_preferences",
  );
  if (
    rows.length !== 1 ||
    rows[0]?.singleton !== 1 ||
    (rows[0].preference !== "off" && rows[0].preference !== "on") ||
    (rows[0].preference === "off" && rows[0].enabled_at !== null) ||
    (rows[0].preference === "on" &&
      (typeof rows[0].enabled_at !== "number" ||
        !Number.isSafeInteger(rows[0].enabled_at) ||
        rows[0].enabled_at <= 0))
  ) {
    throw new Error(
      "Transaction notification preference row is missing or corrupt",
    );
  }

  const reservationColumns = await database.getAllAsync<{
    readonly name: string;
    readonly type: string;
    readonly notnull: number;
    readonly pk: number;
  }>(
    `SELECT name, type, "notnull" AS "notnull", pk
     FROM pragma_table_info('transaction_notification_reservations')`,
  );
  const expectedReservation = [
    ["operation_id", "TEXT", 1, 1],
    ["hash", "TEXT", 1, 2],
    ["terminal_status", "TEXT", 1, 3],
    ["reserved_at", "INTEGER", 1, 0],
  ] as const;
  const reservationSql = schema.slice(
    schema.indexOf("CREATE TABLE transaction_notification_reservations"),
  );
  if (
    reservationColumns.length !== expectedReservation.length ||
    expectedReservation.some(([name, type, notnull, pk], index) => {
      const column = reservationColumns[index];
      return (
        column?.name !== name ||
        column.type.toUpperCase() !== type ||
        column.notnull !== notnull ||
        column.pk !== pk
      );
    }) ||
    (await tableSql(database, "transaction_notification_reservations")) !==
      normalizeOwnedTableSql(reservationSql)
  ) {
    throw new Error(
      "Transaction notification reservation schema is missing or corrupt",
    );
  }
  const reservationKeys = await database.getAllAsync<{
    readonly table: string;
    readonly from: string;
    readonly to: string;
    readonly on_delete: string;
  }>(
    `SELECT "table" AS "table", "from" AS "from", "to" AS "to", on_delete
     FROM pragma_foreign_key_list('transaction_notification_reservations')`,
  );
  if (
    reservationKeys.length !== 1 ||
    reservationKeys[0]?.table !== "transaction_operations" ||
    reservationKeys[0]?.from !== "operation_id" ||
    reservationKeys[0]?.to !== "operation_id" ||
    reservationKeys[0]?.on_delete !== "CASCADE"
  ) {
    throw new Error(
      "Transaction notification reservation foreign key is corrupt",
    );
  }
  const reservations = await database.getAllAsync<{
    readonly operation_id: unknown;
    readonly hash: unknown;
    readonly terminal_status: unknown;
    readonly reserved_at: unknown;
  }>(
    "SELECT operation_id, hash, terminal_status, reserved_at FROM transaction_notification_reservations LIMIT 1001",
  );
  if (
    reservations.length > 1_000 ||
    reservations.some((row) => {
      const reservedAt = row.reserved_at;
      return (
        typeof row.operation_id !== "string" ||
        !/^txop:[0-9a-f]{32}$/u.test(row.operation_id) ||
        typeof row.hash !== "string" ||
        !/^0x[0-9a-f]{64}$/u.test(row.hash) ||
        typeof row.terminal_status !== "string" ||
        !statuses.has(row.terminal_status) ||
        typeof reservedAt !== "number" ||
        !Number.isSafeInteger(reservedAt) ||
        reservedAt <= 0
      );
    })
  ) {
    throw new Error("Transaction notification reservation row is corrupt");
  }
  const mismatchedReservation = await database.getFirstAsync<{
    readonly operation_id: string;
  }>(
    `SELECT reservation.operation_id
     FROM transaction_notification_reservations AS reservation
     LEFT JOIN transaction_operations AS operation
       ON operation.operation_id = reservation.operation_id
     WHERE operation.operation_id IS NULL OR operation.hash IS NULL
        OR operation.hash != reservation.hash
     LIMIT 1`,
  );
  if (mismatchedReservation) {
    throw new Error(
      "Transaction notification reservation authority is corrupt",
    );
  }
  for (const table of [
    "transaction_notification_preferences",
    "transaction_notification_reservations",
  ]) {
    const trigger = await database.getFirstAsync<{ readonly name: string }>(
      `SELECT name FROM sqlite_master
       WHERE type = 'trigger' AND tbl_name = $table LIMIT 1`,
      { $table: table },
    );
    if (trigger) {
      throw new Error("Transaction notification triggers are not permitted");
    }
  }
}

async function productStateExists(database: SQLiteDatabase): Promise<boolean> {
  const object = await database.getFirstAsync<{ readonly name: string }>(
    `SELECT name FROM (
       SELECT name FROM sqlite_master
       UNION ALL
       SELECT name FROM sqlite_temp_master
     )
     WHERE name = 'product_state' COLLATE NOCASE
     LIMIT 1`,
  );
  return object !== null && object !== undefined;
}

async function validateProductStatePersistence(database: SQLiteDatabase) {
  const columns = await database.getAllAsync<{
    readonly name: string;
    readonly type: string;
    readonly notnull: number;
    readonly pk: number;
  }>(
    `SELECT name, type, "notnull" AS "notnull", pk
     FROM pragma_table_info('product_state')`,
  );
  const expected = [
    ["singleton", "INTEGER", 1, 1],
    ["onboarding_state", "TEXT", 1, 0],
    ["onboarding_completed_at", "INTEGER", 0, 0],
  ] as const;
  if (
    columns.length !== expected.length ||
    expected.some(([name, type, notnull, pk], position) => {
      const column = columns[position];
      return (
        column?.name !== name ||
        column.type.toUpperCase() !== type ||
        column.notnull !== notnull ||
        column.pk !== pk
      );
    })
  ) {
    throw new Error("Public product state schema is missing or corrupt");
  }
  if (
    (await tableSql(database, "product_state")) !==
    normalizeOwnedTableSql(CREATE_PRODUCT_STATE_SCHEMA.split(";")[0] ?? "")
  ) {
    throw new Error("Public product state constraints are missing or corrupt");
  }
  const foreignKeys = await database.getAllAsync<{ readonly table: string }>(
    'SELECT "table" AS "table" FROM pragma_foreign_key_list(\'product_state\')',
  );
  if (foreignKeys.length !== 0) {
    throw new Error("Public product state foreign keys are not permitted");
  }
  const indexes = await database.getAllAsync<{ readonly name: string }>(
    "SELECT name FROM pragma_index_list('product_state')",
  );
  if (indexes.length !== 0) {
    throw new Error("Public product state indexes are not permitted");
  }
  const trigger = await database.getFirstAsync<{ readonly name: string }>(
    `SELECT name FROM (
       SELECT name, tbl_name FROM sqlite_master WHERE type = 'trigger'
       UNION ALL
       SELECT name, tbl_name FROM sqlite_temp_master WHERE type = 'trigger'
     )
     WHERE tbl_name = 'product_state' COLLATE NOCASE
     LIMIT 1`,
  );
  if (trigger) {
    throw new Error("Public product state triggers are not permitted");
  }
  const rows = await database.getAllAsync<{
    readonly singleton: number;
    readonly onboarding_state: string;
    readonly onboarding_completed_at: number | null;
  }>(
    `SELECT singleton, onboarding_state, onboarding_completed_at
     FROM product_state`,
  );
  if (rows.length !== 1 || rows[0]?.singleton !== 1) {
    throw new Error("Public product state is missing or corrupt");
  }
  revalidateProductState({
    onboarding: rows[0].onboarding_state,
    completedAt: rows[0].onboarding_completed_at,
  });
}

async function backfillSelectedAccount(database: SQLiteDatabase) {
  await database.runAsync(
    `INSERT INTO account_settings (singleton, selected_account_id)
     VALUES (
       1,
       (
         SELECT accounts.id
         FROM accounts
         LEFT JOIN vaults ON vaults.id = accounts.vault_id
         WHERE accounts.type = 'watch'
            OR (
              accounts.type IN ('seed', 'private-key')
              AND vaults.id IS NOT NULL
              AND vaults.kind = accounts.type
              AND vaults.deletion_requested_at IS NULL
            )
         ORDER BY
           CASE WHEN accounts.type = 'watch' THEN 0 ELSE 1 END ASC,
           accounts.created_at ASC,
           accounts.id ASC
         LIMIT 1
       )
     )`,
  );
}

interface AccountSettingsRow {
  readonly singleton: number;
  readonly selected_account_id: string | null;
}

async function validateAccountSettingsPersistence(database: SQLiteDatabase) {
  const columns = await database.getAllAsync<{
    readonly name: string;
    readonly type: string;
    readonly notnull: number;
    readonly pk: number;
  }>(
    `SELECT name, type, "notnull" AS "notnull", pk
     FROM pragma_table_info('account_settings')`,
  );
  const expected = [
    ["singleton", "INTEGER", 1, 1],
    ["selected_account_id", "TEXT", 0, 0],
  ] as const;
  if (
    columns.length !== expected.length ||
    expected.some(([name, type, notnull, pk], position) => {
      const column = columns[position];
      return (
        column?.name !== name ||
        column.type.toUpperCase() !== type ||
        column.notnull !== notnull ||
        column.pk !== pk
      );
    })
  ) {
    throw new Error("Public account settings schema is missing or corrupt");
  }

  const sql = await tableSql(database, "account_settings");
  if (sql !== normalizeOwnedTableSql(CREATE_ACCOUNT_SETTINGS_SCHEMA)) {
    throw new Error(
      "Public account settings constraints are missing or corrupt",
    );
  }

  const foreignKeys = await database.getAllAsync<{
    readonly id: number;
    readonly seq: number;
    readonly table: string;
    readonly from: string;
    readonly to: string;
    readonly on_update: string;
    readonly on_delete: string;
    readonly match: string;
  }>(
    `SELECT id, seq, "table" AS "table", "from" AS "from", "to" AS "to",
            on_update, on_delete, "match" AS "match"
     FROM pragma_foreign_key_list('account_settings')`,
  );
  const foreignKey = foreignKeys[0];
  if (
    foreignKeys.length !== 1 ||
    foreignKey?.id !== 0 ||
    foreignKey.seq !== 0 ||
    foreignKey.table !== "accounts" ||
    foreignKey.from !== "selected_account_id" ||
    foreignKey.to !== "id" ||
    foreignKey.on_update !== "NO ACTION" ||
    foreignKey.on_delete !== "RESTRICT" ||
    foreignKey.match !== "NONE"
  ) {
    throw new Error(
      "Public account settings foreign-key schema is missing or corrupt",
    );
  }

  const indexes = await database.getAllAsync<{ readonly name: string }>(
    "SELECT name FROM pragma_index_list('account_settings')",
  );
  if (indexes.length !== 0) {
    throw new Error("Public account settings indexes are not permitted");
  }

  const trigger = await database.getFirstAsync<{ readonly name: string }>(
    `SELECT name FROM (
       SELECT name, tbl_name FROM sqlite_master WHERE type = 'trigger'
       UNION ALL
       SELECT name, tbl_name FROM sqlite_temp_master WHERE type = 'trigger'
     )
     WHERE tbl_name = 'account_settings' COLLATE NOCASE
     LIMIT 1`,
  );
  if (trigger) {
    throw new Error("Public account settings triggers are not permitted");
  }

  const settings = await database.getAllAsync<AccountSettingsRow>(
    "SELECT singleton, selected_account_id FROM account_settings",
  );
  if (settings.length !== 1 || settings[0]?.singleton !== 1) {
    throw new Error("Public selected-account setting is missing or corrupt");
  }

  const liveAccounts = await database.getAllAsync<{ readonly id: string }>(
    `SELECT accounts.id
     FROM accounts
     LEFT JOIN vaults ON vaults.id = accounts.vault_id
     WHERE accounts.type = 'watch'
        OR (
          accounts.type IN ('seed', 'private-key')
          AND vaults.id IS NOT NULL
          AND vaults.kind = accounts.type
          AND vaults.deletion_requested_at IS NULL
        )
     ORDER BY
       CASE WHEN accounts.type = 'watch' THEN 0 ELSE 1 END ASC,
       accounts.created_at ASC,
       accounts.id ASC`,
  );
  const selectedId = settings[0].selected_account_id;
  if (
    (liveAccounts.length === 0 && selectedId !== null) ||
    (liveAccounts.length !== 0 &&
      (selectedId === null ||
        !liveAccounts.some((account) => account.id === selectedId)))
  ) {
    throw new Error("Public selected-account state is missing or corrupt");
  }
}

async function validatePendingAccountActivationPersistence(
  database: SQLiteDatabase,
) {
  const temporary = await database.getFirstAsync<{ readonly name: string }>(
    `SELECT name FROM sqlite_temp_master
     WHERE type IN ('table', 'view')
       AND name = 'pending_account_activation' COLLATE NOCASE
     LIMIT 1`,
  );
  if (temporary) {
    throw new Error(
      "Pending account activation temporary state is not permitted",
    );
  }
  const columns = await database.getAllAsync<{
    readonly name: string;
    readonly type: string;
    readonly notnull: number;
    readonly pk: number;
  }>(
    `SELECT name, type, "notnull" AS "notnull", pk
     FROM pragma_table_info('pending_account_activation')`,
  );
  const expected = [
    ["singleton", "INTEGER", 1, 1],
    ["account_id", "TEXT", 1, 0],
  ] as const;
  if (
    columns.length !== expected.length ||
    expected.some(([name, type, notnull, pk], position) => {
      const column = columns[position];
      return (
        column?.name !== name ||
        column.type.toUpperCase() !== type ||
        column.notnull !== notnull ||
        column.pk !== pk
      );
    }) ||
    (await tableSql(database, "pending_account_activation")) !==
      normalizeOwnedTableSql(CREATE_PENDING_ACCOUNT_ACTIVATION_SCHEMA)
  ) {
    throw new Error("Pending account activation schema is missing or corrupt");
  }
  const foreignKeys = await database.getAllAsync<{
    readonly table: string;
    readonly from: string;
    readonly to: string;
    readonly on_delete: string;
  }>(
    `SELECT "table" AS "table", "from" AS "from", "to" AS "to", on_delete
     FROM pragma_foreign_key_list('pending_account_activation')`,
  );
  if (
    foreignKeys.length !== 1 ||
    foreignKeys[0]?.table !== "accounts" ||
    foreignKeys[0].from !== "account_id" ||
    foreignKeys[0].to !== "id" ||
    foreignKeys[0].on_delete !== "RESTRICT"
  ) {
    throw new Error("Pending account activation foreign key is corrupt");
  }
  const indexes = await database.getAllAsync<{ readonly name: string }>(
    "SELECT name FROM pragma_index_list('pending_account_activation')",
  );
  if (indexes.length !== 0) {
    throw new Error("Pending account activation indexes are not permitted");
  }
  const trigger = await database.getFirstAsync<{ readonly name: string }>(
    `SELECT name FROM (
       SELECT name, tbl_name FROM sqlite_master WHERE type = 'trigger'
       UNION ALL
       SELECT name, tbl_name FROM sqlite_temp_master WHERE type = 'trigger'
     )
     WHERE tbl_name = 'pending_account_activation' COLLATE NOCASE
     LIMIT 1`,
  );
  if (trigger) {
    throw new Error("Pending account activation triggers are not permitted");
  }
  const rows = await database.getAllAsync<{
    readonly singleton: unknown;
    readonly account_id: unknown;
  }>("SELECT singleton, account_id FROM pending_account_activation LIMIT 2");
  if (
    rows.length > 1 ||
    rows.some(
      (row) =>
        row.singleton !== 1 ||
        typeof row.account_id !== "string" ||
        (!/^watch:0x[0-9a-f]{40}$/u.test(row.account_id) &&
          !/^local:[0-9a-f]{32}:0x[0-9a-f]{40}$/u.test(row.account_id)),
    )
  ) {
    throw new Error("Pending account activation row is corrupt");
  }
  const orphan = await database.getFirstAsync<{ readonly account_id: string }>(
    `SELECT pending.account_id
     FROM pending_account_activation AS pending
     LEFT JOIN accounts ON accounts.id = pending.account_id
     WHERE accounts.id IS NULL
     LIMIT 1`,
  );
  if (orphan) {
    throw new Error("Pending account activation is not admitted");
  }
}
