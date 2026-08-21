import { getAddress, keccak256, toUtf8Bytes } from "ethers";

/** Persisted policy schema; policy itself is never signing authority. */
export const DAPP_GUARDRAIL_VERSION = 1 as const;
export const MAX_DAPP_GUARDRAILS = 64;
export const MAX_DAPP_GUARDRAIL_LIST_ENTRIES = 64;

const ADDRESS = /^0x[0-9a-fA-F]{40}$/u;
const EIP155 = /^eip155:([1-9][0-9]{0,77})$/u;
const UINT = /^(?:0|[1-9][0-9]{0,77})$/u;
const WALLETCONNECT_TOPIC = /^[0-9a-f]{64}$/u;
const WALLETCONNECT_SESSION_SCOPE = /^wc-session-v1:[0-9a-f]{64}$/u;
const MAX_UINT256 = (1n << 256n) - 1n;

export interface DappGuardrailScope {
  /**
   * One exact active WalletConnect session, represented as a one-way local hash
   * of its topic. It is intentionally not a dapp identity and never survives a
   * reconnect; policy persistence must delete it during topic revocation.
   */
  readonly sessionScope: `wc-session-v1:${string}`;
  readonly account: string;
  readonly chainId: `eip155:${string}`;
}

export interface DappGuardrailTokenCeiling {
  readonly token: string;
  readonly amount: string;
}

export interface DappGuardrailPolicy extends DappGuardrailScope {
  readonly version: typeof DAPP_GUARDRAIL_VERSION;
  readonly mode: "block" | "warn";
  /** Present empty list means deny every target. */
  readonly targets?: readonly string[];
  /** Present empty list means deny every spender. */
  readonly spenders?: readonly string[];
  readonly nativeValueCeiling?: string;
  /** Present empty list means no token amount is allowed. */
  readonly tokenCeilings?: readonly DappGuardrailTokenCeiling[];
  readonly expiresAt?: number;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly revision: number;
}

export type DappGuardrailUnverifiable =
  "targets" | "native-value" | "token-amounts" | "spenders";

export interface DappGuardrailTokenAmount {
  readonly token: string;
  readonly amount: string;
}

/** A normalized, bounded intent projection. It is not a contract-semantics claim. */
export interface DappGuardrailIntent {
  readonly targets: readonly string[];
  readonly nativeValue: string;
  readonly tokenAmounts: readonly DappGuardrailTokenAmount[];
  readonly spenders: readonly string[];
  readonly unverifiable: readonly DappGuardrailUnverifiable[];
}

export type DappGuardrailViolationCode =
  | "expired"
  | "targets-unverifiable"
  | "target-not-allowed"
  | "native-value-unverifiable"
  | "native-value-exceeded"
  | "token-amounts-unverifiable"
  | "token-not-allowed"
  | "token-amount-exceeded"
  | "spenders-unverifiable"
  | "spender-not-allowed";

export interface DappGuardrailViolation {
  readonly code: DappGuardrailViolationCode;
  readonly field:
    | "expiresAt"
    | "targets"
    | "nativeValueCeiling"
    | "tokenCeilings"
    | "spenders";
}

export type DappGuardrailDecision =
  | Readonly<{
      readonly mode: "clear";
      readonly fingerprint: string;
      readonly violations: readonly DappGuardrailViolation[];
      readonly policy?: DappGuardrailPolicy;
      readonly intent: DappGuardrailIntent;
    }>
  | Readonly<{
      readonly mode: "warn" | "block";
      readonly fingerprint: string;
      readonly violations: readonly DappGuardrailViolation[];
      readonly policy: DappGuardrailPolicy;
      readonly intent: DappGuardrailIntent;
    }>;

export type DappGuardrailFailureCode =
  "invalid-principal" | "invalid-policy" | "invalid-intent" | "invalid-clock";

export class DappGuardrailError extends Error {
  constructor(readonly code: DappGuardrailFailureCode) {
    super(code);
    this.name = "DappGuardrailError";
  }
}

