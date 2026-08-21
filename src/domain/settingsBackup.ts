import { canonicalizeEip155ChainId, type Eip155ChainId } from "./chain";
import {
  revalidateAppPrivacyCoverPreference,
  type AppPrivacyCoverPreference,
} from "./appPrivacyCover";
import {
  revalidateBalancePrivacyPreference,
  type BalancePrivacyPreference,
} from "./balancePrivacy";
import {
  revalidateTransactionNotificationPreference,
  type TransactionNotificationPreference,
} from "./transactionNotificationPreference";

/**
 * A settings-only, plaintext interchange. It is deliberately not a wallet,
 * account, vault, or secret backup. Encryption and file transport belong to a
 * later native boundary and must not be implied by this format.
 */
export const WREN_MOBILE_SETTINGS_EXPORT_LABEL =
  "Wren mobile settings export" as const;
export const WREN_MOBILE_SETTINGS_EXPORT_FORMAT =
  "wren-mobile-settings-export" as const;
export const WREN_MOBILE_SETTINGS_EXPORT_VERSION = 1 as const;
export const MAX_WREN_MOBILE_SETTINGS_EXPORT_BYTES = 16 * 1024;
export const MAX_WREN_MOBILE_SETTINGS_EXPORT_BUILTIN_CHAINS = 64;

const REVISION = /^wren-mobile-settings-target-v1:[0-9a-f]{64}$/u;
const textEncoder = new TextEncoder();

/**
 * Both modes replace the three scalar preferences and select the exported
 * built-in chain. `merge` unions enabled built-ins; `replace` makes enabled
 * built-ins exact. Neither mode reads, writes, enables, disables, selects, or
 * exports a custom chain or any of its endpoints.
 */
export type MobileSettingsRestoreMode = "merge" | "replace";

/** The complete and intentionally small v1 export allowlist. */
export interface WrenMobileSettingsExportSettings {
  readonly balancePrivacy: BalancePrivacyPreference;
  readonly appPrivacyCover: AppPrivacyCoverPreference;
  /** Local opt-in only; no OS authorization or notification history moves. */
  readonly transactionNotifications: TransactionNotificationPreference;
  /** IDs only. RPC endpoints, URLs, and custom networks never move. */
  readonly enabledBuiltInChainIds: readonly Eip155ChainId[];
  readonly selectedBuiltInChainId: Eip155ChainId;
}

export interface WrenMobileSettingsExport {
  readonly format: typeof WREN_MOBILE_SETTINGS_EXPORT_FORMAT;
  readonly version: typeof WREN_MOBILE_SETTINGS_EXPORT_VERSION;
  readonly exportedAtMs: number;
  readonly settings: WrenMobileSettingsExportSettings;
}

/** Current target facts used only for a preview and stale-target check. */
export interface WrenMobileSettingsRestoreTarget {
  /** Opaque digest of the target's relevant public settings and built-ins. */
  readonly revision: string;
  /** Every built-in chain recognized by this installed mobile version. */
  readonly builtInChainIds: readonly Eip155ChainId[];
  /** Current enabled built-ins; custom chain state is deliberately absent. */
  readonly enabledBuiltInChainIds: readonly Eip155ChainId[];
  /** Current selection may be custom, but exported selection never is. */
  readonly selectedChainId: Eip155ChainId;
  readonly balancePrivacy: BalancePrivacyPreference;
  readonly appPrivacyCover: AppPrivacyCoverPreference;
  readonly transactionNotifications: TransactionNotificationPreference;
}

export interface WrenMobileSettingsRestoreRequest {
  readonly mode: MobileSettingsRestoreMode;
  readonly targetRevision: string;
  readonly settings: WrenMobileSettingsExportSettings;
}

export interface WrenMobileSettingsRestoreChanges {
  readonly balancePrivacy: boolean;
  readonly appPrivacyCover: boolean;
  readonly transactionNotifications: boolean;
  readonly enableBuiltInChainIds: readonly Eip155ChainId[];
  readonly disableBuiltInChainIds: readonly Eip155ChainId[];
  readonly selectedChain: boolean;
}

