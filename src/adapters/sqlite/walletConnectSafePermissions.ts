import type { SQLiteDatabase } from "expo-sqlite";

import {
  createWalletConnectSafePermissionGrant,
  type WalletConnectSafePermissionGrant,
  type WalletConnectSafePermissionMethod,
} from "../../domain/walletConnectSafeMethods";
import type {
  WalletConnectSafeOperationOptions,
  WalletConnectSafePermissionStore as ApplicationPermissionStore,
} from "../../application/walletConnectSafeMethods";
import type { DappGuardrailScope } from "../../domain/dappGuardrail";

export const WALLETCONNECT_SAFE_PERMISSIONS_TABLE =
  "walletconnect_session_permissions";
export const MAX_WALLETCONNECT_SAFE_PERMISSION_GRANTS = 64;
export const MAX_WALLETCONNECT_SAFE_PERMISSION_CHAINS = 32;
export const MAX_WALLETCONNECT_SAFE_PERMISSION_METHODS = 6;

/**
 * These DDL fragments are intentionally exported, not executed here. The sole
 * migration owner must add them alongside the guardrail table and validate the
 * table fragment exactly.
 */
export const CREATE_WALLETCONNECT_SAFE_PERMISSIONS_TABLE_SCHEMA = `
  CREATE TABLE walletconnect_session_permissions (
    session_scope TEXT NOT NULL CHECK (
      length(session_scope) = 78 AND substr(session_scope, 1, 14) = 'wc-session-v1:' AND
      substr(session_scope, 15) NOT GLOB '*[^0-9a-f]*'
    ),
    account TEXT NOT NULL CHECK (
      length(account) = 42 AND substr(account, 1, 2) = '0x' AND
      substr(account, 3) NOT GLOB '*[^0-9a-f]*'
    ),
    grant_version INTEGER NOT NULL CHECK (grant_version = 1),
    chains_json TEXT NOT NULL CHECK (json_valid(chains_json)),
    methods_json TEXT NOT NULL CHECK (json_valid(methods_json)),
    expires_at INTEGER NOT NULL CHECK (expires_at >= 0),
    granted_at INTEGER NOT NULL CHECK (granted_at >= 0 AND granted_at < expires_at),
    PRIMARY KEY (session_scope, account)
  ) STRICT;
`;

export const CREATE_WALLETCONNECT_SAFE_PERMISSIONS_EXPIRY_INDEX_SCHEMA = `
  CREATE INDEX walletconnect_session_permissions_expires_at
    ON walletconnect_session_permissions (expires_at);
`;

export const CREATE_WALLETCONNECT_SAFE_PERMISSIONS_SCHEMA = `
  ${CREATE_WALLETCONNECT_SAFE_PERMISSIONS_TABLE_SCHEMA}
  ${CREATE_WALLETCONNECT_SAFE_PERMISSIONS_EXPIRY_INDEX_SCHEMA}
`;

export const WALLETCONNECT_SAFE_PERMISSION_SCHEMA_COLUMNS = Object.freeze([
  "session_scope",
  "account",
  "grant_version",
  "chains_json",
  "methods_json",
  "expires_at",
  "granted_at",
] as const);

export interface WalletConnectSafePermissionRow {
  readonly session_scope: unknown;
  readonly account: unknown;
  readonly grant_version: unknown;
  readonly chains_json: unknown;
  readonly methods_json: unknown;
  readonly expires_at: unknown;
  readonly granted_at: unknown;
}

export interface StoredWalletConnectSafePermission {
  readonly grant: WalletConnectSafePermissionGrant;
  readonly grantedAt: number;
}

function fail(message: string): never {
  throw new Error(`WalletConnect safe permissions are unavailable: ${message}`);
}

function clock(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) fail("clock");
  return value as number;
}

function signal(options: WalletConnectSafeOperationOptions | undefined) {
  if (options?.signal?.aborted) fail("cancelled");
  return options?.signal;
}

