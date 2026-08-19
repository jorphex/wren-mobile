/**
 * Durable request settlement state for WalletConnect JSON-RPC requests.
 *
 * This deliberately has no AsyncStorage dependency: the app supplies the small
 * port below.  A journal instance serializes its own transitions.  Storage must
 * provide atomic replacement for a single key (which AsyncStorage's setItem
 * does); callers must share one journal instance for a given key.
 */

const DEFAULT_STORAGE_KEY = "wren.walletconnect.request-journal.v1";
const DEFAULT_MAX_ENTRIES = 4_096;
const DEFAULT_MAX_ENTRIES_PER_TOPIC = 64;
const MAX_RETENTION_SECONDS = 15 * 60;
const MAX_RESPONSE_BYTES = 16 * 1_024;
const MAX_ERROR_MESSAGE_LENGTH = 1_024;
const TOPIC = /^[0-9a-f]{64}$/;
const FINGERPRINT = /^(?:0x)?[0-9a-f]{64}$/i;

export interface AsyncStringKeyValueStore {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

export interface WalletConnectRequestIdentity {
  readonly topic: string;
  readonly id: number;
  /** SHA-256 (or equivalent) of the canonical request bytes, as 32-byte hex. */
  readonly fingerprint: string;
  /** WalletConnect request expiry as Unix seconds. */
  readonly expiresAt: number;
}

export type JournalClaim =
  | { readonly state: "new" }
  | { readonly state: "indeterminate" }
  | { readonly state: "terminal"; readonly response: JsonRpcResponse }
  | { readonly state: "settled" }
  | { readonly state: "conflict" }
  | { readonly state: "capacity" }
  | { readonly state: "unavailable" };

export type TerminalRecordResult =
  | { readonly state: "recorded" }
  | { readonly state: "terminal" }
  | { readonly state: "settled" }
  | { readonly state: "missing" }
  | { readonly state: "conflict" }
  | { readonly state: "invalid-response" }
  | { readonly state: "unavailable" };

export type JournalClearResult =
  { readonly state: "cleared" } | { readonly state: "unavailable" };

export interface JsonRpcError {
  readonly code: number;
  readonly message: string;
  readonly data?: unknown;
}

/** A JSON-RPC 2.0 response accepted for durable replay. */
export type JsonRpcResponse =
  | {
      readonly jsonrpc: "2.0";
      readonly id: number;
      readonly result: unknown;
      readonly error?: never;
      readonly [key: string]: unknown;
    }
  | {
      readonly jsonrpc: "2.0";
      readonly id: number;
      readonly result?: never;
      readonly error: JsonRpcError;
      readonly [key: string]: unknown;
    };

export interface SettlementLease {
  /** The exact validated response that must be sent. */
  readonly response: JsonRpcResponse;
  /**
   * Call exactly once after transport delivery. `true` durably records settled;
   * `false` releases the in-memory lease and leaves the terminal response for
   * retry. A failed durable write also leaves it terminal.
   */
  settle(delivered: boolean): Promise<boolean>;
}

export interface PendingSettlement extends WalletConnectRequestIdentity {
  readonly response: JsonRpcResponse;
}

export interface WalletConnectRequestJournalOptions {
  readonly storage: AsyncStringKeyValueStore;
  readonly storageKey?: string;
  readonly maximumEntries?: number;
  readonly maximumEntriesPerTopic?: number;
  readonly nowSeconds?: () => number;
}

type EntryState = "reviewing" | "terminal" | "settled";

interface JournalEntry {
  readonly topic: string;
  readonly id: number;
  readonly fingerprint: string;
  readonly createdAt: number;
  readonly expiresAt: number;
  readonly state: EntryState;
  readonly response?: JsonRpcResponse;
}

interface StoredJournal {
  readonly version: 1;
  readonly entries: readonly JournalEntry[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validNonnegativeSafeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function canonicalFingerprint(value: string) {
  if (!FINGERPRINT.test(value)) return undefined;
  return value.replace(/^0x/i, "").toLowerCase();
}

function identityKey(topic: string, id: number) {
  return `${topic}:${id}`;
}

function validIdentity(input: WalletConnectRequestIdentity) {
  const fingerprint = canonicalFingerprint(input.fingerprint);
  if (
    !TOPIC.test(input.topic) ||
    !validNonnegativeSafeInteger(input.id) ||
    !validNonnegativeSafeInteger(input.expiresAt) ||
    !fingerprint
  ) {
    return undefined;
  }
  return { ...input, fingerprint };
}

function cloneResponse(
  value: unknown,
  expectedId: number,
): JsonRpcResponse | undefined {
  if (!isRecord(value)) return undefined;
  if (value.jsonrpc !== "2.0" || value.id !== expectedId) return undefined;

  const hasResult = Object.hasOwn(value, "result");
  const hasError = Object.hasOwn(value, "error");
  if (hasResult === hasError) return undefined;
  if (hasError) {
    if (!isRecord(value.error)) return undefined;
    if (
      !Number.isSafeInteger(value.error.code) ||
      typeof value.error.message !== "string" ||
      value.error.message.length > MAX_ERROR_MESSAGE_LENGTH
    ) {
      return undefined;
    }
  }

  try {
    const serialized = JSON.stringify(value);
    if (
      !serialized ||
      new TextEncoder().encode(serialized).byteLength > MAX_RESPONSE_BYTES
    ) {
      return undefined;
    }
    const cloned: unknown = JSON.parse(serialized);
    if (
      !isRecord(cloned) ||
      cloned.jsonrpc !== "2.0" ||
      cloned.id !== expectedId
    ) {
      return undefined;
    }
    // JSON.stringify can discard unsupported nested values, so validate the
    // persisted representation as well as the caller's object.
    const persistedHasResult = Object.hasOwn(cloned, "result");
    const persistedHasError = Object.hasOwn(cloned, "error");
    if (persistedHasResult === persistedHasError) return undefined;
    if (persistedHasError && !isRecord(cloned.error)) return undefined;
    return cloned as JsonRpcResponse;
  } catch {
    return undefined;
  }
}

function validateEntry(
  value: unknown,
  maximumRetentionSeconds: number,
): JournalEntry | undefined {
  if (!isRecord(value)) return undefined;
  const topic = value.topic;
  const id = value.id;
  const createdAt = value.createdAt;
  const expiresAt = value.expiresAt;
  const state = value.state;
  if (
    typeof topic !== "string" ||
    !TOPIC.test(topic) ||
    !validNonnegativeSafeInteger(id) ||
    typeof value.fingerprint !== "string" ||
    !validNonnegativeSafeInteger(createdAt) ||
    !validNonnegativeSafeInteger(expiresAt) ||
    expiresAt < createdAt ||
    expiresAt - createdAt > maximumRetentionSeconds ||
    (state !== "reviewing" && state !== "terminal" && state !== "settled")
  ) {
    return undefined;
  }
  const fingerprint = canonicalFingerprint(value.fingerprint);
  if (!fingerprint) return undefined;

  if (state === "terminal") {
    const response = cloneResponse(value.response, id);
    if (!response) return undefined;
    return {
      topic,
      id,
      fingerprint,
      createdAt,
      expiresAt,
      state: "terminal",
      response,
    };
  }
  if (Object.hasOwn(value, "response")) return undefined;
  return {
    topic,
    id,
    fingerprint,
    createdAt,
    expiresAt,
    state,
  };
}

function parseJournal(
  serialized: string,
  maximumEntries: number,
  maximumEntriesPerTopic: number,
  maximumRetentionSeconds: number,
): JournalEntry[] | undefined {
  try {
    const parsed: unknown = JSON.parse(serialized);
    if (
      !isRecord(parsed) ||
      parsed.version !== 1 ||
      !Array.isArray(parsed.entries)
    ) {
      return undefined;
    }
    if (parsed.entries.length > maximumEntries) return undefined;
    const identities = new Set<string>();
    const entriesPerTopic = new Map<string, number>();
    const entries: JournalEntry[] = [];
    for (const candidate of parsed.entries) {
      const entry = validateEntry(candidate, maximumRetentionSeconds);
      if (!entry) return undefined;
      const key = identityKey(entry.topic, entry.id);
      if (identities.has(key)) return undefined;
      identities.add(key);
      const topicCount = (entriesPerTopic.get(entry.topic) ?? 0) + 1;
      if (topicCount > maximumEntriesPerTopic) return undefined;
      entriesPerTopic.set(entry.topic, topicCount);
      entries.push(entry);
    }
    return entries;
  } catch {
    return undefined;
  }
}

function cloneEntries(entries: readonly JournalEntry[]) {
  return entries.map((entry) => ({ ...entry }));
}

export class WalletConnectRequestJournal {
  private readonly storageKey: string;
  private readonly maximumEntries: number;
  private readonly maximumEntriesPerTopic: number;
  private readonly nowSeconds: () => number;
  private entries: JournalEntry[] | undefined;
  private unavailable = false;
  private transition: Promise<void> = Promise.resolve();
  private readonly settlementLeases = new Set<string>();

  constructor(private readonly options: WalletConnectRequestJournalOptions) {
    this.storageKey = options.storageKey ?? DEFAULT_STORAGE_KEY;
    this.maximumEntries = options.maximumEntries ?? DEFAULT_MAX_ENTRIES;
    this.maximumEntriesPerTopic =
      options.maximumEntriesPerTopic ?? DEFAULT_MAX_ENTRIES_PER_TOPIC;
    this.nowSeconds =
      options.nowSeconds ?? (() => Math.floor(Date.now() / 1_000));
    if (
      !this.storageKey ||
      !Number.isSafeInteger(this.maximumEntries) ||
      this.maximumEntries < 1 ||
      !Number.isSafeInteger(this.maximumEntriesPerTopic) ||
      this.maximumEntriesPerTopic < 1 ||
      this.maximumEntriesPerTopic > this.maximumEntries
    ) {
      throw new Error("Invalid WalletConnect request journal options");
    }
  }

  private run<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.transition.then(operation, operation);
    this.transition = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private async load(): Promise<JournalEntry[] | undefined> {
    if (this.unavailable) return undefined;
    if (this.entries) return this.entries;
    try {
      const serialized = await this.options.storage.getItem(this.storageKey);
      const entries = serialized
        ? parseJournal(
            serialized,
            this.maximumEntries,
            this.maximumEntriesPerTopic,
            MAX_RETENTION_SECONDS,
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

  private async replace(entries: JournalEntry[]) {
    const document: StoredJournal = { version: 1, entries };
    try {
      await this.options.storage.setItem(
        this.storageKey,
        JSON.stringify(document),
      );
      this.entries = entries;
      return true;
    } catch {
      this.unavailable = true;
      return false;
    }
  }

  private async prune(entries: JournalEntry[], now: number) {
    const retained = entries.filter((entry) => entry.expiresAt > now);
    if (retained.length === entries.length) return entries;
    return (await this.replace(retained)) ? retained : undefined;
  }

  async claim(input: WalletConnectRequestIdentity): Promise<JournalClaim> {
    const identity = validIdentity(input);
    if (!identity) return { state: "unavailable" };
    return this.run(async () => {
      const now = this.nowSeconds();
      if (!validNonnegativeSafeInteger(now) || identity.expiresAt <= now) {
        return { state: "unavailable" };
      }
      const loaded = await this.load();
      if (!loaded) return { state: "unavailable" };
      const entries = await this.prune(loaded, now);
      if (!entries) return { state: "unavailable" };
      const key = identityKey(identity.topic, identity.id);
      const existing = entries.find(
        (entry) => identityKey(entry.topic, entry.id) === key,
      );
      if (existing) {
        if (existing.fingerprint !== identity.fingerprint)
          return { state: "conflict" };
        if (existing.state === "reviewing") return { state: "indeterminate" };
        if (existing.state === "settled") return { state: "settled" };
        return { state: "terminal", response: existing.response! };
      }
      const topicEntries = entries.filter(
        (entry) => entry.topic === identity.topic,
      );
      if (
        entries.length >= this.maximumEntries ||
        topicEntries.length >= this.maximumEntriesPerTopic
      ) {
        return { state: "capacity" };
      }
      const expiresAt = Math.min(
        identity.expiresAt,
        now + MAX_RETENTION_SECONDS,
      );
      const next = [
        ...cloneEntries(entries),
        {
          topic: identity.topic,
          id: identity.id,
          fingerprint: identity.fingerprint,
          createdAt: now,
          expiresAt,
          state: "reviewing" as const,
        },
      ];
      return (await this.replace(next))
        ? { state: "new" }
        : { state: "unavailable" };
    });
  }

  async recordTerminal(
    input: WalletConnectRequestIdentity,
    response: unknown,
  ): Promise<TerminalRecordResult> {
    const identity = validIdentity(input);
    if (!identity) return { state: "unavailable" };
    const validResponse = cloneResponse(response, identity.id);
    if (!validResponse) return { state: "invalid-response" };
    return this.run(async () => {
      const loaded = await this.load();
      if (!loaded) return { state: "unavailable" };
      const entries = await this.prune(loaded, this.nowSeconds());
      if (!entries) return { state: "unavailable" };
      const index = entries.findIndex(
        (entry) => entry.topic === identity.topic && entry.id === identity.id,
      );
      if (index < 0) return { state: "missing" };
      const current = entries[index]!;
      if (current.fingerprint !== identity.fingerprint)
        return { state: "conflict" };
      if (current.state === "settled") return { state: "settled" };
      if (current.state === "terminal") return { state: "terminal" };
      const next = cloneEntries(entries);
      next[index] = { ...current, state: "terminal", response: validResponse };
      return (await this.replace(next))
        ? { state: "recorded" }
        : { state: "unavailable" };
    });
  }

  async beginSettlement(
    input: WalletConnectRequestIdentity,
  ): Promise<SettlementLease | undefined> {
    const identity = validIdentity(input);
    if (!identity) return undefined;
    return this.run(async () => {
      const loaded = await this.load();
      if (!loaded) return undefined;
      const entries = await this.prune(loaded, this.nowSeconds());
      if (!entries) return undefined;
      const key = identityKey(identity.topic, identity.id);
      const current = entries.find(
        (entry) => identityKey(entry.topic, entry.id) === key,
      );
      if (
        !current ||
        current.fingerprint !== identity.fingerprint ||
        current.state !== "terminal" ||
        !current.response ||
        this.settlementLeases.has(key)
      ) {
        return undefined;
      }
      this.settlementLeases.add(key);
      let finished = false;
      const response = current.response;
      return Object.freeze({
        response,
        settle: async (delivered: boolean) => {
          if (finished) return false;
          finished = true;
          return this.finishSettlement(key, identity.fingerprint, delivered);
        },
      });
    });
  }

  async listPendingSettlements(): Promise<
    readonly PendingSettlement[] | undefined
  > {
    return this.run(async () => {
      const loaded = await this.load();
      if (!loaded) return undefined;
      const entries = await this.prune(loaded, this.nowSeconds());
      if (!entries) return undefined;
      return Object.freeze(
        entries
          .filter(
            (entry): entry is JournalEntry & { response: JsonRpcResponse } =>
              entry.state === "terminal" && entry.response !== undefined,
          )
          .sort(
            (left, right) =>
              left.createdAt - right.createdAt || left.id - right.id,
          )
          .map((entry) =>
            Object.freeze({
              topic: entry.topic,
              id: entry.id,
              fingerprint: entry.fingerprint,
              expiresAt: entry.expiresAt,
              response: entry.response,
            }),
          ),
      );
    });
  }

  private async finishSettlement(
    key: string,
    fingerprint: string,
    delivered: boolean,
  ) {
    return this.run(async () => {
      try {
        if (!delivered) return false;
        const loaded = await this.load();
        if (!loaded) return false;
        const entries = await this.prune(loaded, this.nowSeconds());
        if (!entries) return false;
        const index = entries.findIndex(
          (entry) => identityKey(entry.topic, entry.id) === key,
        );
        if (
          index < 0 ||
          entries[index]!.fingerprint !== fingerprint ||
          entries[index]!.state !== "terminal"
        ) {
          return false;
        }
        const next = cloneEntries(entries);
        const current = next[index]!;
        const { response: _response, ...withoutResponse } = current;
        next[index] = { ...withoutResponse, state: "settled" };
        return this.replace(next);
      } finally {
        this.settlementLeases.delete(key);
      }
    });
  }

  async clearTopic(topic: string): Promise<JournalClearResult> {
    if (!TOPIC.test(topic)) return { state: "unavailable" };
    return this.run(async () => {
      const loaded = await this.load();
      if (!loaded) return { state: "unavailable" };
      const next = loaded.filter((entry) => entry.topic !== topic);
      if (next.length === loaded.length) return { state: "cleared" };
      return (await this.replace(next))
        ? { state: "cleared" }
        : { state: "unavailable" };
    });
  }
}