export type WrenMobileSettingsRestorePreview =
  | Readonly<{
      readonly status: "ready";
      readonly mode: MobileSettingsRestoreMode;
      readonly targetRevision: string;
      readonly exportedAtMs: number;
      readonly settings: WrenMobileSettingsExportSettings;
      readonly changes: WrenMobileSettingsRestoreChanges;
    }>
  | Readonly<{
      readonly status: "unsupported-built-in-chains";
      readonly mode: MobileSettingsRestoreMode;
      readonly targetRevision: string;
      readonly exportedAtMs: number;
      readonly unsupportedBuiltInChainIds: readonly Eip155ChainId[];
    }>;

export class WrenMobileSettingsExportError extends Error {
  constructor(
    readonly code:
      | "invalid-export"
      | "invalid-restore-target"
      | "invalid-restore-request"
      | "unsupported-built-in-chains",
  ) {
    super(`Invalid Wren mobile settings export: ${code}`);
    this.name = "WrenMobileSettingsExportError";
  }
}

function fail(
  code: WrenMobileSettingsExportError["code"] = "invalid-export",
): never {
  throw new WrenMobileSettingsExportError(code);
}

function exactRecord(
  candidate: unknown,
  allowedKeys: readonly string[],
  code: WrenMobileSettingsExportError["code"],
): Record<string, unknown> {
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
    return fail(code);
  }
  try {
    const prototype = Object.getPrototypeOf(candidate);
    const keys = Reflect.ownKeys(candidate);
    if (
      (prototype !== Object.prototype && prototype !== null) ||
      keys.some((key) => typeof key !== "string" || !allowedKeys.includes(key))
    ) {
      return fail(code);
    }
    const record = Object.create(null) as Record<string, unknown>;
    for (const key of allowedKeys) {
      const descriptor = Object.getOwnPropertyDescriptor(candidate, key);
      if (!descriptor?.enumerable || !("value" in descriptor))
        return fail(code);
      record[key] = descriptor.value;
    }
    if (keys.length !== allowedKeys.length) return fail(code);
    return record;
  } catch (error) {
    if (error instanceof WrenMobileSettingsExportError) throw error;
    return fail(code);
  }
}

function timestamp(
  candidate: unknown,
  code: WrenMobileSettingsExportError["code"],
): number {
  if (
    typeof candidate !== "number" ||
    !Number.isSafeInteger(candidate) ||
    candidate <= 0
  ) {
    return fail(code);
  }
  return candidate;
}

function sortedDistinctChainIds(
  candidate: unknown,
  code: WrenMobileSettingsExportError["code"],
  minimum: number,
): readonly Eip155ChainId[] {
  if (
    !Array.isArray(candidate) ||
    candidate.length < minimum ||
    candidate.length > MAX_WREN_MOBILE_SETTINGS_EXPORT_BUILTIN_CHAINS
  ) {
    return fail(code);
  }
  const ids: Eip155ChainId[] = [];
  try {
    for (const value of candidate) ids.push(canonicalizeEip155ChainId(value));
  } catch {
    return fail(code);
  }
  const sorted = [...ids].sort();
  if (new Set(sorted).size !== sorted.length) return fail(code);
  return Object.freeze(sorted);
}

function settings(
  candidate: unknown,
  code: WrenMobileSettingsExportError["code"],
): WrenMobileSettingsExportSettings {
  const value = exactRecord(
    candidate,
    [
      "balancePrivacy",
      "appPrivacyCover",
      "transactionNotifications",
      "enabledBuiltInChainIds",
      "selectedBuiltInChainId",
    ],
    code,
  );
  let balancePrivacy: BalancePrivacyPreference;
  let appPrivacyCover: AppPrivacyCoverPreference;
  let transactionNotifications: TransactionNotificationPreference;
  let selectedBuiltInChainId: Eip155ChainId;
  try {
    balancePrivacy = revalidateBalancePrivacyPreference(value.balancePrivacy);
    appPrivacyCover = revalidateAppPrivacyCoverPreference(
      value.appPrivacyCover,
    );
    transactionNotifications = revalidateTransactionNotificationPreference(
      value.transactionNotifications,
    );
    selectedBuiltInChainId = canonicalizeEip155ChainId(
      value.selectedBuiltInChainId,
    );
  } catch {
    return fail(code);
  }
  const enabledBuiltInChainIds = sortedDistinctChainIds(
    value.enabledBuiltInChainIds,
    code,
    1,
  );
  if (!enabledBuiltInChainIds.includes(selectedBuiltInChainId))
    return fail(code);
  return Object.freeze({
    balancePrivacy,
    appPrivacyCover,
    transactionNotifications,
    enabledBuiltInChainIds,
    selectedBuiltInChainId,
  });
}

