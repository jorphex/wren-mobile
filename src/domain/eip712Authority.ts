import { TypedDataEncoder } from "ethers";

import {
  MAX_EIP712_ARRAY_DIMENSIONS,
  MAX_EIP712_ARRAY_LENGTH,
  MAX_EIP712_FIELDS_PER_TYPE,
  MAX_EIP712_TYPE_NAME_LENGTH,
  MAX_EIP712_TYPES,
  type Eip712Field,
  type Eip712Review,
} from "./eip712";

/** The canonical Uniswap Permit2 deployment address. */
export const PERMIT2_CANONICAL_ADDRESS =
  "0x000000000022d473030f116ddee9f6b43ac78ba3";

const ZERO_ADDRESS = `0x${"0".repeat(40)}`;
const MAX_UINT160 = (1n << 160n) - 1n;
const MAX_UINT256 = (1n << 256n) - 1n;
const ADDRESS = /^0x[0-9a-f]{40}$/u;
const UINT = /^(?:0|[1-9][0-9]{0,77})$/u;
const BYTES32 = /^0x[0-9a-f]{64}$/u;
const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/u;

const EIP2612_DOMAIN = Object.freeze([
  Object.freeze({ name: "name", type: "string" }),
  Object.freeze({ name: "version", type: "string" }),
  Object.freeze({ name: "chainId", type: "uint256" }),
  Object.freeze({ name: "verifyingContract", type: "address" }),
] as const);
const EIP2612_PERMIT = Object.freeze([
  Object.freeze({ name: "owner", type: "address" }),
  Object.freeze({ name: "spender", type: "address" }),
  Object.freeze({ name: "value", type: "uint256" }),
  Object.freeze({ name: "nonce", type: "uint256" }),
  Object.freeze({ name: "deadline", type: "uint256" }),
] as const);
const DAI_PERMIT = Object.freeze([
  Object.freeze({ name: "holder", type: "address" }),
  Object.freeze({ name: "spender", type: "address" }),
  Object.freeze({ name: "nonce", type: "uint256" }),
  Object.freeze({ name: "expiry", type: "uint256" }),
  Object.freeze({ name: "allowed", type: "bool" }),
] as const);
const PERMIT2_DOMAIN = Object.freeze([
  Object.freeze({ name: "name", type: "string" }),
  Object.freeze({ name: "chainId", type: "uint256" }),
  Object.freeze({ name: "verifyingContract", type: "address" }),
] as const);
const PERMIT_DETAILS = Object.freeze([
  Object.freeze({ name: "token", type: "address" }),
  Object.freeze({ name: "amount", type: "uint160" }),
  Object.freeze({ name: "expiration", type: "uint48" }),
  Object.freeze({ name: "nonce", type: "uint48" }),
] as const);
const TOKEN_PERMISSIONS = Object.freeze([
  Object.freeze({ name: "token", type: "address" }),
  Object.freeze({ name: "amount", type: "uint256" }),
] as const);
const PERMIT_SINGLE = Object.freeze([
  Object.freeze({ name: "details", type: "PermitDetails" }),
  Object.freeze({ name: "spender", type: "address" }),
  Object.freeze({ name: "sigDeadline", type: "uint256" }),
] as const);
const PERMIT_BATCH = Object.freeze([
  Object.freeze({ name: "details", type: "PermitDetails[]" }),
  Object.freeze({ name: "spender", type: "address" }),
  Object.freeze({ name: "sigDeadline", type: "uint256" }),
] as const);
const PERMIT_TRANSFER_FROM = Object.freeze([
  Object.freeze({ name: "permitted", type: "TokenPermissions" }),
  Object.freeze({ name: "spender", type: "address" }),
  Object.freeze({ name: "nonce", type: "uint256" }),
  Object.freeze({ name: "deadline", type: "uint256" }),
] as const);
const PERMIT_BATCH_TRANSFER_FROM = Object.freeze([
  Object.freeze({ name: "permitted", type: "TokenPermissions[]" }),
  Object.freeze({ name: "spender", type: "address" }),
  Object.freeze({ name: "nonce", type: "uint256" }),
  Object.freeze({ name: "deadline", type: "uint256" }),
] as const);
const ERC3009_TRANSFER = Object.freeze([
  Object.freeze({ name: "from", type: "address" }),
  Object.freeze({ name: "to", type: "address" }),
  Object.freeze({ name: "value", type: "uint256" }),
  Object.freeze({ name: "validAfter", type: "uint256" }),
  Object.freeze({ name: "validBefore", type: "uint256" }),
  Object.freeze({ name: "nonce", type: "bytes32" }),
] as const);
const ERC3009_CANCEL = Object.freeze([
  Object.freeze({ name: "authorizer", type: "address" }),
  Object.freeze({ name: "nonce", type: "bytes32" }),
] as const);