function assertSignal(signalCandidate: AbortSignal | undefined) {
  if (signalCandidate?.aborted) fail("cancelled");
}

function sessionScope(value: unknown): `wc-session-v1:${string}` {
  if (
    typeof value !== "string" ||
    !/^wc-session-v1:[0-9a-f]{64}$/u.test(value)
  ) {
    fail("session scope");
  }
  return value as `wc-session-v1:${string}`;
}

function plainDataRecord(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return fail("record");
  }
  const prototype = Object.getPrototypeOf(value);
  if (
    (prototype !== Object.prototype && prototype !== null) ||
    Object.getOwnPropertySymbols(value).length !== 0 ||
    Object.values(Object.getOwnPropertyDescriptors(value)).some(
      (descriptor) =>
        !descriptor.enumerable || !Object.hasOwn(descriptor, "value"),
    )
  ) {
    return fail("record");
  }
  return value as Record<string, unknown>;
}

function exactRow(value: unknown): WalletConnectSafePermissionRow {
  let record: Record<string, unknown>;
  try {
    record = plainDataRecord(value);
  } catch {
    return fail("row");
  }
  const keys = Object.keys(record);
  if (
    keys.length !== WALLETCONNECT_SAFE_PERMISSION_SCHEMA_COLUMNS.length ||
    keys.some(
      (key) =>
        !WALLETCONNECT_SAFE_PERMISSION_SCHEMA_COLUMNS.includes(
          key as (typeof WALLETCONNECT_SAFE_PERMISSION_SCHEMA_COLUMNS)[number],
        ),
    )
  ) {
    fail("row");
  }
  return record as unknown as WalletConnectSafePermissionRow;
}

function jsonArray(value: unknown, label: string): readonly unknown[] {
  if (typeof value !== "string") fail(label);
  try {
    const parsed = JSON.parse(value);
    if (!Array.isArray(parsed)) fail(label);
    return parsed;
  } catch (error) {
    if (
      error instanceof Error &&
      error.message.startsWith("WalletConnect safe permissions")
    ) {
      throw error;
    }
    return fail(label);
  }
}

function sameArray<T>(left: readonly T[], right: readonly T[]) {
  return (
    left.length === right.length &&
    left.every((value, index) => value === right[index])
  );
}

function canonicalGrant(input: unknown): WalletConnectSafePermissionGrant {
  let record: Record<string, unknown>;
  try {
    record = plainDataRecord(input);
  } catch {
    return fail("grant");
  }
  const keys = Object.keys(record);
  if (
    keys.length !== 6 ||
    ![
      "version",
      "sessionScope",
      "account",
      "chains",
      "methods",
      "expiresAt",
    ].every((key) => Object.hasOwn(record, key))
  ) {
    return fail("grant");
  }
  let grant: WalletConnectSafePermissionGrant;
  try {
    if (record.version !== 1) fail("grant version");
    if (!Array.isArray(record.chains) || !Array.isArray(record.methods)) {
      fail("grant lists");
    }
    if (
      record.chains.length > MAX_WALLETCONNECT_SAFE_PERMISSION_CHAINS ||
      record.methods.length > MAX_WALLETCONNECT_SAFE_PERMISSION_METHODS
    ) {
      fail("grant capacity");
    }
    grant = createWalletConnectSafePermissionGrant({
      sessionScope: sessionScope(record.sessionScope),
      account: record.account as string,
      chains: record.chains as `eip155:${string}`[],
      methods: record.methods as WalletConnectSafePermissionMethod[],
      expiresAt: clock(record.expiresAt),
    });
  } catch (error) {
    if (
      error instanceof Error &&
      error.message.startsWith("WalletConnect safe permissions")
    ) {
      throw error;
    }
    return fail("grant");
  }
  if (
    !sameArray(grant.chains, record.chains as readonly string[]) ||
    !sameArray(grant.methods, record.methods as readonly string[])
  ) {
    return fail("noncanonical grant");
  }
  return grant;
}

