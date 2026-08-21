import type { SQLiteDatabase } from "expo-sqlite";

import {
  DAPP_GUARDRAIL_VERSION,
  MAX_DAPP_GUARDRAILS,
  createDappGuardrailPolicy,
  createDappGuardrailScope,
  type DappGuardrailPolicy,
  type DappGuardrailScope,
} from "../../domain/dappGuardrail";
import type {
  SessionGuardrailOperationOptions,
  SessionGuardrailPolicyBody,
  SessionGuardrailStore as ApplicationSessionGuardrailStore,
} from "../../application/sessionGuardrails";

export type {
  SessionGuardrailPolicyBody,
  SessionGuardrailStore,
} from "../../application/sessionGuardrails";

export const SESSION_GUARDRAILS_TABLE = "session_guardrails";

/**
 * This exact DDL belongs in the next public-database migration. The adapter
 * deliberately does not create a table at runtime: an absent or substituted
 * table is unavailable state, not an empty policy set.
 */
export const CREATE_SESSION_GUARDRAILS_SCHEMA = `
  CREATE TABLE session_guardrails (
    session_scope TEXT NOT NULL CHECK (
      length(session_scope) = 78 AND substr(session_scope, 1, 14) = 'wc-session-v1:' AND
      substr(session_scope, 15) NOT GLOB '*[^0-9a-f]*'
    ),
    account TEXT NOT NULL CHECK (
      length(account) = 42 AND substr(account, 1, 2) = '0x' AND
      substr(account, 3) NOT GLOB '*[^0-9a-f]*'
    ),
    chain_id TEXT NOT NULL CHECK (
      length(chain_id) BETWEEN 8 AND 85 AND substr(chain_id, 1, 7) = 'eip155:' AND
      substr(chain_id, 8) NOT GLOB '*[^0-9]*' AND substr(chain_id, 8, 1) <> '0'
    ),
    policy_version INTEGER NOT NULL CHECK (policy_version = 1),
    mode TEXT NOT NULL CHECK (mode IN ('block', 'warn')),
    targets_json TEXT CHECK (targets_json IS NULL OR json_valid(targets_json)),
    spenders_json TEXT CHECK (spenders_json IS NULL OR json_valid(spenders_json)),
    native_value_ceiling TEXT CHECK (
      native_value_ceiling IS NULL OR (
        length(native_value_ceiling) BETWEEN 1 AND 78 AND
        native_value_ceiling NOT GLOB '*[^0-9]*' AND
        (native_value_ceiling = '0' OR substr(native_value_ceiling, 1, 1) <> '0')
      )
    ),
    token_ceilings_json TEXT CHECK (
      token_ceilings_json IS NULL OR json_valid(token_ceilings_json)
    ),
    expires_at INTEGER CHECK (expires_at IS NULL OR expires_at >= 0),
    created_at INTEGER NOT NULL CHECK (created_at >= 0),
    updated_at INTEGER NOT NULL CHECK (updated_at >= created_at),
    revision INTEGER NOT NULL CHECK (revision > 0),
    PRIMARY KEY (session_scope, account, chain_id)
  ) STRICT;
`;

/** Columns and normalized DDL which the owning migration must validate exactly. */
export const SESSION_GUARDRAIL_SCHEMA_COLUMNS = Object.freeze([
  "session_scope",
  "account",
  "chain_id",
  "policy_version",
  "mode",
  "targets_json",
  "spenders_json",
  "native_value_ceiling",
  "token_ceilings_json",
  "expires_at",
  "created_at",
  "updated_at",
  "revision",
] as const);

export interface SaveSessionGuardrailInput {
  readonly scope: DappGuardrailScope;
  readonly body: SessionGuardrailPolicyBody;
  readonly nowSeconds: number;
}

interface SessionGuardrailRow {
  readonly session_scope: unknown;
  readonly account: unknown;
  readonly chain_id: unknown;
  readonly policy_version: unknown;
  readonly mode: unknown;
  readonly targets_json: unknown;
  readonly spenders_json: unknown;
  readonly native_value_ceiling: unknown;
  readonly token_ceilings_json: unknown;
  readonly expires_at: unknown;
  readonly created_at: unknown;
  readonly updated_at: unknown;
  readonly revision: unknown;
}

const listeners = new Set<() => void>();

function fail(message: string): never {
  throw new Error(`Session guardrails are unavailable: ${message}`);
}

function assertSignal(options: SessionGuardrailOperationOptions | undefined) {
  if (options?.signal?.aborted) fail("cancelled");
}

