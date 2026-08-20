import type { AsyncStringKeyValueStore } from "./requestJournal";
import {
  createPendingWalletCallStatus,
  createWalletCallStatusRecord,
  createWalletCallStatusScope,
  sameWalletCallStatusScope,
  transitionWalletCallStatus,
  type WalletCallStatusRecord,
  type WalletCallStatusResult,
  type WalletCallStatusScope,
  type WalletCallTerminalStatusCode,
  walletCallStatusResult,
} from "../../domain/walletCallStatus";

const DEFAULT_STORAGE_KEY = "wren.walletconnect.wallet-call-status.v1";
const DEFAULT_MAXIMUM_ENTRIES = 256;
const DEFAULT_MAXIMUM_ENTRIES_PER_SCOPE = 32;
const DEFAULT_MAXIMUM_BYTES = 256 * 1_024;
const DEFAULT_MAXIMUM_ID_ATTEMPTS = 4;
const RANDOM_ID_BYTES = 32;

export interface WalletCallStatusStoreOptions {
  readonly storage: AsyncStringKeyValueStore;
  readonly randomBytes: (length: number) => Promise<Uint8Array>;
  readonly storageKey?: string;
  readonly maximumEntries?: number;
  readonly maximumEntriesPerScope?: number;
  readonly maximumBytes?: number;
  readonly maximumIdAttempts?: number;
  readonly nowSeconds?: () => number;
}

export type WalletCallStatusAdmission =
  | { readonly state: "admitted"; readonly status: WalletCallStatusResult }
  | { readonly state: "duplicate" }
  | { readonly state: "capacity" }
  | { readonly state: "unavailable" };

export type WalletCallStatusLookup =
  | { readonly state: "found"; readonly status: WalletCallStatusResult }
  | { readonly state: "unknown" }
  | { readonly state: "unavailable" };

export type WalletCallStatusSettlement =
  | { readonly state: "updated"; readonly status: WalletCallStatusResult }
  | { readonly state: "terminal"; readonly status: WalletCallStatusResult }
  | { readonly state: "unknown" }
  | { readonly state: "unavailable" };

interface StoredWalletCallStatuses {
  readonly version: 1;
  readonly entries: readonly WalletCallStatusRecord[];
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  try {
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
  } catch {
    return false;
  }
}

function clone(record: WalletCallStatusRecord): WalletCallStatusRecord {
  return createWalletCallStatusRecord({ ...record });
}

function appSenderKey(scope: WalletCallStatusScope): string {
  return `${scope.topic}:${scope.account}`;
}

function scopeKey(scope: WalletCallStatusScope): string {
  return `${appSenderKey(scope)}:${scope.chainId}`;
}

function sameBatchScope(
  record: WalletCallStatusRecord,
  scope: WalletCallStatusScope,
): boolean {
  return sameWalletCallStatusScope(record, scope);
}