function canonicalPrincipal(input: unknown) {
  let record: Record<string, unknown>;
  try {
    record = plainDataRecord(input);
  } catch {
    return fail("scope");
  }
  const keys = Object.keys(record);
  if (
    keys.length !== 2 ||
    !["sessionScope", "account"].every((key) => Object.hasOwn(record, key))
  ) {
    return fail("scope");
  }
  const grant = canonicalGrant({
    version: 1,
    sessionScope: record.sessionScope,
    account: record.account,
    chains: ["eip155:1"],
    methods: ["eth_accounts"],
    expiresAt: Number.MAX_SAFE_INTEGER,
  });
  return Object.freeze({
    sessionScope: grant.sessionScope,
    account: grant.account,
  });
}

/** Decodes every stored field through the domain grant constructor. */
export function decodeWalletConnectSafePermissionRow(
  candidate: unknown,
): StoredWalletConnectSafePermission {
  const row = exactRow(candidate);
  const grantedAt = clock(row.granted_at);
  const grant = canonicalGrant({
    version: row.grant_version,
    sessionScope: row.session_scope,
    account: row.account,
    chains: jsonArray(row.chains_json, "chains JSON"),
    methods: jsonArray(row.methods_json, "methods JSON"),
    expiresAt: row.expires_at,
  });
  if (grantedAt >= grant.expiresAt) fail("grant time order");
  return Object.freeze({ grant, grantedAt });
}

function params(stored: StoredWalletConnectSafePermission) {
  return {
    $sessionScope: stored.grant.sessionScope,
    $account: stored.grant.account,
    $grantVersion: stored.grant.version,
    $chainsJson: JSON.stringify(stored.grant.chains),
    $methodsJson: JSON.stringify(stored.grant.methods),
    $expiresAt: stored.grant.expiresAt,
    $grantedAt: stored.grantedAt,
  };
}

function defaultNowSeconds() {
  return Math.floor(Date.now() / 1_000);
}

function nowSeconds(readNowSeconds: () => number) {
  try {
    return clock(readNowSeconds());
  } catch {
    return fail("clock");
  }
}

export async function purgeExpiredWalletConnectSafePermissionsInTransaction(
  database: SQLiteDatabase,
  nowSeconds: number,
): Promise<number> {
  const now = clock(nowSeconds);
  const result = await database.runAsync(
    `DELETE FROM ${WALLETCONNECT_SAFE_PERMISSIONS_TABLE}
      WHERE expires_at <= $nowSeconds`,
    { $nowSeconds: now },
  );
  if (!Number.isSafeInteger(result.changes) || result.changes < 0) {
    return fail("expiry purge");
  }
  if (result.changes > MAX_WALLETCONNECT_SAFE_PERMISSION_GRANTS) {
    return fail("expiry purge capacity");
  }
  return result.changes;
}

export async function listWalletConnectSafePermissionsInTransaction(
  database: SQLiteDatabase,
  nowSeconds: number,
): Promise<readonly StoredWalletConnectSafePermission[]> {
  await purgeExpiredWalletConnectSafePermissionsInTransaction(
    database,
    nowSeconds,
  );
  const rows = await database.getAllAsync<WalletConnectSafePermissionRow>(
    `SELECT session_scope, account, grant_version, chains_json, methods_json,
            expires_at, granted_at
       FROM ${WALLETCONNECT_SAFE_PERMISSIONS_TABLE}
      ORDER BY session_scope ASC, account ASC
      LIMIT ${MAX_WALLETCONNECT_SAFE_PERMISSION_GRANTS + 1}`,
  );
  if (rows.length > MAX_WALLETCONNECT_SAFE_PERMISSION_GRANTS) {
    return fail("capacity");
  }
  const stored = rows.map(decodeWalletConnectSafePermissionRow);
  const principals = new Set(
    stored.map(({ grant }) => `${grant.sessionScope}:${grant.account}`),
  );
  if (principals.size !== stored.length) return fail("duplicate principal");
  return Object.freeze(stored);
}