function object(value: unknown): Record<string, unknown> {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    (Object.getPrototypeOf(value) !== Object.prototype &&
      Object.getPrototypeOf(value) !== null) ||
    Object.getOwnPropertySymbols(value).length !== 0
  ) {
    return fail("policy body");
  }
  for (const descriptor of Object.values(
    Object.getOwnPropertyDescriptors(value),
  )) {
    if (!descriptor.enumerable || !Object.hasOwn(descriptor, "value")) {
      return fail("policy body");
    }
  }
  return value as Record<string, unknown>;
}

function scope(value: unknown): DappGuardrailScope {
  try {
    return createDappGuardrailScope(value);
  } catch {
    return fail("scope");
  }
}

function sessionScope(value: unknown): DappGuardrailScope["sessionScope"] {
  try {
    return createDappGuardrailScope({
      sessionScope: value,
      account: "0x0000000000000000000000000000000000000001",
      chainId: "eip155:1",
    }).sessionScope;
  } catch {
    return fail("session scope");
  }
}

function json(value: unknown, label: string): unknown {
  if (value === null) return undefined;
  if (typeof value !== "string") return fail(label);
  try {
    return JSON.parse(value);
  } catch {
    return fail(label);
  }
}

function rowPolicy(row: SessionGuardrailRow): DappGuardrailPolicy {
  try {
    const policy = createDappGuardrailPolicy({
      version: row.policy_version,
      sessionScope: row.session_scope,
      account: row.account,
      chainId: row.chain_id,
      mode: row.mode,
      ...(row.targets_json !== null && {
        targets: json(row.targets_json, "targets"),
      }),
      ...(row.spenders_json !== null && {
        spenders: json(row.spenders_json, "spenders"),
      }),
      ...(row.native_value_ceiling !== null && {
        nativeValueCeiling: row.native_value_ceiling,
      }),
      ...(row.token_ceilings_json !== null && {
        tokenCeilings: json(row.token_ceilings_json, "token ceilings"),
      }),
      ...(row.expires_at !== null && { expiresAt: row.expires_at }),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      revision: row.revision,
    });
    if (policy.version !== DAPP_GUARDRAIL_VERSION) return fail("version");
    return policy;
  } catch {
    return fail("stored policy");
  }
}

function body(value: unknown): SessionGuardrailPolicyBody {
  const candidate = object(value);
  const keys = Object.keys(candidate);
  const allowed = [
    "mode",
    "targets",
    "spenders",
    "nativeValueCeiling",
    "tokenCeilings",
    "expiresAt",
  ];
  if (
    keys.length === 0 ||
    keys.some((key) => !allowed.includes(key)) ||
    !Object.hasOwn(candidate, "mode")
  ) {
    return fail("policy body");
  }
  return Object.freeze({
    mode: candidate.mode as SessionGuardrailPolicyBody["mode"],
    ...(Object.hasOwn(candidate, "targets") && { targets: candidate.targets }),
    ...(Object.hasOwn(candidate, "spenders") && {
      spenders: candidate.spenders,
    }),
    ...(Object.hasOwn(candidate, "nativeValueCeiling") && {
      nativeValueCeiling: candidate.nativeValueCeiling,
    }),
    ...(Object.hasOwn(candidate, "tokenCeilings") && {
      tokenCeilings: candidate.tokenCeilings,
    }),
    ...(Object.hasOwn(candidate, "expiresAt") && {
      expiresAt: candidate.expiresAt,
    }),
  }) as SessionGuardrailPolicyBody;
}

function policyFromBody(
  canonicalScope: DappGuardrailScope,
  candidateBody: SessionGuardrailPolicyBody,
  nowSeconds: unknown,
  previous: DappGuardrailPolicy | undefined,
): DappGuardrailPolicy {
  const now = nowSeconds;
  if (!Number.isSafeInteger(now) || (now as number) < 0) {
    return fail("clock");
  }
  if (previous && (now as number) < previous.updatedAt) {
    return fail("clock moved backwards");
  }
  try {
    return createDappGuardrailPolicy({
      ...candidateBody,
      version: DAPP_GUARDRAIL_VERSION,
      ...canonicalScope,
      createdAt: previous?.createdAt ?? now,
      updatedAt: now,
      revision: (previous?.revision ?? 0) + 1,
    });
  } catch {
    return fail("policy body");
  }
}

function writeParameters(policy: DappGuardrailPolicy) {
  return {
    $sessionScope: policy.sessionScope,
    $account: policy.account,
    $chainId: policy.chainId,
    $policyVersion: policy.version,
    $mode: policy.mode,
    $targetsJson:
      policy.targets === undefined ? null : JSON.stringify(policy.targets),
    $spendersJson:
      policy.spenders === undefined ? null : JSON.stringify(policy.spenders),
    $nativeValueCeiling: policy.nativeValueCeiling ?? null,
    $tokenCeilingsJson:
      policy.tokenCeilings === undefined
        ? null
        : JSON.stringify(policy.tokenCeilings),
    $expiresAt: policy.expiresAt ?? null,
    $createdAt: policy.createdAt,
    $updatedAt: policy.updatedAt,
    $revision: policy.revision,
  };
}