function validClock(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

function serializedBytes(value: string): number | undefined {
  try {
    return new TextEncoder().encode(value).byteLength;
  } catch {
    return undefined;
  }
}

function parseDocument(
  serialized: string,
  maximumEntries: number,
  maximumEntriesPerScope: number,
  maximumBytes: number,
): WalletCallStatusRecord[] | undefined {
  const bytes = serializedBytes(serialized);
  if (bytes === undefined || bytes > maximumBytes) {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(serialized);
    if (!isPlainRecord(parsed)) return undefined;
    const keys = Reflect.ownKeys(parsed);
    if (
      keys.length !== 2 ||
      !keys.includes("version") ||
      !keys.includes("entries") ||
      parsed.version !== 1 ||
      !Array.isArray(parsed.entries) ||
      parsed.entries.length > maximumEntries
    ) {
      return undefined;
    }
    const entries: WalletCallStatusRecord[] = [];
    const ids = new Set<string>();
    const perScope = new Map<string, number>();
    for (const candidate of parsed.entries) {
      const record = createWalletCallStatusRecord(candidate);
      const idKey = `${appSenderKey(record)}:${record.id}`;
      if (ids.has(idKey)) return undefined;
      ids.add(idKey);
      const scoped = (perScope.get(scopeKey(record)) ?? 0) + 1;
      if (scoped > maximumEntriesPerScope) return undefined;
      perScope.set(scopeKey(record), scoped);
      entries.push(record);
    }
    return entries;
  } catch {
    return undefined;
  }
}

function randomId(bytes: Uint8Array): string | undefined {
  if (!(bytes instanceof Uint8Array) || bytes.length !== RANDOM_ID_BYTES)
    return;
  let result = "0x";
  for (const byte of bytes) result += byte.toString(16).padStart(2, "0");
  return result;
}

/**
 * Durable, private batch status state. It deliberately has no WalletKit,
 * signing, submission, review, or request-journal authority.
 */
export class WalletCallStatusStore {
  private readonly storageKey: string;
  private readonly maximumEntries: number;
  private readonly maximumEntriesPerScope: number;
  private readonly maximumBytes: number;
  private readonly maximumIdAttempts: number;
  private readonly nowSeconds: () => number;
  private entries: WalletCallStatusRecord[] | undefined;
  private unavailable = false;
  private transition: Promise<void> = Promise.resolve();

  constructor(private readonly options: WalletCallStatusStoreOptions) {
    this.storageKey = options.storageKey ?? DEFAULT_STORAGE_KEY;
    this.maximumEntries = options.maximumEntries ?? DEFAULT_MAXIMUM_ENTRIES;
    this.maximumEntriesPerScope =
      options.maximumEntriesPerScope ?? DEFAULT_MAXIMUM_ENTRIES_PER_SCOPE;
    this.maximumBytes = options.maximumBytes ?? DEFAULT_MAXIMUM_BYTES;
    this.maximumIdAttempts =
      options.maximumIdAttempts ?? DEFAULT_MAXIMUM_ID_ATTEMPTS;
    this.nowSeconds =
      options.nowSeconds ?? (() => Math.floor(Date.now() / 1_000));
    if (
      !options.storage ||
      typeof options.storage.getItem !== "function" ||
      typeof options.storage.setItem !== "function" ||
      typeof options.randomBytes !== "function" ||
      !this.storageKey ||
      !Number.isSafeInteger(this.maximumEntries) ||
      this.maximumEntries < 1 ||
      !Number.isSafeInteger(this.maximumEntriesPerScope) ||
      this.maximumEntriesPerScope < 1 ||
      this.maximumEntriesPerScope > this.maximumEntries ||
      !Number.isSafeInteger(this.maximumBytes) ||
      this.maximumBytes < 1_024 ||
      !Number.isSafeInteger(this.maximumIdAttempts) ||
      this.maximumIdAttempts < 1
    ) {
      throw new Error("Invalid wallet-call status store options");
    }
  }

  private run<Result>(operation: () => Promise<Result>): Promise<Result> {
    const next = this.transition.then(operation, operation);
    this.transition = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private async load(): Promise<WalletCallStatusRecord[] | undefined> {
    if (this.unavailable) return undefined;
    if (this.entries) return this.entries;
    try {
      const serialized = await this.options.storage.getItem(this.storageKey);
      const entries = serialized
        ? parseDocument(
            serialized,
            this.maximumEntries,
            this.maximumEntriesPerScope,
            this.maximumBytes,
          )
        : [];
      if (!entries) {
        this.unavailable = true;
        return undefined;
      }
      this.entries = entries;
      return entries;
    } catch {
      this.unavailable = true;
      return undefined;
    }
  }

  private async replace(
    entries: readonly WalletCallStatusRecord[],
  ): Promise<boolean> {
    const document: StoredWalletCallStatuses = {
      version: 1,
      entries: entries.map(clone),
    };
    let serialized: string;
    try {
      serialized = JSON.stringify(document);
    } catch {
      this.unavailable = true;
      return false;
    }
    const bytes = serializedBytes(serialized);
    if (bytes === undefined || bytes > this.maximumBytes) return false;
    try {
      await this.options.storage.setItem(this.storageKey, serialized);
      this.entries = document.entries.map(clone);
      return true;
    } catch {
      this.unavailable = true;
      return false;
    }
  }

  private async prune(
    entries: WalletCallStatusRecord[],
    nowSeconds: number,
  ): Promise<WalletCallStatusRecord[] | undefined> {
    const retained = entries.filter((entry) => entry.expiresAt > nowSeconds);
    if (retained.length === entries.length) return entries;
    return (await this.replace(retained)) ? retained : undefined;
  }

  private scope(
    candidate: unknown,
    nowSeconds: number,
  ): WalletCallStatusScope | undefined {
    try {
      return createWalletCallStatusScope(candidate, nowSeconds);
    } catch {
      return undefined;
    }
  }

  async admit(
    scopeCandidate: unknown,
    callCount: number,
    requestedId?: string,
  ): Promise<WalletCallStatusAdmission> {
    return this.run(async () => {
      const nowSeconds = this.nowSeconds();
      if (!validClock(nowSeconds)) return { state: "unavailable" };
      const scope = this.scope(scopeCandidate, nowSeconds);
      if (!scope) return { state: "unavailable" };
      const loaded = await this.load();
      if (!loaded) return { state: "unavailable" };
      const entries = await this.prune(loaded, nowSeconds);
      if (!entries) return { state: "unavailable" };
      if (
        entries.length >= this.maximumEntries ||
        entries.filter((entry) => scopeKey(entry) === scopeKey(scope)).length >=
          this.maximumEntriesPerScope
      ) {
        return { state: "capacity" };
      }

      let id = requestedId;
      for (let attempt = 0; attempt < this.maximumIdAttempts; attempt += 1) {
        if (id === undefined) {
          try {
            id = randomId(await this.options.randomBytes(RANDOM_ID_BYTES));
          } catch {
            return { state: "unavailable" };
          }
          if (!id) return { state: "unavailable" };
        }
        let record: WalletCallStatusRecord;
        try {
          record = createPendingWalletCallStatus(
            scope,
            id,
            callCount,
            nowSeconds,
          );
        } catch {
          return { state: "unavailable" };
        }
        const duplicate = entries.some(
          (entry) =>
            entry.topic === scope.topic &&
            entry.account === scope.account &&
            entry.id === record.id,
        );
        if (duplicate) {
          if (requestedId !== undefined) return { state: "duplicate" };
          id = undefined;
          continue;
        }
        if (!(await this.replace([...entries, record]))) {
          return { state: "unavailable" };
        }
        return { state: "admitted", status: walletCallStatusResult(record) };
      }
      return { state: "unavailable" };
    });
  }

  async get(
    scopeCandidate: unknown,
    id: string,
  ): Promise<WalletCallStatusLookup> {
    return this.run(async () => {
      const nowSeconds = this.nowSeconds();
      if (!validClock(nowSeconds)) return { state: "unavailable" };
      const scope = this.scope(scopeCandidate, nowSeconds);
      if (!scope) return { state: "unknown" };
      const loaded = await this.load();
      if (!loaded) return { state: "unavailable" };
      const entries = await this.prune(loaded, nowSeconds);
      if (!entries) return { state: "unavailable" };
      let candidate: WalletCallStatusRecord;
      try {
        candidate = createPendingWalletCallStatus(scope, id, 1, nowSeconds);
      } catch {
        return { state: "unknown" };
      }
      const record = entries.find(
        (entry) => entry.id === candidate.id && sameBatchScope(entry, scope),
      );
      return record
        ? { state: "found", status: walletCallStatusResult(record) }
        : { state: "unknown" };
    });
  }

  async settle(
    scopeCandidate: unknown,
    id: string,
    status: WalletCallTerminalStatusCode,
  ): Promise<WalletCallStatusSettlement> {
    return this.run(async () => {
      const nowSeconds = this.nowSeconds();
      if (!validClock(nowSeconds)) return { state: "unavailable" };
      const loaded = await this.load();
      if (!loaded) return { state: "unavailable" };
      const entries = await this.prune(loaded, nowSeconds);
      if (!entries) return { state: "unavailable" };
      // Settlement has no live request authority. Instead, validate the
      // supplied historical scope against each admitted record's creation
      // time, including its exact captured authority expiry.
      const index = entries.findIndex((entry) => {
        const scope = this.scope(scopeCandidate, entry.createdAt);
        return (
          scope !== undefined &&
          entry.id === id &&
          sameBatchScope(entry, scope) &&
          entry.authorityExpiresAt === scope.authorityExpiresAt
        );
      });
      if (index < 0) return { state: "unknown" };
      const current = entries[index];
      if (!current) return { state: "unknown" };
      const next = transitionWalletCallStatus(current, status, nowSeconds);
      if (!next)
        return { state: "terminal", status: walletCallStatusResult(current) };
      if (next === current) {
        return { state: "terminal", status: walletCallStatusResult(current) };
      }
      const replacement = [...entries];
      replacement[index] = next;
      if (!(await this.replace(replacement))) return { state: "unavailable" };
      return { state: "updated", status: walletCallStatusResult(next) };
    });
  }
}
