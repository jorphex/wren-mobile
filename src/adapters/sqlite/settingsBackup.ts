import type { SQLiteDatabase } from "expo-sqlite";
import { sha256, toUtf8Bytes } from "ethers";

import {
  notifyAppPrivacyCoverPreferenceChanged,
  readAppPrivacyCoverPreference,
} from "./appPrivacyCoverPreferences";
import {
  notifyBalancePrivacyPreferencesChanged,
  readGlobalBalancePrivacyPreference,
} from "./balancePrivacyPreferences";
import { readEvmChainRegistryInTransaction } from "./chains";
import {
  notifyTransactionNotificationPreferenceChanged,
  readTransactionNotificationPreference,
} from "./transactionNotificationPreference";
import {
  createWrenMobileSettingsRestoreRequest,
  revalidateWrenMobileSettingsExportSettings,
  revalidateWrenMobileSettingsRestoreRequest,
  revalidateWrenMobileSettingsRestoreTarget,
  type WrenMobileSettingsExportSettings,
  type WrenMobileSettingsRestoreRequest,
  type WrenMobileSettingsRestoreTarget,
} from "../../domain/settingsBackup";
import type { Eip155ChainId, EvmChainConfig } from "../../domain/chain";
import type { TransactionNotificationSetting } from "../../domain/transactionNotificationPreference";

type Clock = () => number;

export interface WrenMobileSettingsBackupCommittedChanges {
  readonly balancePrivacy: boolean;
  readonly appPrivacyCover: boolean;
  readonly transactionNotifications: boolean;
  readonly chains: boolean;
}

export interface ApplyWrenMobileSettingsBackupOptions {
  /** Used only when a saved local notification preference transitions off → on. */
  readonly now?: Clock;
  /**
   * Called only after SQLite has committed. The application owner should use
   * `chains` to emit its existing chain-registry refresh signal.
   */
  readonly onCommitted?: (
    changes: WrenMobileSettingsBackupCommittedChanges,
  ) => void;
}

export type ApplyWrenMobileSettingsBackupResult = Readonly<
  | { readonly status: "applied"; readonly targetRevision: string }
  | { readonly status: "target-changed"; readonly targetRevision: string }
>;

interface SettingsBackupSnapshot {
  readonly exportSettings: WrenMobileSettingsExportSettings | null;
  readonly target: WrenMobileSettingsRestoreTarget;
  readonly notificationSetting: TransactionNotificationSetting;
  readonly chains: readonly EvmChainConfig[];
}

function fail(message: string): never {
  throw new Error(`Wren mobile settings backup is corrupt: ${message}`);
}

function sameStrings(
  left: readonly string[],
  right: readonly string[],
): boolean {
  return (
    left.length === right.length &&
    left.every((value, index) => value === right[index])
  );
}

function hasCommittedChanges(
  changes: WrenMobileSettingsBackupCommittedChanges,
): boolean {
  return (
    changes.balancePrivacy ||
    changes.appPrivacyCover ||
    changes.transactionNotifications ||
    changes.chains
  );
}

function canonicalChainIds(
  chains: readonly EvmChainConfig[],
  predicate: (chain: EvmChainConfig) => boolean,
): readonly Eip155ChainId[] {
  return Object.freeze(
    chains
      .filter(predicate)
      .map((chain) => chain.id)
      .sort(),
  );
}

function revisionFor(
  target: Omit<WrenMobileSettingsRestoreTarget, "revision">,
): string {
  const payload = JSON.stringify({
    builtInChainIds: target.builtInChainIds,
    enabledBuiltInChainIds: target.enabledBuiltInChainIds,
    selectedChainId: target.selectedChainId,
    balancePrivacy: target.balancePrivacy,
    appPrivacyCover: target.appPrivacyCover,
    transactionNotifications: target.transactionNotifications,
  });
  return `wren-mobile-settings-target-v1:${sha256(toUtf8Bytes(payload)).slice(2)}`;
}