function updateParameters(
  policy: DappGuardrailPolicy,
  previousRevision: number,
) {
  const values = writeParameters(policy);
  return {
    $sessionScope: values.$sessionScope,
    $account: values.$account,
    $chainId: values.$chainId,
    $policyVersion: values.$policyVersion,
    $mode: values.$mode,
    $targetsJson: values.$targetsJson,
    $spendersJson: values.$spendersJson,
    $nativeValueCeiling: values.$nativeValueCeiling,
    $tokenCeilingsJson: values.$tokenCeilingsJson,
    $expiresAt: values.$expiresAt,
    $updatedAt: values.$updatedAt,
    $revision: values.$revision,
    $previousRevision: previousRevision,
  };
}

function sameScope(left: DappGuardrailScope, right: DappGuardrailScope) {
  return (
    left.sessionScope === right.sessionScope &&
    left.account === right.account &&
    left.chainId === right.chainId
  );
}

/** Post-commit process-local refresh signal; listeners must re-read SQLite. */
export function subscribeToSessionGuardrails(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Call only after a caller-owned transaction that changed guardrail rows commits. */
export function notifySessionGuardrailsChanged() {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // A presentation refresh cannot obstruct other refresh listeners.
    }
  }
}

export async function listSessionGuardrailsInTransaction(
  database: SQLiteDatabase,
): Promise<readonly DappGuardrailPolicy[]> {
  const rows = await database.getAllAsync<SessionGuardrailRow>(
    `SELECT session_scope, account, chain_id, policy_version, mode, targets_json,
            spenders_json, native_value_ceiling, token_ceilings_json, expires_at,
            created_at, updated_at, revision
       FROM ${SESSION_GUARDRAILS_TABLE}
      ORDER BY session_scope ASC, account ASC, chain_id ASC
      LIMIT ${MAX_DAPP_GUARDRAILS + 1}`,
  );
  if (rows.length > MAX_DAPP_GUARDRAILS) return fail("capacity");
  const policies = rows.map(rowPolicy);
  const scopes = new Set(
    policies.map(
      (policy) => `${policy.sessionScope}:${policy.account}:${policy.chainId}`,
    ),
  );
  if (scopes.size !== policies.length) return fail("duplicate scope");
  return Object.freeze(policies);
}

export async function listSessionGuardrails(
  database: SQLiteDatabase,
): Promise<readonly DappGuardrailPolicy[]> {
  return listSessionGuardrailsInTransaction(database);
}

export async function readSessionGuardrailInTransaction(
  database: SQLiteDatabase,
  candidate: unknown,
): Promise<DappGuardrailPolicy | undefined> {
  const expected = scope(candidate);
  const policies = await listSessionGuardrailsInTransaction(database);
  return policies.find((policy) => sameScope(policy, expected));
}

export async function readSessionGuardrail(
  database: SQLiteDatabase,
  candidate: unknown,
): Promise<DappGuardrailPolicy | undefined> {
  return readSessionGuardrailInTransaction(database, candidate);
}

export async function saveSessionGuardrailInTransaction(
  database: SQLiteDatabase,
  input: SaveSessionGuardrailInput,
  options?: SessionGuardrailOperationOptions,
): Promise<DappGuardrailPolicy> {
  assertSignal(options);
  const canonicalScope = scope(input.scope);
  const canonicalBody = body(input.body);
  const current = await readSessionGuardrailInTransaction(
    database,
    canonicalScope,
  );
  const policy = policyFromBody(
    canonicalScope,
    canonicalBody,
    input.nowSeconds,
    current,
  );
  const all = await listSessionGuardrailsInTransaction(database);
  if (!current && all.length === MAX_DAPP_GUARDRAILS) return fail("capacity");
  assertSignal(options);
  if (!current) {
    const result = await database.runAsync(
      `INSERT INTO ${SESSION_GUARDRAILS_TABLE} (
         session_scope, account, chain_id, policy_version, mode, targets_json,
         spenders_json, native_value_ceiling, token_ceilings_json, expires_at,
         created_at, updated_at, revision
       ) VALUES (
         $sessionScope, $account, $chainId, $policyVersion, $mode, $targetsJson,
         $spendersJson, $nativeValueCeiling, $tokenCeilingsJson, $expiresAt,
         $createdAt, $updatedAt, $revision
       )`,
      writeParameters(policy),
    );
    if (result.changes !== 1) return fail("insert");
    assertSignal(options);
  } else {
    const result = await database.runAsync(
      `UPDATE ${SESSION_GUARDRAILS_TABLE}
          SET policy_version = $policyVersion, mode = $mode,
              targets_json = $targetsJson, spenders_json = $spendersJson,
              native_value_ceiling = $nativeValueCeiling,
              token_ceilings_json = $tokenCeilingsJson, expires_at = $expiresAt,
              updated_at = $updatedAt, revision = $revision
        WHERE session_scope = $sessionScope AND account = $account AND chain_id = $chainId
          AND revision = $previousRevision`,
      updateParameters(policy, current.revision),
    );
    if (result.changes !== 1) return fail("concurrent update");
    assertSignal(options);
  }
  const persisted = await readSessionGuardrailInTransaction(
    database,
    canonicalScope,
  );
  if (!persisted || persisted.revision !== policy.revision)
    return fail("write");
  assertSignal(options);
  return persisted;
}