export async function listWalletConnectSafePermissions(
  database: SQLiteDatabase,
  nowSeconds = defaultNowSeconds(),
): Promise<readonly StoredWalletConnectSafePermission[]> {
  let stored: readonly StoredWalletConnectSafePermission[] | undefined;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    stored = await listWalletConnectSafePermissionsInTransaction(
      transaction,
      nowSeconds,
    );
  });
  if (!stored) return fail("read");
  return stored;
}

/** Validates all non-expired stored grants and purges expiry in this transaction. */
export async function validateWalletConnectSafePermissionsInTransaction(
  database: SQLiteDatabase,
  nowSeconds: number,
): Promise<void> {
  await listWalletConnectSafePermissionsInTransaction(database, nowSeconds);
}

export async function readWalletConnectSafePermissionInTransaction(
  database: SQLiteDatabase,
  scope: Pick<DappGuardrailScope, "sessionScope" | "account">,
  nowSeconds: number,
): Promise<WalletConnectSafePermissionGrant | undefined> {
  const expected = canonicalPrincipal(scope);
  const all = await listWalletConnectSafePermissionsInTransaction(
    database,
    nowSeconds,
  );
  return all.find(
    ({ grant }) =>
      grant.sessionScope === expected.sessionScope &&
      grant.account === expected.account,
  )?.grant;
}

export async function readWalletConnectSafePermission(
  database: SQLiteDatabase,
  scope: Pick<DappGuardrailScope, "sessionScope" | "account">,
  nowSeconds = defaultNowSeconds(),
): Promise<WalletConnectSafePermissionGrant | undefined> {
  let grant: WalletConnectSafePermissionGrant | undefined;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    grant = await readWalletConnectSafePermissionInTransaction(
      transaction,
      scope,
      nowSeconds,
    );
  });
  return grant;
}

/**
 * This explicitly named API is the only write surface. Composition calls it
 * exclusively after `safeMethods.approve()` receives a UI decision.
 */
export async function saveUserApprovedWalletConnectSafePermissionInTransaction(
  database: SQLiteDatabase,
  candidate: WalletConnectSafePermissionGrant,
  grantedAt: number,
  options?: WalletConnectSafeOperationOptions,
): Promise<WalletConnectSafePermissionGrant> {
  const abortSignal = signal(options);
  assertSignal(abortSignal);
  const grant = canonicalGrant(candidate);
  const acceptedAt = clock(grantedAt);
  if (acceptedAt >= grant.expiresAt) fail("expired grant");
  const all = await listWalletConnectSafePermissionsInTransaction(
    database,
    acceptedAt,
  );
  const existing = all.find(
    ({ grant: current }) =>
      current.sessionScope === grant.sessionScope &&
      current.account === grant.account,
  );
  if (!existing && all.length >= MAX_WALLETCONNECT_SAFE_PERMISSION_GRANTS) {
    fail("capacity");
  }
  const stored = Object.freeze({ grant, grantedAt: acceptedAt });
  assertSignal(abortSignal);
  const result = await database.runAsync(
    `INSERT INTO ${WALLETCONNECT_SAFE_PERMISSIONS_TABLE} (
       session_scope, account, grant_version, chains_json, methods_json,
       expires_at, granted_at
     ) VALUES (
       $sessionScope, $account, $grantVersion, $chainsJson, $methodsJson,
       $expiresAt, $grantedAt
     ) ON CONFLICT(session_scope, account) DO UPDATE SET
       grant_version = excluded.grant_version,
       chains_json = excluded.chains_json,
       methods_json = excluded.methods_json,
       expires_at = excluded.expires_at,
       granted_at = excluded.granted_at`,
    params(stored),
  );
  if (result.changes !== 1) fail("write");
  assertSignal(abortSignal);
  const persisted = await readWalletConnectSafePermissionInTransaction(
    database,
    { sessionScope: grant.sessionScope, account: grant.account },
    acceptedAt,
  );
  if (!persisted || JSON.stringify(persisted) !== JSON.stringify(grant)) {
    return fail("write verification");
  }
  assertSignal(abortSignal);
  return persisted;
}