function customChainProjection(chain: EvmChainConfig) {
  return {
    id: chain.id,
    name: chain.name,
    nativeCurrency: chain.nativeCurrency,
    ...(chain.explorer === undefined ? {} : { explorer: chain.explorer }),
    rpcEndpoints: chain.rpcEndpoints,
    source: chain.source,
    enabled: chain.enabled,
    testnet: chain.testnet,
  };
}

function sameCustomChains(
  before: readonly EvmChainConfig[],
  after: readonly EvmChainConfig[],
): boolean {
  const project = (chains: readonly EvmChainConfig[]) =>
    chains
      .filter((chain) => chain.source === "custom")
      .map(customChainProjection);
  return JSON.stringify(project(before)) === JSON.stringify(project(after));
}

async function readSnapshotInTransaction(
  database: SQLiteDatabase,
): Promise<SettingsBackupSnapshot> {
  const balancePrivacy = await readGlobalBalancePrivacyPreference(database);
  const appPrivacyCover = await readAppPrivacyCoverPreference(database);
  const notificationSetting =
    await readTransactionNotificationPreference(database);
  const registry = await readEvmChainRegistryInTransaction(database);
  const builtInChainIds = canonicalChainIds(
    registry.chains,
    (chain) => chain.source === "builtin",
  );
  const enabledBuiltInChainIds = canonicalChainIds(
    registry.chains,
    (chain) => chain.source === "builtin" && chain.enabled,
  );
  const targetWithoutRevision = Object.freeze({
    builtInChainIds,
    enabledBuiltInChainIds,
    selectedChainId: registry.selected.id,
    balancePrivacy,
    appPrivacyCover,
    transactionNotifications: notificationSetting.preference,
  });
  const target = revalidateWrenMobileSettingsRestoreTarget({
    revision: revisionFor(targetWithoutRevision),
    ...targetWithoutRevision,
  });
  const exportSettings =
    registry.selected.source === "builtin"
      ? revalidateWrenMobileSettingsExportSettings({
          balancePrivacy,
          appPrivacyCover,
          transactionNotifications: notificationSetting.preference,
          enabledBuiltInChainIds,
          selectedBuiltInChainId: registry.selected.id,
        })
      : null;
  return Object.freeze({
    exportSettings,
    target,
    notificationSetting,
    chains: registry.chains,
  });
}

function ensureApplyTime(value: number): number {
  if (!Number.isSafeInteger(value) || value <= 0) {
    return fail("notification enable time");
  }
  return value;
}

async function updateSingletonPreference(
  database: SQLiteDatabase,
  table: "balance_privacy_settings" | "app_privacy_cover_settings",
  current: string,
  next: string,
): Promise<void> {
  if (current === next) return;
  const result = await database.runAsync(
    `UPDATE ${table} SET preference = $next
     WHERE singleton = 1 AND preference = $current`,
    { $current: current, $next: next },
  );
  if (result.changes !== 1) fail(`${table} update`);
}

async function updateNotificationPreference(
  database: SQLiteDatabase,
  current: TransactionNotificationSetting,
  next: WrenMobileSettingsExportSettings["transactionNotifications"],
  now: Clock,
): Promise<TransactionNotificationSetting> {
  if (current.preference === next) return current;
  if (next === "on") {
    const enabledAtMs = ensureApplyTime(now());
    const result = await database.runAsync(
      `UPDATE transaction_notification_preferences
       SET preference = 'on', enabled_at = $enabledAt
       WHERE singleton = 1 AND preference = 'off' AND enabled_at IS NULL`,
      { $enabledAt: enabledAtMs },
    );
    if (result.changes !== 1) fail("notification preference update");
    return Object.freeze({ preference: "on" as const, enabledAtMs });
  }
  const result = await database.runAsync(
    `UPDATE transaction_notification_preferences
     SET preference = 'off', enabled_at = NULL
     WHERE singleton = 1 AND preference = 'on' AND enabled_at = $enabledAt`,
    { $enabledAt: current.enabledAtMs },
  );
  if (result.changes !== 1) fail("notification preference update");
  return Object.freeze({ preference: "off" as const, enabledAtMs: null });
}

