import type { SQLiteDatabase } from "expo-sqlite";

import {
  applyWrenMobileSettingsBackupRestore,
  readWrenMobileSettingsBackupExportSettings,
  readWrenMobileSettingsBackupRestoreTarget,
} from "../adapters/sqlite/settingsBackup";
import {
  createWrenMobileSettingsRestoreRequest,
  parseWrenMobileSettingsExport,
  previewWrenMobileSettingsRestore,
  revalidateWrenMobileSettingsExportSettings,
  revalidateWrenMobileSettingsRestoreTarget,
  serializeWrenMobileSettingsExport,
  type MobileSettingsRestoreMode,
  type WrenMobileSettingsExport,
  type WrenMobileSettingsRestorePreview,
  type WrenMobileSettingsRestoreRequest,
  type WrenMobileSettingsRestoreTarget,
} from "../domain/settingsBackup";
import { notifyChainRegistryChanged } from "./chainRegistry";

export interface WrenMobileSettingsExportPort {
  /** Returns only the v1 settings allowlist, never a public database dump. */
  readWrenMobileSettingsExportSettings(): Promise<unknown>;
}

export interface WrenMobileSettingsRestorePort {
  /** A read-only snapshot used to show a dry run before the user confirms. */
  readWrenMobileSettingsRestoreTarget(): Promise<unknown>;
  /**
   * The sole persistence seam. Its implementation must re-read the target,
   * compare targetRevision, and atomically write only fields represented in the
   * typed request. It must emit refresh signals only after that transaction.
   */
  applyWrenMobileSettingsRestoreAtomically(
    request: WrenMobileSettingsRestoreRequest,
  ): Promise<unknown>;
}

export interface CreateSqliteWrenMobileSettingsBackupPortOptions {
  /** Used only if a restored local notification preference changes off → on. */
  readonly now?: () => number;
}

/**
 * Binds the generic settings-only application service to the single SQLite
 * transaction coordinator. The dependency direction remains application →
 * adapters: the coordinator reports a post-commit fact and this layer emits
 * the chain-registry presentation signal.
 */
export function createSqliteWrenMobileSettingsBackupPort(
  database: SQLiteDatabase,
  options: CreateSqliteWrenMobileSettingsBackupPortOptions = {},
): WrenMobileSettingsExportPort & WrenMobileSettingsRestorePort {
  const applyOptions = Object.freeze({
    ...(options.now === undefined ? {} : { now: options.now }),
    onCommitted(changes: Readonly<{ readonly chains: boolean }>) {
      if (changes.chains) notifyChainRegistryChanged();
    },
  });
  return Object.freeze({
    readWrenMobileSettingsExportSettings: () =>
      readWrenMobileSettingsBackupExportSettings(database),
    readWrenMobileSettingsRestoreTarget: () =>
      readWrenMobileSettingsBackupRestoreTarget(database),
    applyWrenMobileSettingsRestoreAtomically: (
      request: WrenMobileSettingsRestoreRequest,
    ) => applyWrenMobileSettingsBackupRestore(database, request, applyOptions),
  });
}

export type WrenMobileSettingsRestoreResult =
  | Readonly<{
      readonly status: "applied";
      readonly request: WrenMobileSettingsRestoreRequest;
    }>
  | Readonly<{
      readonly status: "target-changed";
      readonly targetRevision: string;
    }>;

export class WrenMobileSettingsBackupApplicationError extends Error {
  constructor(
    readonly code:
      | "invalid-export-source"
      | "invalid-restore-target"
      | "invalid-restore-receipt",
  ) {
    super(`Wren mobile settings export failed: ${code}`);
    this.name = "WrenMobileSettingsBackupApplicationError";
  }
}

function fail(code: WrenMobileSettingsBackupApplicationError["code"]): never {
  throw new WrenMobileSettingsBackupApplicationError(code);
}

function exactRecord(candidate: unknown): Record<string, unknown> | null {
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
    return null;
  }
  try {
    const prototype = Object.getPrototypeOf(candidate);
    const keys = Reflect.ownKeys(candidate);
    if (
      (prototype !== Object.prototype && prototype !== null) ||
      keys.some((key) => typeof key !== "string")
    ) {
      return null;
    }
    const output = Object.create(null) as Record<string, unknown>;
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(candidate, key);
      if (!descriptor?.enumerable || !("value" in descriptor)) return null;
      output[key as string] = descriptor.value;
    }
    return output;
  } catch {
    return null;
  }
}