export async function saveUserApprovedWalletConnectSafePermission(
  database: SQLiteDatabase,
  candidate: WalletConnectSafePermissionGrant,
  grantedAt = defaultNowSeconds(),
): Promise<WalletConnectSafePermissionGrant> {
  let grant: WalletConnectSafePermissionGrant | undefined;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    grant = await saveUserApprovedWalletConnectSafePermissionInTransaction(
      transaction,
      candidate,
      grantedAt,
    );
  });
  if (!grant) return fail("write");
  return grant;
}

/** Transaction-safe pairing with guardrail deletion during WC revocation. */
export async function removeWalletConnectSafePermissionsForSessionScopesInTransaction(
  database: SQLiteDatabase,
  candidates: readonly DappGuardrailScope["sessionScope"][],
): Promise<number> {
  if (
    !Array.isArray(candidates) ||
    candidates.length > MAX_WALLETCONNECT_SAFE_PERMISSION_GRANTS
  ) {
    return fail("session scopes");
  }
  const scopes = candidates.map(sessionScope);
  if (new Set(scopes).size !== scopes.length) fail("duplicate session scope");
  let removed = 0;
  for (const scope of scopes) {
    const result = await database.runAsync(
      `DELETE FROM ${WALLETCONNECT_SAFE_PERMISSIONS_TABLE}
        WHERE session_scope = $sessionScope`,
      { $sessionScope: scope },
    );
    if (!Number.isSafeInteger(result.changes) || result.changes < 0) {
      return fail("session delete");
    }
    removed += result.changes;
  }
  if (removed > MAX_WALLETCONNECT_SAFE_PERMISSION_GRANTS) {
    return fail("session delete capacity");
  }
  return removed;
}

export async function removeWalletConnectSafePermissionsForSessionScopes(
  database: SQLiteDatabase,
  candidates: readonly DappGuardrailScope["sessionScope"][],
): Promise<number> {
  let removed = 0;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    removed =
      await removeWalletConnectSafePermissionsForSessionScopesInTransaction(
        transaction,
        candidates,
      );
  });
  return removed;
}

async function inExclusiveTransaction<T>(
  database: SQLiteDatabase,
  options: WalletConnectSafeOperationOptions | undefined,
  operation: (
    transaction: SQLiteDatabase,
    abortSignal: AbortSignal | undefined,
  ) => Promise<T>,
): Promise<T> {
  const abortSignal = signal(options);
  let completed = false;
  let result!: T;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    assertSignal(abortSignal);
    result = await operation(transaction, abortSignal);
    assertSignal(abortSignal);
    completed = true;
  });
  if (!completed) return fail("transaction");
  return result;
}

/** Application-facing port. It never accepts a raw WalletConnect topic. */
export function createSqliteWalletConnectSafePermissionStore(
  database: SQLiteDatabase,
  readNowSeconds: () => number = defaultNowSeconds,
): ApplicationPermissionStore {
  const store: ApplicationPermissionStore = {
    async read(scope, options) {
      const current = nowSeconds(readNowSeconds);
      return inExclusiveTransaction(
        database,
        options,
        async (transaction, abortSignal) => {
          assertSignal(abortSignal);
          const grant = await readWalletConnectSafePermissionInTransaction(
            transaction,
            scope,
            current,
          );
          assertSignal(abortSignal);
          return grant;
        },
      );
    },
    async saveUserApproved(grant, options) {
      const current = nowSeconds(readNowSeconds);
      return inExclusiveTransaction(
        database,
        options,
        async (transaction, abortSignal) => {
          assertSignal(abortSignal);
          const persisted =
            await saveUserApprovedWalletConnectSafePermissionInTransaction(
              transaction,
              grant,
              current,
              abortSignal === undefined ? undefined : { signal: abortSignal },
            );
          assertSignal(abortSignal);
          return persisted;
        },
      );
    },
  };
  return Object.freeze(store);
}