export type Eip712AuthorityRisk =
  | "token-spend-authority"
  | "token-transfer-authority"
  | "maximum-amount"
  | "unlimited-allowance"
  | "expired"
  | "not-yet-valid"
  | "zero-spender"
  | "noncanonical-permit2-contract"
  | "signer-mismatch";

export interface Eip2612PermitAuthority {
  readonly kind: "eip2612-permit";
  readonly owner: string;
  readonly spender: string;
  readonly value: string;
  readonly nonce: string;
  readonly deadline: string;
  readonly verifyingContract: string;
  readonly domainChainId: string;
  readonly signerMatchesOwner: boolean;
  readonly grantsAuthority: boolean;
  readonly maximumAmount: boolean;
  readonly expired: boolean;
  readonly risks: readonly Eip712AuthorityRisk[];
}

export interface DaiPermitAuthority {
  readonly kind: "dai-permit";
  readonly holder: string;
  readonly spender: string;
  readonly nonce: string;
  readonly expiry: string;
  readonly allowed: boolean;
  readonly verifyingContract: string;
  readonly domainChainId: string;
  readonly signerMatchesHolder: boolean;
  readonly grantsAuthority: boolean;
  readonly unlimitedAllowance: boolean;
  readonly expired: boolean;
  readonly risks: readonly Eip712AuthorityRisk[];
}

export interface Permit2Permission {
  readonly token: string;
  readonly amount: string;
  readonly expiration?: string;
  /** Allowance-only replay nonce; transfer replay nonce is top-level. */
  readonly nonce?: string;
}

export interface Permit2Authority {
  readonly kind: "permit2-allowance" | "permit2-transfer";
  readonly primaryType:
    | "PermitSingle"
    | "PermitBatch"
    | "PermitTransferFrom"
    | "PermitBatchTransferFrom"
    | "PermitWitnessTransferFrom"
    | "PermitBatchWitnessTransferFrom";
  readonly verifyingContract: string;
  readonly domainChainId: string;
  readonly canonicalContract: boolean;
  readonly spender: string;
  readonly deadline: string;
  /** Transfer-only replay nonce. */
  readonly nonce?: string;
  readonly permissions: readonly Permit2Permission[];
  readonly batch: boolean;
  readonly witness: boolean;
  /** Witness-only EIP-712 hashStruct projection; the witness itself is hidden. */
  readonly witnessHash?: string;
  readonly grantsAuthority: boolean;
  readonly maximumAmount: boolean;
  readonly expired: boolean;
  readonly risks: readonly Eip712AuthorityRisk[];
}

export interface Erc3009Authorization {
  readonly kind: "erc3009-transfer" | "erc3009-receive" | "erc3009-cancel";
  readonly primaryType:
    | "TransferWithAuthorization"
    | "ReceiveWithAuthorization"
    | "CancelAuthorization";
  readonly verifyingContract: string;
  readonly domainChainId: string;
  readonly authorizer: string;
  readonly signerMatchesAuthorizer: boolean;
  readonly from?: string;
  readonly to?: string;
  readonly value?: string;
  readonly validAfter?: string;
  readonly validBefore?: string;
  readonly nonce: string;
  readonly grantsAuthority: boolean;
  readonly maximumAmount: boolean;
  readonly expired: boolean;
  readonly notYetValid: boolean;
  readonly risks: readonly Eip712AuthorityRisk[];
}