function target(candidate: unknown): WrenMobileSettingsRestoreTarget {
  const value = exactRecord(
    candidate,
    [
      "revision",
      "builtInChainIds",
      "enabledBuiltInChainIds",
      "selectedChainId",
      "balancePrivacy",
      "appPrivacyCover",
      "transactionNotifications",
    ],
    "invalid-restore-target",
  );
  if (typeof value.revision !== "string" || !REVISION.test(value.revision)) {
    return fail("invalid-restore-target");
  }
  const builtInChainIds = sortedDistinctChainIds(
    value.builtInChainIds,
    "invalid-restore-target",
    1,
  );
  const enabledBuiltInChainIds = sortedDistinctChainIds(
    value.enabledBuiltInChainIds,
    "invalid-restore-target",
    1,
  );
  if (enabledBuiltInChainIds.some((id) => !builtInChainIds.includes(id))) {
    return fail("invalid-restore-target");
  }
  let selectedChainId: Eip155ChainId;
  let balancePrivacy: BalancePrivacyPreference;
  let appPrivacyCover: AppPrivacyCoverPreference;
  let transactionNotifications: TransactionNotificationPreference;
  try {
    selectedChainId = canonicalizeEip155ChainId(value.selectedChainId);
    balancePrivacy = revalidateBalancePrivacyPreference(value.balancePrivacy);
    appPrivacyCover = revalidateAppPrivacyCoverPreference(
      value.appPrivacyCover,
    );
    transactionNotifications = revalidateTransactionNotificationPreference(
      value.transactionNotifications,
    );
  } catch {
    return fail("invalid-restore-target");
  }
  return Object.freeze({
    revision: value.revision,
    builtInChainIds,
    enabledBuiltInChainIds,
    selectedChainId,
    balancePrivacy,
    appPrivacyCover,
    transactionNotifications,
  });
}

function restoreMode(candidate: unknown): MobileSettingsRestoreMode {
  if (candidate === "merge" || candidate === "replace") return candidate;
  return fail("invalid-restore-request");
}

function settingsJson(settingsValue: WrenMobileSettingsExportSettings) {
  return {
    balancePrivacy: settingsValue.balancePrivacy,
    appPrivacyCover: settingsValue.appPrivacyCover,
    transactionNotifications: settingsValue.transactionNotifications,
    enabledBuiltInChainIds: [...settingsValue.enabledBuiltInChainIds],
    selectedBuiltInChainId: settingsValue.selectedBuiltInChainId,
  };
}

/** Revalidates the only settings projection that can enter this export. */
export function revalidateWrenMobileSettingsExportSettings(
  candidate: unknown,
): WrenMobileSettingsExportSettings {
  return settings(candidate, "invalid-export");
}

export function createWrenMobileSettingsExport(
  candidate: unknown,
): WrenMobileSettingsExport {
  const value = exactRecord(
    candidate,
    ["format", "version", "exportedAtMs", "settings"],
    "invalid-export",
  );
  if (
    value.format !== WREN_MOBILE_SETTINGS_EXPORT_FORMAT ||
    value.version !== WREN_MOBILE_SETTINGS_EXPORT_VERSION
  ) {
    return fail();
  }
  return Object.freeze({
    format: WREN_MOBILE_SETTINGS_EXPORT_FORMAT,
    version: WREN_MOBILE_SETTINGS_EXPORT_VERSION,
    exportedAtMs: timestamp(value.exportedAtMs, "invalid-export"),
    settings: settings(value.settings, "invalid-export"),
  });
}

/**
 * Canonical byte-for-byte serialization. v1 accepts only this representation
 * on import, so duplicate keys and hand-edited whitespace cannot be confused
 * with an export that Wren produced.
 */
export function serializeWrenMobileSettingsExport(candidate: unknown): string {
  const archive = createWrenMobileSettingsExport(candidate);
  const serialized = `${JSON.stringify({
    format: archive.format,
    version: archive.version,
    exportedAtMs: archive.exportedAtMs,
    settings: settingsJson(archive.settings),
  })}\n`;
  if (
    textEncoder.encode(serialized).byteLength >
    MAX_WREN_MOBILE_SETTINGS_EXPORT_BYTES
  ) {
    return fail();
  }
  return serialized;
}