function fail(code: DappGuardrailFailureCode): never {
  throw new DappGuardrailError(code);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isPlainDataRecord(value: unknown): value is Record<string, unknown> {
  if (!isRecord(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  if (
    (prototype !== null && prototype !== Object.prototype) ||
    Object.getOwnPropertySymbols(value).length !== 0
  ) {
    return false;
  }
  return Object.values(Object.getOwnPropertyDescriptors(value)).every(
    (descriptor) => descriptor.enumerable && Object.hasOwn(descriptor, "value"),
  );
}

function exactKeys(value: unknown, expected: readonly string[]) {
  if (!isPlainDataRecord(value)) return false;
  return (
    Object.keys(value).length === expected.length &&
    expected.every((key) => Object.prototype.hasOwnProperty.call(value, key))
  );
}

function optionalKeys(
  value: unknown,
  required: readonly string[],
  optional: readonly string[],
) {
  if (!isPlainDataRecord(value)) return false;
  const keys = Object.keys(value);
  return (
    required.every((key) => Object.prototype.hasOwnProperty.call(value, key)) &&
    keys.every((key) => required.includes(key) || optional.includes(key))
  );
}

function canonicalAddress(value: unknown, code: DappGuardrailFailureCode) {
  if (typeof value !== "string" || !ADDRESS.test(value)) fail(code);
  try {
    return getAddress(value).toLowerCase();
  } catch {
    fail(code);
  }
}

function canonicalQuantity(value: unknown, code: DappGuardrailFailureCode) {
  if (typeof value !== "string" || !UINT.test(value)) fail(code);
  try {
    if (BigInt(value) > MAX_UINT256) fail(code);
  } catch {
    fail(code);
  }
  return value;
}

function canonicalChainId(value: unknown, code: DappGuardrailFailureCode) {
  if (typeof value !== "string") fail(code);
  const match = EIP155.exec(value);
  if (!match?.[1]) fail(code);
  try {
    if (BigInt(match[1]) > MAX_UINT256) fail(code);
  } catch {
    fail(code);
  }
  return value as `eip155:${string}`;
}

function canonicalSessionScope(value: unknown, code: DappGuardrailFailureCode) {
  if (typeof value !== "string" || !WALLETCONNECT_SESSION_SCOPE.test(value)) {
    fail(code);
  }
  return value;
}

function canonicalTimestamp(value: unknown, code: DappGuardrailFailureCode) {
  if (!Number.isSafeInteger(value) || (value as number) < 0) fail(code);
  return value as number;
}

function canonicalAddressList(value: unknown, code: DappGuardrailFailureCode) {
  if (!Array.isArray(value) || value.length > MAX_DAPP_GUARDRAIL_LIST_ENTRIES)
    fail(code);
  const list = value.map((entry) => canonicalAddress(entry, code));
  if (list.some((entry, index) => index > 0 && list[index - 1]! >= entry))
    fail(code);
  return Object.freeze(list);
}

function canonicalTokenCeilings(
  value: unknown,
  code: DappGuardrailFailureCode,
) {
  if (!Array.isArray(value) || value.length > MAX_DAPP_GUARDRAIL_LIST_ENTRIES)
    fail(code);
  const ceilings = value.map((entry) => {
    if (!exactKeys(entry, ["token", "amount"])) fail(code);
    const record = entry as Record<string, unknown>;
    return Object.freeze({
      token: canonicalAddress(record.token, code),
      amount: canonicalQuantity(record.amount, code),
    });
  });
  if (
    ceilings.some(
      (entry, index) => index > 0 && ceilings[index - 1]!.token >= entry.token,
    )
  ) {
    fail(code);
  }
  return Object.freeze(ceilings);
}

function canonicalUnverifiable(
  value: unknown,
): readonly DappGuardrailUnverifiable[] {
  const expected = [
    "targets",
    "native-value",
    "token-amounts",
    "spenders",
  ] as const;
  if (!Array.isArray(value) || value.length > expected.length)
    fail("invalid-intent");
  const items = value.map((item) => {
    if (!expected.includes(item as DappGuardrailUnverifiable))
      fail("invalid-intent");
    return item as DappGuardrailUnverifiable;
  });
  if (
    items.some(
      (item, index) =>
        index > 0 &&
        expected.indexOf(items[index - 1]!) >= expected.indexOf(item),
    )
  ) {
    fail("invalid-intent");
  }
  return Object.freeze(items);
}

function freezePolicy(policy: DappGuardrailPolicy): DappGuardrailPolicy {
  return deepFreeze(policy);
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const entry of Object.values(value)) deepFreeze(entry);
    Object.freeze(value);
  }
  return value;
}

/**
 * Creates the only Phase-1 policy scope: one exact active WalletConnect topic.
 * The topic itself is not retained in the returned persistent representation.
 */
export function createDappGuardrailSessionScopeId(
  topic: unknown,
): `wc-session-v1:${string}` {
  if (typeof topic !== "string" || !WALLETCONNECT_TOPIC.test(topic)) {
    fail("invalid-principal");
  }
  return `wc-session-v1:${keccak256(toUtf8Bytes(topic)).slice(2)}`;
}

/** Validates an exact active-session hash plus account and EIP-155 chain. */
export function createDappGuardrailScope(input: unknown): DappGuardrailScope {
  if (!exactKeys(input, ["sessionScope", "account", "chainId"]))
    fail("invalid-principal");
  const record = input as Record<string, unknown>;
  return Object.freeze({
    sessionScope: canonicalSessionScope(
      record.sessionScope,
      "invalid-principal",
    ) as `wc-session-v1:${string}`,
    account: canonicalAddress(record.account, "invalid-principal"),
    chainId: canonicalChainId(record.chainId, "invalid-principal"),
  });
}

/** Validates and copies the bounded durable representation of one local policy. */
export function createDappGuardrailPolicy(input: unknown): DappGuardrailPolicy {
  const required = [
    "version",
    "sessionScope",
    "account",
    "chainId",
    "mode",
    "createdAt",
    "updatedAt",
    "revision",
  ];
  const optional = [
    "targets",
    "spenders",
    "nativeValueCeiling",
    "tokenCeilings",
    "expiresAt",
  ];
  if (!optionalKeys(input, required, optional)) fail("invalid-policy");
  const record = input as Record<string, unknown>;
  if (record.version !== DAPP_GUARDRAIL_VERSION) fail("invalid-policy");
  if (record.mode !== "block" && record.mode !== "warn") fail("invalid-policy");
  const scope = createDappGuardrailScope({
    sessionScope: record.sessionScope,
    account: record.account,
    chainId: record.chainId,
  });
  const createdAt = canonicalTimestamp(record.createdAt, "invalid-policy");
  const updatedAt = canonicalTimestamp(record.updatedAt, "invalid-policy");
  const revision = canonicalTimestamp(record.revision, "invalid-policy");
  if (revision === 0 || updatedAt < createdAt) fail("invalid-policy");
  const has = (key: string) =>
    Object.prototype.hasOwnProperty.call(record, key);
  const targets = has("targets")
    ? canonicalAddressList(record.targets, "invalid-policy")
    : undefined;
  const spenders = has("spenders")
    ? canonicalAddressList(record.spenders, "invalid-policy")
    : undefined;
  const nativeValueCeiling = has("nativeValueCeiling")
    ? canonicalQuantity(record.nativeValueCeiling, "invalid-policy")
    : undefined;
  const tokenCeilings = has("tokenCeilings")
    ? canonicalTokenCeilings(record.tokenCeilings, "invalid-policy")
    : undefined;
  const expiresAt = has("expiresAt")
    ? canonicalTimestamp(record.expiresAt, "invalid-policy")
    : undefined;
  if (
    targets === undefined &&
    spenders === undefined &&
    nativeValueCeiling === undefined &&
    tokenCeilings === undefined &&
    expiresAt === undefined
  ) {
    fail("invalid-policy");
  }
  return freezePolicy({
    version: DAPP_GUARDRAIL_VERSION,
    ...scope,
    mode: record.mode,
    ...(targets !== undefined && { targets }),
    ...(spenders !== undefined && { spenders }),
    ...(nativeValueCeiling !== undefined && { nativeValueCeiling }),
    ...(tokenCeilings !== undefined && { tokenCeilings }),
    ...(expiresAt !== undefined && { expiresAt }),
    createdAt,
    updatedAt,
    revision,
  });
}

/** Validates and copies a canonical intent with aggregate token amounts. */
export function createDappGuardrailIntent(input: unknown): DappGuardrailIntent {
  if (
    !exactKeys(input, [
      "targets",
      "nativeValue",
      "tokenAmounts",
      "spenders",
      "unverifiable",
    ])
  ) {
    fail("invalid-intent");
  }
  const record = input as Record<string, unknown>;
  const tokenAmounts = canonicalTokenCeilings(
    record.tokenAmounts,
    "invalid-intent",
  );
  return deepFreeze({
    targets: canonicalAddressList(record.targets, "invalid-intent"),
    nativeValue: canonicalQuantity(record.nativeValue, "invalid-intent"),
    tokenAmounts,
    spenders: canonicalAddressList(record.spenders, "invalid-intent"),
    unverifiable: canonicalUnverifiable(record.unverifiable),
  });
}

/**
 * Finds one exact policy in bounded durable state. Invalid state is rejected;
 * callers must not drop corrupt entries and continue permissively.
 */
export function lookupDappGuardrail(
  policies: unknown,
  principal: unknown,
): DappGuardrailPolicy | undefined {
  const key = createDappGuardrailScope(principal);
  if (!Array.isArray(policies) || policies.length > MAX_DAPP_GUARDRAILS) {
    fail("invalid-policy");
  }
  let found: DappGuardrailPolicy | undefined;
  for (const candidate of policies) {
    const policy = createDappGuardrailPolicy(candidate);
    if (
      policy.sessionScope === key.sessionScope &&
      policy.account === key.account &&
      policy.chainId === key.chainId
    ) {
      if (found) fail("invalid-policy");
      found = policy;
    }
  }
  return found;
}

/** Ordered fail-closed violations for restrictions actually configured by a policy. */
export function evaluateDappGuardrail(
  policyInput: unknown,
  intentInput: unknown,
  nowSeconds: number,
): readonly DappGuardrailViolation[] {
  const policy = createDappGuardrailPolicy(policyInput);
  const intent = createDappGuardrailIntent(intentInput);
  const now = canonicalTimestamp(nowSeconds, "invalid-clock");
  const unverifiable = new Set(intent.unverifiable);
  const violations: DappGuardrailViolation[] = [];
  const add = (
    code: DappGuardrailViolationCode,
    field: DappGuardrailViolation["field"],
  ) => violations.push(Object.freeze({ code, field }));

  if (policy.expiresAt !== undefined && now >= policy.expiresAt)
    add("expired", "expiresAt");
  if (policy.targets !== undefined) {
    if (unverifiable.has("targets")) add("targets-unverifiable", "targets");
    else if (
      intent.targets.some((target) => !policy.targets?.includes(target))
    ) {
      add("target-not-allowed", "targets");
    }
  }
  if (policy.nativeValueCeiling !== undefined) {
    if (unverifiable.has("native-value")) {
      add("native-value-unverifiable", "nativeValueCeiling");
    } else if (BigInt(intent.nativeValue) > BigInt(policy.nativeValueCeiling)) {
      add("native-value-exceeded", "nativeValueCeiling");
    }
  }
  if (policy.tokenCeilings !== undefined) {
    if (unverifiable.has("token-amounts")) {
      add("token-amounts-unverifiable", "tokenCeilings");
    } else {
      const ceilings = new Map(
        policy.tokenCeilings.map((entry) => [entry.token, entry.amount]),
      );
      if (intent.tokenAmounts.some((entry) => !ceilings.has(entry.token))) {
        add("token-not-allowed", "tokenCeilings");
      }
      if (
        intent.tokenAmounts.some((entry) => {
          const ceiling = ceilings.get(entry.token);
          return (
            ceiling !== undefined && BigInt(entry.amount) > BigInt(ceiling)
          );
        })
      ) {
        add("token-amount-exceeded", "tokenCeilings");
      }
    }
  }
  if (policy.spenders !== undefined) {
    if (unverifiable.has("spenders")) add("spenders-unverifiable", "spenders");
    else if (
      intent.spenders.some((spender) => !policy.spenders?.includes(spender))
    ) {
      add("spender-not-allowed", "spenders");
    }
  }
  return Object.freeze(violations);
}

function canonicalJson(value: unknown): string {
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "number"
  ) {
    return JSON.stringify(value);
  }
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(",")}}`;
  }
  fail("invalid-policy");
}

function fingerprint(value: unknown) {
  return keccak256(toUtf8Bytes(canonicalJson(value)));
}

/**
 * Builds immutable review evidence. Application code maps `block` to its
 * normal unauthorized response and requires a fresh user acknowledgement for
 * `warn`; this function cannot authorize a signature.
 */
export function reviewDappGuardrail(
  policies: unknown,
  principalInput: unknown,
  intentInput: unknown,
  nowSeconds: number,
): DappGuardrailDecision {
  const principal = createDappGuardrailScope(principalInput);
  const intent = createDappGuardrailIntent(intentInput);
  const policy = lookupDappGuardrail(policies, principal);
  const violations = policy
    ? evaluateDappGuardrail(policy, intent, nowSeconds)
    : Object.freeze([] as DappGuardrailViolation[]);
  const mode =
    policy?.mode === "block" && violations.length > 0
      ? "block"
      : policy?.mode === "warn" && violations.length > 0
        ? "warn"
        : "clear";
  const evidence = {
    version: DAPP_GUARDRAIL_VERSION,
    principal,
    policy: policy ?? null,
    intent,
    violations,
  };
  const result = {
    mode,
    fingerprint: fingerprint(evidence),
    violations,
    ...(policy !== undefined && { policy }),
    intent,
  };
  return deepFreeze(result) as DappGuardrailDecision;
}

/** Re-evaluation must exactly match the previously acknowledged evidence. */
export function isDappGuardrailReviewStable(
  expected: Pick<DappGuardrailDecision, "mode" | "fingerprint">,
  current: DappGuardrailDecision,
) {
  return (
    expected.mode === current.mode &&
    expected.fingerprint === current.fingerprint
  );
}