export type Eip712Authority =
  | Eip2612PermitAuthority
  | DaiPermitAuthority
  | Permit2Authority
  | Erc3009Authorization;

export type Eip712AuthorityRecognition =
  | Readonly<{ readonly recognized: false }>
  | Readonly<{
      readonly recognized: true;
      readonly authority: Eip712Authority;
    }>;

const notRecognized = Object.freeze({ recognized: false as const });

function isExactFields(
  value: unknown,
  expected: readonly Eip712Field[],
): value is readonly Eip712Field[] {
  return (
    Array.isArray(value) &&
    value.length === expected.length &&
    expected.every(
      (field, index) =>
        value[index]?.name === field.name && value[index]?.type === field.type,
    )
  );
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function exactKeys(value: unknown, expected: readonly string[]): boolean {
  return (
    isRecord(value) &&
    Object.keys(value).length === expected.length &&
    expected.every((key) => Object.prototype.hasOwnProperty.call(value, key))
  );
}

interface ParsedAuthorityType {
  readonly base: string;
  readonly dimensions: number;
  readonly struct: boolean;
}

/**
 * Mirrors the bounded V4 type grammar at this display-only boundary. A review
 * normally comes from `createEip712Review`, but recognition remains closed if
 * a forged or stale review object reaches this standalone seam.
 */
function parseAuthorityType(
  value: unknown,
  declared: ReadonlySet<string>,
): ParsedAuthorityType | undefined {
  if (
    typeof value !== "string" ||
    value.length > MAX_EIP712_TYPE_NAME_LENGTH * 2
  ) {
    return;
  }
  const baseMatch = /^([A-Za-z_$][A-Za-z0-9_$]*)/.exec(value);
  const base = baseMatch?.[1];
  if (!base) return;
  let suffix = value.slice(base.length);
  let dimensions = 0;
  while (suffix.length > 0) {
    const match = /^\[(|[1-9][0-9]*)\]/.exec(suffix);
    if (!match) return;
    dimensions += 1;
    if (dimensions > MAX_EIP712_ARRAY_DIMENSIONS) return;
    if (
      match[1] !== "" &&
      (!Number.isSafeInteger(Number(match[1])) ||
        Number(match[1]) > MAX_EIP712_ARRAY_LENGTH)
    ) {
      return;
    }
    suffix = suffix.slice(match[0].length);
  }

  if (
    base === "bool" ||
    base === "address" ||
    base === "string" ||
    base === "bytes"
  ) {
    return { base, dimensions, struct: false };
  }
  const fixedBytes = /^bytes([0-9]+)$/.exec(base);
  if (fixedBytes?.[1]) {
    const size = Number(fixedBytes[1]);
    if (!Number.isSafeInteger(size) || size < 1 || size > 32) return;
    return { base, dimensions, struct: false };
  }
  const integer = /^(u?int)([0-9]+)$/.exec(base);
  if (integer?.[2]) {
    const bits = Number(integer[2]);
    if (
      !Number.isSafeInteger(bits) ||
      bits < 8 ||
      bits > 256 ||
      bits % 8 !== 0
    ) {
      return;
    }
    return { base, dimensions, struct: false };
  }
  if (
    base === "int" ||
    base === "uint" ||
    base === "EIP712Domain" ||
    !declared.has(base)
  ) {
    return;
  }
  return { base, dimensions, struct: true };
}

function hasExactReachableTypeGraph(
  types: Readonly<Record<string, readonly Eip712Field[]>>,
  primaryType: string,
): boolean {
  try {
    if (!isRecord(types)) return false;
    const names = Object.keys(types);
    if (
      names.length === 0 ||
      names.length > MAX_EIP712_TYPES ||
      !names.includes("EIP712Domain") ||
      !names.includes(primaryType) ||
      !IDENTIFIER.test(primaryType) ||
      primaryType === "EIP712Domain" ||
      names.some(
        (name) =>
          !IDENTIFIER.test(name) ||
          name.length > MAX_EIP712_TYPE_NAME_LENGTH ||
          name === "__proto__" ||
          name === "constructor" ||
          name === "prototype",
      )
    ) {
      return false;
    }
    const declared = new Set(names);
    const dependencies = new Map<string, readonly string[]>();
    for (const name of names) {
      const fields = types[name];
      if (!Array.isArray(fields) || fields.length > MAX_EIP712_FIELDS_PER_TYPE)
        return false;
      const seen = new Set<string>();
      const nested: string[] = [];
      for (const field of fields) {
        if (
          !isRecord(field) ||
          !exactKeys(field, ["name", "type"]) ||
          typeof field.name !== "string" ||
          !IDENTIFIER.test(field.name) ||
          field.name.length > MAX_EIP712_TYPE_NAME_LENGTH ||
          field.name === "__proto__" ||
          field.name === "constructor" ||
          field.name === "prototype" ||
          seen.has(field.name)
        ) {
          return false;
        }
        seen.add(field.name);
        const parsed = parseAuthorityType(field.type, declared);
        if (!parsed) return false;
        if (parsed.struct) nested.push(parsed.base);
      }
      dependencies.set(name, Object.freeze(nested));
    }
    const reachable = new Set<string>();
    const visiting = new Set<string>();
    const visit = (name: string): boolean => {
      if (visiting.has(name)) return false;
      if (reachable.has(name)) return true;
      const nested = dependencies.get(name);
      if (!nested) return false;
      visiting.add(name);
      for (const child of nested) {
        if (!visit(child)) return false;
      }
      visiting.delete(name);
      reachable.add(name);
      return true;
    };
    return (
      visit(primaryType) &&
      names.every((name) => name === "EIP712Domain" || reachable.has(name))
    );
  } catch {
    return false;
  }
}

function permit2WitnessHash(
  source: Readonly<{
    readonly types: Readonly<Record<string, readonly Eip712Field[]>>;
    readonly primaryType: string;
    readonly message: Readonly<Record<string, unknown>>;
  }>,
): string | undefined {
  const fields = source.types[source.primaryType];
  const witnessField = fields?.[4];
  if (
    !witnessField ||
    witnessField.name !== "witness" ||
    typeof witnessField.type !== "string"
  ) {
    return;
  }
  const declared = new Set(Object.keys(source.types));
  const witnessType = parseAuthorityType(witnessField.type, declared);
  if (
    !witnessType ||
    !witnessType.struct ||
    witnessType.dimensions !== 0 ||
    witnessType.base === "TokenPermissions" ||
    !isRecord(source.message.witness)
  ) {
    return;
  }
  try {
    const userTypes = Object.fromEntries(
      Object.entries(source.types)
        .filter(([name]) => name !== "EIP712Domain")
        .map(([name, fields]) => [
          name,
          fields.map((field) => ({ name: field.name, type: field.type })),
        ]),
    );
    return TypedDataEncoder.hashStruct(
      witnessType.base,
      userTypes,
      source.message.witness,
    );
  } catch {
    return;
  }
}

function address(value: unknown): string | undefined {
  return typeof value === "string" && ADDRESS.test(value) ? value : undefined;
}

function uint(value: unknown, maximum = MAX_UINT256): string | undefined {
  if (typeof value !== "string" || !UINT.test(value)) return;
  try {
    return BigInt(value) <= maximum ? value : undefined;
  } catch {
    return;
  }
}

function bytes32(value: unknown): string | undefined {
  return typeof value === "string" && BYTES32.test(value) ? value : undefined;
}

function validClock(nowSeconds: number): boolean {
  return Number.isSafeInteger(nowSeconds) && nowSeconds >= 0;
}

function recognized(authority: Eip712Authority): Eip712AuthorityRecognition {
  return Object.freeze({ recognized: true, authority: deepFreeze(authority) });
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const entry of Object.values(value)) deepFreeze(entry);
    Object.freeze(value);
  }
  return value;
}