function restoreReceipt(
  candidate: unknown,
  request: WrenMobileSettingsRestoreRequest,
): WrenMobileSettingsRestoreResult {
  const value = exactRecord(candidate);
  if (!value || typeof value.status !== "string") {
    return fail("invalid-restore-receipt");
  }
  if (
    value.status === "applied" &&
    Object.keys(value).length === 2 &&
    value.targetRevision === request.targetRevision
  ) {
    return Object.freeze({ status: "applied" as const, request });
  }
  if (
    value.status === "target-changed" &&
    Object.keys(value).length === 2 &&
    typeof value.targetRevision === "string" &&
    /^wren-mobile-settings-target-v1:[0-9a-f]{64}$/u.test(value.targetRevision)
  ) {
    return Object.freeze({
      status: "target-changed" as const,
      targetRevision: value.targetRevision,
    });
  }
  return fail("invalid-restore-receipt");
}

/**
 * Creates the deterministic plaintext settings export. This deliberately has
 * no encryption, native key, document picker, sharing, or file-system API.
 */
export async function createWrenMobileSettingsExport(
  port: WrenMobileSettingsExportPort,
  exportedAtMs: number,
): Promise<
  Readonly<{
    readonly archive: WrenMobileSettingsExport;
    readonly text: string;
  }>
> {
  let exportSettings: unknown;
  try {
    exportSettings = await port.readWrenMobileSettingsExportSettings();
  } catch {
    return fail("invalid-export-source");
  }
  try {
    const settings = revalidateWrenMobileSettingsExportSettings(exportSettings);
    const archive = Object.freeze({
      format: "wren-mobile-settings-export" as const,
      version: 1 as const,
      exportedAtMs,
      settings,
    });
    return Object.freeze({
      archive,
      text: serializeWrenMobileSettingsExport(archive),
    });
  } catch {
    return fail("invalid-export-source");
  }
}

/** Parses a canonical export and reads target facts without mutating storage. */
export async function previewWrenMobileSettingsExportRestore(
  source: unknown,
  mode: MobileSettingsRestoreMode,
  port: WrenMobileSettingsRestorePort,
): Promise<WrenMobileSettingsRestorePreview> {
  let archive: WrenMobileSettingsExport;
  let target: WrenMobileSettingsRestoreTarget;
  try {
    archive = parseWrenMobileSettingsExport(source);
  } catch {
    return fail("invalid-export-source");
  }
  try {
    target = revalidateWrenMobileSettingsRestoreTarget(
      await port.readWrenMobileSettingsRestoreTarget(),
    );
  } catch {
    return fail("invalid-restore-target");
  }
  return previewWrenMobileSettingsRestore(archive, target, mode);
}

/**
 * Re-reads the exact preview target before producing a request. A changed
 * target is rejected without invoking the write seam; the adapter then keeps
 * the same revision as its atomic compare-and-swap boundary.
 */
export async function applyWrenMobileSettingsExportRestore(
  source: unknown,
  mode: MobileSettingsRestoreMode,
  expectedTargetRevision: string,
  port: WrenMobileSettingsRestorePort,
): Promise<WrenMobileSettingsRestoreResult> {
  let archive: WrenMobileSettingsExport;
  let target: WrenMobileSettingsRestoreTarget;
  try {
    archive = parseWrenMobileSettingsExport(source);
  } catch {
    return fail("invalid-export-source");
  }
  try {
    target = revalidateWrenMobileSettingsRestoreTarget(
      await port.readWrenMobileSettingsRestoreTarget(),
    );
  } catch {
    return fail("invalid-restore-target");
  }
  if (target.revision !== expectedTargetRevision) {
    return Object.freeze({
      status: "target-changed" as const,
      targetRevision: target.revision,
    });
  }
  const request = createWrenMobileSettingsRestoreRequest(archive, target, mode);
  let receipt: unknown;
  try {
    receipt = await port.applyWrenMobileSettingsRestoreAtomically(request);
  } catch {
    return fail("invalid-restore-receipt");
  }
  return restoreReceipt(receipt, request);
}