export async function saveSessionGuardrail(
  database: SQLiteDatabase,
  input: SaveSessionGuardrailInput,
  options?: SessionGuardrailOperationOptions,
): Promise<DappGuardrailPolicy> {
  assertSignal(options);
  let persisted: DappGuardrailPolicy | undefined;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    assertSignal(options);
    persisted = await saveSessionGuardrailInTransaction(
      transaction,
      input,
      options,
    );
    assertSignal(options);
  });
  if (!persisted) return fail("write");
  notifySessionGuardrailsChanged();
  return persisted;
}

export async function removeSessionGuardrailInTransaction(
  database: SQLiteDatabase,
  candidate: unknown,
): Promise<boolean> {
  const canonicalScope = scope(candidate);
  const result = await database.runAsync(
    `DELETE FROM ${SESSION_GUARDRAILS_TABLE}
      WHERE session_scope = $sessionScope AND account = $account AND chain_id = $chainId`,
    {
      $sessionScope: canonicalScope.sessionScope,
      $account: canonicalScope.account,
      $chainId: canonicalScope.chainId,
    },
  );
  if (result.changes !== 0 && result.changes !== 1) return fail("delete");
  return result.changes === 1;
}

export async function removeSessionGuardrail(
  database: SQLiteDatabase,
  candidate: unknown,
): Promise<boolean> {
  let changed = false;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    changed = await removeSessionGuardrailInTransaction(transaction, candidate);
  });
  if (changed) notifySessionGuardrailsChanged();
  return changed;
}

/**
 * Deletes every scoped policy in one durable transaction.  Revocation callers
 * invoke this before tombstoning WalletConnect topics, so a reconnect gets a
 * new hash and can never inherit the deleted policy.
 */
export async function removeSessionGuardrailsForSessionScopesInTransaction(
  database: SQLiteDatabase,
  candidates: readonly DappGuardrailScope["sessionScope"][],
): Promise<number> {
  const scopes = candidates.map(sessionScope);
  const unique = new Set(scopes);
  if (unique.size !== scopes.length) return fail("duplicate session scope");
  let removed = 0;
  for (const entry of unique) {
    const result = await database.runAsync(
      `DELETE FROM ${SESSION_GUARDRAILS_TABLE} WHERE session_scope = $sessionScope`,
      { $sessionScope: entry },
    );
    if (!Number.isSafeInteger(result.changes) || result.changes < 0) {
      return fail("session delete");
    }
    removed += result.changes;
  }
  if (removed > MAX_DAPP_GUARDRAILS) return fail("session delete capacity");
  return removed;
}

export async function removeSessionGuardrailsForSessionScopes(
  database: SQLiteDatabase,
  candidates: readonly DappGuardrailScope["sessionScope"][],
): Promise<number> {
  let removed = 0;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    removed = await removeSessionGuardrailsForSessionScopesInTransaction(
      transaction,
      candidates,
    );
  });
  if (removed > 0) notifySessionGuardrailsChanged();
  return removed;
}

/** Narrow application port; raw WalletConnect topics cannot cross into SQLite. */
export function createSqliteSessionGuardrailStore(
  database: SQLiteDatabase,
): ApplicationSessionGuardrailStore {
  return Object.freeze({
    read: (candidate: DappGuardrailScope) =>
      readSessionGuardrail(database, candidate),
    save: (
      input: SaveSessionGuardrailInput,
      options?: SessionGuardrailOperationOptions,
    ) => saveSessionGuardrail(database, input, options),
    remove: (candidate: DappGuardrailScope) =>
      removeSessionGuardrail(database, candidate),
    removeForSessionScopes: (
      candidates: readonly DappGuardrailScope["sessionScope"][],
    ) => removeSessionGuardrailsForSessionScopes(database, candidates),
  });
}