export function parseWrenMobileSettingsExport(
  source: unknown,
): WrenMobileSettingsExport {
  if (
    typeof source !== "string" ||
    textEncoder.encode(source).byteLength >
      MAX_WREN_MOBILE_SETTINGS_EXPORT_BYTES
  ) {
    return fail();
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(source) as unknown;
  } catch {
    return fail();
  }
  const archive = createWrenMobileSettingsExport(parsed);
  if (source !== serializeWrenMobileSettingsExport(archive)) return fail();
  return archive;
}

export function revalidateWrenMobileSettingsRestoreTarget(
  candidate: unknown,
): WrenMobileSettingsRestoreTarget {
  return target(candidate);
}

export function previewWrenMobileSettingsRestore(
  archiveCandidate: unknown,
  targetCandidate: unknown,
  modeCandidate: unknown,
): WrenMobileSettingsRestorePreview {
  const archive = createWrenMobileSettingsExport(archiveCandidate);
  const restoreTarget = target(targetCandidate);
  const mode = restoreMode(modeCandidate);
  const unsupportedBuiltInChainIds =
    archive.settings.enabledBuiltInChainIds.filter(
      (id) => !restoreTarget.builtInChainIds.includes(id),
    );
  if (unsupportedBuiltInChainIds.length > 0) {
    return Object.freeze({
      status: "unsupported-built-in-chains" as const,
      mode,
      targetRevision: restoreTarget.revision,
      exportedAtMs: archive.exportedAtMs,
      unsupportedBuiltInChainIds: Object.freeze(unsupportedBuiltInChainIds),
    });
  }
  const importedEnabled = new Set(archive.settings.enabledBuiltInChainIds);
  const currentEnabled = new Set(restoreTarget.enabledBuiltInChainIds);
  const enableBuiltInChainIds = archive.settings.enabledBuiltInChainIds.filter(
    (id) => !currentEnabled.has(id),
  );
  const disableBuiltInChainIds =
    mode === "replace"
      ? restoreTarget.enabledBuiltInChainIds.filter(
          (id) => !importedEnabled.has(id),
        )
      : [];
  return Object.freeze({
    status: "ready" as const,
    mode,
    targetRevision: restoreTarget.revision,
    exportedAtMs: archive.exportedAtMs,
    settings: archive.settings,
    changes: Object.freeze({
      balancePrivacy:
        archive.settings.balancePrivacy !== restoreTarget.balancePrivacy,
      appPrivacyCover:
        archive.settings.appPrivacyCover !== restoreTarget.appPrivacyCover,
      transactionNotifications:
        archive.settings.transactionNotifications !==
        restoreTarget.transactionNotifications,
      enableBuiltInChainIds: Object.freeze(enableBuiltInChainIds),
      disableBuiltInChainIds: Object.freeze(disableBuiltInChainIds),
      selectedChain:
        archive.settings.selectedBuiltInChainId !==
        restoreTarget.selectedChainId,
    }),
  });
}

/**
 * Produces the sole write capability for a later caller-owned atomic store.
 * The request carries no raw JSON, contacts, endpoints, account identifiers,
 * ciphertext, or other data that could widen the restore boundary.
 */
export function createWrenMobileSettingsRestoreRequest(
  archiveCandidate: unknown,
  targetCandidate: unknown,
  modeCandidate: unknown,
): WrenMobileSettingsRestoreRequest {
  const preview = previewWrenMobileSettingsRestore(
    archiveCandidate,
    targetCandidate,
    modeCandidate,
  );
  if (preview.status !== "ready") return fail("unsupported-built-in-chains");
  return Object.freeze({
    mode: preview.mode,
    targetRevision: preview.targetRevision,
    settings: preview.settings,
  });
}

export function revalidateWrenMobileSettingsRestoreRequest(
  candidate: unknown,
): WrenMobileSettingsRestoreRequest {
  const value = exactRecord(
    candidate,
    ["mode", "targetRevision", "settings"],
    "invalid-restore-request",
  );
  if (
    typeof value.targetRevision !== "string" ||
    !REVISION.test(value.targetRevision)
  ) {
    return fail("invalid-restore-request");
  }
  return Object.freeze({
    mode: restoreMode(value.mode),
    targetRevision: value.targetRevision,
    settings: settings(value.settings, "invalid-restore-request"),
  });
}