function readReview(review: Eip712Review):
  | Readonly<{
      readonly types: Readonly<Record<string, readonly Eip712Field[]>>;
      readonly primaryType: string;
      readonly domain: Readonly<Record<string, unknown>>;
      readonly message: Readonly<Record<string, unknown>>;
      readonly signer: string;
    }>
  | undefined {
  try {
    if (
      review.version !== "V4" ||
      !address(review.address) ||
      !isRecord(review.signedData) ||
      !isRecord(review.signedData.types) ||
      typeof review.signedData.primaryType !== "string" ||
      !isRecord(review.signedData.domain) ||
      !isRecord(review.signedData.message)
    ) {
      return;
    }
    return Object.freeze({
      types: review.signedData.types,
      primaryType: review.signedData.primaryType,
      domain: review.signedData.domain,
      message: review.signedData.message,
      signer: review.address,
    });
  } catch {
    return;
  }
}

/**
 * Display-only exact EIP-2612 projection. It neither authorizes signing nor
 * changes the raw V4 bytes/digest held by the source review.
 */
export function recognizeEip2612Permit(
  review: Eip712Review,
  nowSeconds: number,
): Eip712AuthorityRecognition {
  if (!validClock(nowSeconds)) return notRecognized;
  const source = readReview(review);
  if (
    !source ||
    source.primaryType !== "Permit" ||
    !isExactFields(source.types.EIP712Domain, EIP2612_DOMAIN) ||
    !isExactFields(source.types.Permit, EIP2612_PERMIT) ||
    !exactKeys(source.domain, [
      "name",
      "version",
      "chainId",
      "verifyingContract",
    ]) ||
    !exactKeys(source.message, [
      "owner",
      "spender",
      "value",
      "nonce",
      "deadline",
    ])
  ) {
    return notRecognized;
  }

  const owner = address(source.message.owner);
  const spender = address(source.message.spender);
  const value = uint(source.message.value);
  const nonce = uint(source.message.nonce);
  const deadline = uint(source.message.deadline);
  const verifyingContract = address(source.domain.verifyingContract);
  const domainChainId = uint(source.domain.chainId);
  if (
    !owner ||
    !spender ||
    value === undefined ||
    nonce === undefined ||
    deadline === undefined ||
    !verifyingContract ||
    domainChainId === undefined
  ) {
    return notRecognized;
  }

  const grantsAuthority = value !== "0";
  const maximumAmount = value === MAX_UINT256.toString();
  const expired = BigInt(deadline) < BigInt(nowSeconds);
  const signerMatchesOwner = owner === source.signer;
  const risks: Eip712AuthorityRisk[] = [];
  if (grantsAuthority) risks.push("token-spend-authority");
  if (maximumAmount) risks.push("maximum-amount");
  if (expired) risks.push("expired");
  if (spender === ZERO_ADDRESS) risks.push("zero-spender");
  if (!signerMatchesOwner) risks.push("signer-mismatch");
  return recognized({
    kind: "eip2612-permit",
    owner,
    spender,
    value,
    nonce,
    deadline,
    verifyingContract,
    domainChainId,
    signerMatchesOwner,
    grantsAuthority,
    maximumAmount,
    expired,
    risks: Object.freeze(risks),
  });
}