async function updateBuiltinChains(
  database: SQLiteDatabase,
  before: WrenMobileSettingsRestoreTarget,
  request: WrenMobileSettingsRestoreRequest,
): Promise<boolean> {
  const imported = new Set(request.settings.enabledBuiltInChainIds);
  if (
    request.settings.enabledBuiltInChainIds.some(
      (id) => !before.builtInChainIds.includes(id),
    ) ||
    !before.builtInChainIds.includes(request.settings.selectedBuiltInChainId)
  ) {
    return fail("restore request references unavailable built-in chains");
  }
  const previouslyEnabled = new Set(before.enabledBuiltInChainIds);
  const expectedEnabled = new Set(
    request.mode === "merge"
      ? [...before.enabledBuiltInChainIds, ...imported]
      : [...imported],
  );
  let changed = false;

  // Enable first, so the incoming selected chain is always enabled before it
  // can replace a selected chain that `replace` will later disable.
  for (const id of before.builtInChainIds) {
    if (!previouslyEnabled.has(id) && expectedEnabled.has(id)) {
      const result = await database.runAsync(
        `UPDATE chains SET enabled = 1
         WHERE id = $id AND source = 'builtin' AND enabled = 0`,
        { $id: id },
      );
      if (result.changes !== 1) fail("built-in chain enable");
      changed = true;
    }
  }
  if (before.selectedChainId !== request.settings.selectedBuiltInChainId) {
    const result = await database.runAsync(
      `UPDATE wallet_settings SET selected_chain_id = $next
       WHERE singleton = 1 AND selected_chain_id = $current`,
      {
        $current: before.selectedChainId,
        $next: request.settings.selectedBuiltInChainId,
      },
    );
    if (result.changes !== 1) fail("selected chain update");
    changed = true;
  }
  for (const id of before.builtInChainIds) {
    if (previouslyEnabled.has(id) && !expectedEnabled.has(id)) {
      const result = await database.runAsync(
        `UPDATE chains SET enabled = 0
         WHERE id = $id AND source = 'builtin' AND enabled = 1`,
        { $id: id },
      );
      if (result.changes !== 1) fail("built-in chain disable");
      changed = true;
    }
  }
  return changed;
}

function expectedEnabledBuiltInChainIds(
  before: WrenMobileSettingsRestoreTarget,
  request: WrenMobileSettingsRestoreRequest,
): readonly Eip155ChainId[] {
  const imported = new Set(request.settings.enabledBuiltInChainIds);
  return Object.freeze(
    before.builtInChainIds.filter((id) =>
      request.mode === "replace"
        ? imported.has(id)
        : imported.has(id) || before.enabledBuiltInChainIds.includes(id),
    ),
  );
}

function verifyAppliedSnapshot(
  before: SettingsBackupSnapshot,
  after: SettingsBackupSnapshot,
  request: WrenMobileSettingsRestoreRequest,
  expectedNotification: TransactionNotificationSetting,
): void {
  if (
    after.target.balancePrivacy !== request.settings.balancePrivacy ||
    after.target.appPrivacyCover !== request.settings.appPrivacyCover ||
    after.target.transactionNotifications !==
      request.settings.transactionNotifications ||
    after.target.selectedChainId !== request.settings.selectedBuiltInChainId ||
    !sameStrings(after.target.builtInChainIds, before.target.builtInChainIds) ||
    !sameStrings(
      after.target.enabledBuiltInChainIds,
      expectedEnabledBuiltInChainIds(before.target, request),
    ) ||
    after.notificationSetting.preference !== expectedNotification.preference ||
    after.notificationSetting.enabledAtMs !==
      expectedNotification.enabledAtMs ||
    !sameCustomChains(before.chains, after.chains)
  ) {
    return fail("post-commit settings verification");
  }
}