/** Exact DAI-style `Permit(holder,spender,nonce,expiry,allowed)` projection. */
export function recognizeDaiPermit(
  review: Eip712Review,
  nowSeconds: number,
): Eip712AuthorityRecognition {
  if (!validClock(nowSeconds)) return notRecognized;
  const source = readReview(review);
  if (
    !source ||
    source.primaryType !== "Permit" ||
    !isExactFields(source.types.EIP712Domain, EIP2612_DOMAIN) ||
    !isExactFields(source.types.Permit, DAI_PERMIT) ||
    !exactKeys(source.domain, [
      "name",
      "version",
      "chainId",
      "verifyingContract",
    ]) ||
    !exactKeys(source.message, [
      "holder",
      "spender",
      "nonce",
      "expiry",
      "allowed",
    ])
  ) {
    return notRecognized;
  }

  const holder = address(source.message.holder);
  const spender = address(source.message.spender);
  const nonce = uint(source.message.nonce);
  const expiry = uint(source.message.expiry);
  const verifyingContract = address(source.domain.verifyingContract);
  const domainChainId = uint(source.domain.chainId);
  const allowed = source.message.allowed;
  if (
    !holder ||
    !spender ||
    nonce === undefined ||
    expiry === undefined ||
    typeof allowed !== "boolean" ||
    !verifyingContract ||
    domainChainId === undefined
  ) {
    return notRecognized;
  }

  // DAI-style permits reserve zero as "no expiry" and otherwise remain
  // admissible through the exact expiry second.
  const expired = expiry !== "0" && BigInt(expiry) < BigInt(nowSeconds);
  const signerMatchesHolder = holder === source.signer;
  const risks: Eip712AuthorityRisk[] = [];
  if (allowed) {
    risks.push("token-spend-authority", "unlimited-allowance");
  }
  if (expired) risks.push("expired");
  if (spender === ZERO_ADDRESS) risks.push("zero-spender");
  if (!signerMatchesHolder) risks.push("signer-mismatch");
  return recognized({
    kind: "dai-permit",
    holder,
    spender,
    nonce,
    expiry,
    allowed,
    verifyingContract,
    domainChainId,
    signerMatchesHolder,
    grantsAuthority: allowed,
    unlimitedAllowance: allowed,
    expired,
    risks: Object.freeze(risks),
  });
}

function permit2Permissions(
  value: unknown,
  batch: boolean,
  allowance: boolean,
): readonly Permit2Permission[] | undefined {
  const entries = batch ? (Array.isArray(value) ? value : undefined) : [value];
  if (!entries || entries.length === 0 || entries.length > 256) return;
  const permissions: Permit2Permission[] = [];
  for (const entry of entries) {
    const expected = allowance
      ? ["token", "amount", "expiration", "nonce"]
      : ["token", "amount"];
    if (!exactKeys(entry, expected)) return;
    const token = isRecord(entry) ? address(entry.token) : undefined;
    const amount = isRecord(entry)
      ? uint(entry.amount, allowance ? MAX_UINT160 : MAX_UINT256)
      : undefined;
    if (!token || amount === undefined) return;
    if (!allowance) {
      permissions.push(Object.freeze({ token, amount }));
      continue;
    }
    const expiration = uint(
      isRecord(entry) ? entry.expiration : undefined,
      (1n << 48n) - 1n,
    );
    const nonce = uint(
      isRecord(entry) ? entry.nonce : undefined,
      (1n << 48n) - 1n,
    );
    if (expiration === undefined || nonce === undefined) return;
    permissions.push(Object.freeze({ token, amount, expiration, nonce }));
  }
  return Object.freeze(permissions);
}