/** Reads only the allowlisted settings projection in one consistent snapshot. */
export async function readWrenMobileSettingsBackupExportSettings(
  database: SQLiteDatabase,
): Promise<WrenMobileSettingsExportSettings> {
  let snapshot: SettingsBackupSnapshot | undefined;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    snapshot = await readSnapshotInTransaction(transaction);
  });
  if (!snapshot?.exportSettings) {
    throw new Error(
      "Wren mobile settings export requires a currently selected built-in chain",
    );
  }
  return snapshot.exportSettings;
}

/** Reads public current facts for a restore dry run; it never mutates storage. */
export async function readWrenMobileSettingsBackupRestoreTarget(
  database: SQLiteDatabase,
): Promise<WrenMobileSettingsRestoreTarget> {
  let snapshot: SettingsBackupSnapshot | undefined;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    snapshot = await readSnapshotInTransaction(transaction);
  });
  if (!snapshot) fail("restore target read");
  return snapshot.target;
}

/**
 * Atomically restores only the v1 allowlist. It never receives raw exported
 * text, contacts, account data, endpoints, or a custom-chain mutation path.
 */
export async function applyWrenMobileSettingsBackupRestore(
  database: SQLiteDatabase,
  candidate: unknown,
  options: ApplyWrenMobileSettingsBackupOptions = {},
): Promise<ApplyWrenMobileSettingsBackupResult> {
  const request = revalidateWrenMobileSettingsRestoreRequest(candidate);
  const now = options.now ?? Date.now;
  let result: ApplyWrenMobileSettingsBackupResult | undefined;
  let committedChanges: WrenMobileSettingsBackupCommittedChanges | undefined;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const before = await readSnapshotInTransaction(transaction);
    if (before.target.revision !== request.targetRevision) {
      result = Object.freeze({
        status: "target-changed" as const,
        targetRevision: before.target.revision,
      });
      return;
    }
    const notificationAfter = await updateNotificationPreference(
      transaction,
      before.notificationSetting,
      request.settings.transactionNotifications,
      now,
    );
    await updateSingletonPreference(
      transaction,
      "balance_privacy_settings",
      before.target.balancePrivacy,
      request.settings.balancePrivacy,
    );
    await updateSingletonPreference(
      transaction,
      "app_privacy_cover_settings",
      before.target.appPrivacyCover,
      request.settings.appPrivacyCover,
    );
    const chains = await updateBuiltinChains(
      transaction,
      before.target,
      request,
    );
    const after = await readSnapshotInTransaction(transaction);
    verifyAppliedSnapshot(before, after, request, notificationAfter);
    committedChanges = Object.freeze({
      balancePrivacy:
        before.target.balancePrivacy !== after.target.balancePrivacy,
      appPrivacyCover:
        before.target.appPrivacyCover !== after.target.appPrivacyCover,
      transactionNotifications:
        before.notificationSetting.preference !==
        after.notificationSetting.preference,
      chains,
    });
    result = Object.freeze({
      status: "applied" as const,
      targetRevision: request.targetRevision,
    });
  });
  if (!result) fail("restore result");
  if (result.status === "applied" && committedChanges) {
    if (committedChanges.balancePrivacy)
      notifyBalancePrivacyPreferencesChanged();
    if (committedChanges.appPrivacyCover)
      notifyAppPrivacyCoverPreferenceChanged();
    if (committedChanges.transactionNotifications)
      notifyTransactionNotificationPreferenceChanged();
    if (hasCommittedChanges(committedChanges)) {
      try {
        options.onCommitted?.(committedChanges);
      } catch {
        // Post-commit presentation listeners cannot relabel a committed restore.
      }
    }
  }
  return result;
}

/** Convenience for integrations that already hold archive + target facts. */
export function createWrenMobileSettingsBackupRestoreRequest(
  archive: unknown,
  target: unknown,
  mode: unknown,
): WrenMobileSettingsRestoreRequest {
  return createWrenMobileSettingsRestoreRequest(archive, target, mode);
}