/** Exact V4-only Permit2 allowance, transfer, batch, and witness projection. */
export function recognizePermit2(
  review: Eip712Review,
  nowSeconds: number,
): Eip712AuthorityRecognition {
  if (!validClock(nowSeconds)) return notRecognized;
  const source = readReview(review);
  if (
    !source ||
    !isExactFields(source.types.EIP712Domain, PERMIT2_DOMAIN) ||
    source.domain.name !== "Permit2" ||
    !exactKeys(source.domain, ["name", "chainId", "verifyingContract"])
  ) {
    return notRecognized;
  }
  const verifyingContract = address(source.domain.verifyingContract);
  const domainChainId = uint(source.domain.chainId);
  const spender = address(source.message.spender);
  if (!verifyingContract || domainChainId === undefined || !spender)
    return notRecognized;

  const allowance =
    source.primaryType === "PermitSingle" ||
    source.primaryType === "PermitBatch";
  const witness =
    source.primaryType === "PermitWitnessTransferFrom" ||
    source.primaryType === "PermitBatchWitnessTransferFrom";
  const transfer =
    source.primaryType === "PermitTransferFrom" ||
    source.primaryType === "PermitBatchTransferFrom" ||
    witness;
  if (!allowance && !transfer) return notRecognized;

  const batch =
    source.primaryType === "PermitBatch" ||
    source.primaryType === "PermitBatchTransferFrom" ||
    source.primaryType === "PermitBatchWitnessTransferFrom";
  const expectedPrimary = allowance
    ? batch
      ? PERMIT_BATCH
      : PERMIT_SINGLE
    : batch
      ? PERMIT_BATCH_TRANSFER_FROM
      : PERMIT_TRANSFER_FROM;
  if (
    !isExactFields(
      source.types[allowance ? "PermitDetails" : "TokenPermissions"],
      allowance ? PERMIT_DETAILS : TOKEN_PERMISSIONS,
    )
  ) {
    return notRecognized;
  }
  if (
    !witness &&
    !isExactFields(source.types[source.primaryType], expectedPrimary)
  ) {
    return notRecognized;
  }
  if (witness) {
    const fields = source.types[source.primaryType];
    if (
      !hasExactReachableTypeGraph(source.types, source.primaryType) ||
      !Array.isArray(fields) ||
      fields.length !== 5 ||
      !isExactFields(fields.slice(0, 4), expectedPrimary) ||
      fields[4]?.name !== "witness" ||
      typeof fields[4]?.type !== "string" ||
      fields[4]?.type === "TokenPermissions" ||
      !source.types[fields[4].type]
    ) {
      return notRecognized;
    }
  }

  const deadlineKey = allowance ? "sigDeadline" : "deadline";
  const permissionsKey = allowance ? "details" : "permitted";
  const expectedMessage = witness
    ? [permissionsKey, "spender", "nonce", "deadline", "witness"]
    : allowance
      ? [permissionsKey, "spender", deadlineKey]
      : [permissionsKey, "spender", "nonce", "deadline"];
  if (!exactKeys(source.message, expectedMessage)) return notRecognized;
  const deadline = uint(source.message[deadlineKey]);
  const permissions = permit2Permissions(
    source.message[permissionsKey],
    batch,
    allowance,
  );
  const nonce = allowance ? undefined : uint(source.message.nonce);
  const witnessHash = witness ? permit2WitnessHash(source) : undefined;
  if (
    deadline === undefined ||
    !permissions ||
    (!allowance && nonce === undefined) ||
    (witness && witnessHash === undefined)
  ) {
    return notRecognized;
  }

  const maximum = allowance ? MAX_UINT160 : MAX_UINT256;
  const grantsAuthority = permissions.some(
    (permission) => permission.amount !== "0",
  );
  const maximumAmount = permissions.some(
    (permission) => permission.amount === maximum.toString(),
  );
  const expired = BigInt(deadline) < BigInt(nowSeconds);
  const canonicalContract = verifyingContract === PERMIT2_CANONICAL_ADDRESS;
  const risks: Eip712AuthorityRisk[] = [];
  if (grantsAuthority) {
    risks.push(
      allowance ? "token-spend-authority" : "token-transfer-authority",
    );
  }
  if (maximumAmount) risks.push("maximum-amount");
  if (!canonicalContract) risks.push("noncanonical-permit2-contract");
  if (expired) risks.push("expired");
  if (spender === ZERO_ADDRESS) risks.push("zero-spender");
  return recognized({
    kind: allowance ? "permit2-allowance" : "permit2-transfer",
    primaryType: source.primaryType as Permit2Authority["primaryType"],
    verifyingContract,
    domainChainId,
    canonicalContract,
    spender,
    deadline,
    ...(nonce === undefined ? {} : { nonce }),
    permissions,
    batch,
    witness,
    ...(witnessHash === undefined ? {} : { witnessHash }),
    grantsAuthority,
    maximumAmount,
    expired,
    risks: Object.freeze(risks),
  });
}

/** Exact V4 ERC-3009 transfer, receive, and cancellation presentation. */
export function recognizeErc3009(
  review: Eip712Review,
  nowSeconds: number,
): Eip712AuthorityRecognition {
  if (!validClock(nowSeconds)) return notRecognized;
  const source = readReview(review);
  if (
    !source ||
    !isExactFields(source.types.EIP712Domain, EIP2612_DOMAIN) ||
    !exactKeys(source.domain, [
      "name",
      "version",
      "chainId",
      "verifyingContract",
    ]) ||
    !hasExactReachableTypeGraph(source.types, source.primaryType) ||
    typeof source.domain.name !== "string" ||
    typeof source.domain.version !== "string"
  ) {
    return notRecognized;
  }
  const verifyingContract = address(source.domain.verifyingContract);
  const domainChainId = uint(source.domain.chainId);
  if (!verifyingContract || domainChainId === undefined) return notRecognized;

  if (source.primaryType === "CancelAuthorization") {
    if (
      !isExactFields(source.types.CancelAuthorization, ERC3009_CANCEL) ||
      !exactKeys(source.message, ["authorizer", "nonce"])
    ) {
      return notRecognized;
    }
    const authorizer = address(source.message.authorizer);
    const nonce = bytes32(source.message.nonce);
    if (!authorizer || !nonce) return notRecognized;
    const signerMatchesAuthorizer = authorizer === source.signer;
    const risks: Eip712AuthorityRisk[] = [];
    if (!signerMatchesAuthorizer) risks.push("signer-mismatch");
    return recognized({
      kind: "erc3009-cancel",
      primaryType: "CancelAuthorization",
      verifyingContract,
      domainChainId,
      authorizer,
      signerMatchesAuthorizer,
      nonce,
      grantsAuthority: false,
      maximumAmount: false,
      expired: false,
      notYetValid: false,
      risks: Object.freeze(risks),
    });
  }

  if (
    source.primaryType !== "TransferWithAuthorization" &&
    source.primaryType !== "ReceiveWithAuthorization"
  ) {
    return notRecognized;
  }
  if (
    !isExactFields(source.types[source.primaryType], ERC3009_TRANSFER) ||
    !exactKeys(source.message, [
      "from",
      "to",
      "value",
      "validAfter",
      "validBefore",
      "nonce",
    ])
  ) {
    return notRecognized;
  }
  const from = address(source.message.from);
  const to = address(source.message.to);
  const value = uint(source.message.value);
  const validAfter = uint(source.message.validAfter);
  const validBefore = uint(source.message.validBefore);
  const nonce = bytes32(source.message.nonce);
  if (
    !from ||
    !to ||
    value === undefined ||
    validAfter === undefined ||
    validBefore === undefined ||
    !nonce
  ) {
    return notRecognized;
  }
  const grantsAuthority = value !== "0";
  const maximumAmount = value === MAX_UINT256.toString();
  // ERC-3009's authorization window is open only when
  // `validAfter < block.timestamp < validBefore`.
  const expired = BigInt(validBefore) <= BigInt(nowSeconds);
  const notYetValid = BigInt(validAfter) >= BigInt(nowSeconds);
  const signerMatchesAuthorizer = from === source.signer;
  const risks: Eip712AuthorityRisk[] = [];
  if (grantsAuthority) risks.push("token-transfer-authority");
  if (maximumAmount) risks.push("maximum-amount");
  if (expired) risks.push("expired");
  if (notYetValid) risks.push("not-yet-valid");
  if (!signerMatchesAuthorizer) risks.push("signer-mismatch");
  return recognized({
    kind:
      source.primaryType === "TransferWithAuthorization"
        ? "erc3009-transfer"
        : "erc3009-receive",
    primaryType: source.primaryType,
    verifyingContract,
    domainChainId,
    authorizer: from,
    signerMatchesAuthorizer,
    from,
    to,
    value,
    validAfter,
    validBefore,
    nonce,
    grantsAuthority,
    maximumAmount,
    expired,
    notYetValid,
    risks: Object.freeze(risks),
  });
}

/**
 * A primary type can match at most one exact schema. The result is review
 * evidence only; callers must preserve normal signing admission and consent.
 */
export function recognizeEip712Authority(
  review: Eip712Review,
  nowSeconds: number,
): Eip712AuthorityRecognition {
  for (const recognizer of [
    recognizeEip2612Permit,
    recognizeDaiPermit,
    recognizePermit2,
    recognizeErc3009,
  ] as const) {
    const result = recognizer(review, nowSeconds);
    if (result.recognized) return result;
  }
  return notRecognized;
}
