import {
  AbiCoder,
  getAddress,
  keccak256,
  toUtf8Bytes,
  ZeroAddress,
} from "ethers";

import { canonicalizeEip155ChainId, type Eip155ChainId } from "./chain";
import {
  MAX_CONTRACT_CALL_DATA_BYTES,
  WALLETCONNECT_TRANSACTION_IDENTITY,
} from "./contractCallLimits";

export const MAX_WALLET_CALL_INTENT_CALLS = 4;
export const MAX_WALLET_CALL_INTENT_DATA_BYTES = 768;
export const MAX_WALLET_CALL_INTENT_AGGREGATE_DATA_BYTES = 3_072;
export const MAX_WALLET_CALL_INTENT_ID_BYTES = 4_096;
export const MAX_WALLET_CALL_INTENT_TTL_SECONDS = 15 * 60;
export const MAX_WALLET_CALL_INTENT_CAPABILITIES = 16;
export const WALLET_CALL_INTENT_FINGERPRINT_DOMAIN =
  "wren.wallet-call-intent.v1";

const MAX_UINT256 = (1n << 256n) - 1n;
const AUTHORITY_KEYS = Object.freeze([
  "requestIdentity",
  "approvedChainId",
  "approvedAccount",
  "expiresAt",
] as const);
const REQUEST_REQUIRED_KEYS = Object.freeze([
  "version",
  "chainId",
  "atomicRequired",
  "calls",
] as const);
const REQUEST_OPTIONAL_KEYS = Object.freeze([
  "id",
  "from",
  "capabilities",
] as const);
const CALL_REQUIRED_KEYS = Object.freeze(["to"] as const);
const CALL_OPTIONAL_KEYS = Object.freeze([
  "data",
  "value",
  "capabilities",
] as const);
const MAX_WALLET_CALL_INTENT_CAPABILITY_FIELDS = 32;
const REQUEST_IDENTITY = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/;
const CAPABILITY_NAME = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const HEX_QUANTITY = /^0x(?:0|[1-9a-f][0-9a-f]*)$/;
const HEX_DATA = /^0x(?:[0-9a-f]{2})*$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

export type WalletCallIntentFailureCode =
  | "invalid-authority"
  | "invalid-params"
  | "unsupported-capability"
  | "unsupported-atomicity"
  | "capacity"
  | "expired"
  | "invalid-clock";

export class WalletCallIntentError extends Error {
  constructor(readonly code: WalletCallIntentFailureCode) {
    super(code);
    this.name = "WalletCallIntentError";
  }
}

export interface WalletCallIntentAuthority {
  readonly requestIdentity: string;
  readonly approvedChainId: string;
  readonly approvedAccount: string;
  readonly expiresAt: number;
}

export interface WalletCallIntentCall {
  readonly to: string;
  readonly data: `0x${string}`;
  readonly value: `0x${string}`;
  readonly ignoredCapabilities: readonly string[];
}

export interface WalletCallIntent {
  readonly kind: "wallet-call-intent";
  readonly schemaVersion: 1;
  readonly confirmable: false;
  readonly protocolVersion: "2.0.0";
  readonly identity: string;
  readonly chainId: Eip155ChainId;
  readonly account: string;
  readonly id?: string;
  readonly atomic: false;
  readonly calls: readonly WalletCallIntentCall[];
  readonly ignoredCapabilities: readonly string[];
  readonly expiresAt: number;
  readonly fingerprint: `0x${string}`;
}

type ExactRecord = Record<string, unknown>;

function fail(code: WalletCallIntentFailureCode): never {
  throw new WalletCallIntentError(code);
}

function captureExactRecord(
  candidate: unknown,
  requiredKeys: readonly string[],
  optionalKeys: readonly string[],
  code: WalletCallIntentFailureCode,
): ExactRecord {
  try {
    if (
      !candidate ||
      typeof candidate !== "object" ||
      Array.isArray(candidate)
    ) {
      fail(code);
    }
    const prototype = Object.getPrototypeOf(candidate);
    const keys = Reflect.ownKeys(candidate);
    const allowed = new Set([...requiredKeys, ...optionalKeys]);
    if (
      (prototype !== Object.prototype && prototype !== null) ||
      keys.length < requiredKeys.length ||
      keys.length > allowed.size ||
      keys.some((key) => typeof key !== "string" || !allowed.has(key)) ||
      requiredKeys.some((key) => !keys.includes(key))
    ) {
      fail(code);
    }

    const snapshot = Object.create(null) as ExactRecord;
    for (const key of [...requiredKeys, ...optionalKeys]) {
      if (!keys.includes(key)) continue;
      const descriptor = Object.getOwnPropertyDescriptor(candidate, key);
      if (!descriptor?.enumerable || !("value" in descriptor)) fail(code);
      snapshot[key] = descriptor.value;
    }
    return snapshot;
  } catch {
    fail(code);
  }
}

function captureExactArray(
  candidate: unknown,
  minimumLength: number,
  maximumLength: number,
  overflowCode: WalletCallIntentFailureCode = "invalid-params",
): readonly unknown[] {
  let trustedOverflow = false;
  try {
    if (!Array.isArray(candidate)) fail("invalid-params");
    if (Object.getPrototypeOf(candidate) !== Array.prototype) {
      fail("invalid-params");
    }
    const lengthDescriptor = Object.getOwnPropertyDescriptor(
      candidate,
      "length",
    );
    if (
      !lengthDescriptor ||
      !("value" in lengthDescriptor) ||
      lengthDescriptor.enumerable ||
      !Number.isSafeInteger(lengthDescriptor.value) ||
      lengthDescriptor.value < minimumLength ||
      lengthDescriptor.value > maximumLength + 1
    ) {
      fail("invalid-params");
    }
    const length = lengthDescriptor.value as number;
    const keys = Reflect.ownKeys(candidate);
    if (
      keys.length !== length + 1 ||
      !keys.includes("length") ||
      keys.some(
        (key) =>
          typeof key !== "string" ||
          (key !== "length" &&
            (!/^(?:0|[1-9][0-9]*)$/.test(key) || Number(key) >= length)),
      )
    ) {
      fail("invalid-params");
    }

    const snapshot: unknown[] = [];
    for (let index = 0; index < length; index += 1) {
      const descriptor = Object.getOwnPropertyDescriptor(
        candidate,
        String(index),
      );
      if (!descriptor?.enumerable || !("value" in descriptor)) {
        fail("invalid-params");
      }
      snapshot.push(descriptor.value);
    }
    if (length > maximumLength) {
      trustedOverflow = true;
      fail(overflowCode);
    }
    return snapshot;
  } catch {
    if (trustedOverflow) fail(overflowCode);
    fail("invalid-params");
  }
}

function validUnicode(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const unit = value.charCodeAt(index);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      index += 1;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      return false;
    }
  }
  return true;
}

function canonicalAuthority(
  candidate: unknown,
  nowSeconds: number,
): Readonly<{
  identity: string;
  chainId: Eip155ChainId;
  chainNumber: bigint;
  account: string;
  expiresAt: number;
}> {
  const authority = captureExactRecord(
    candidate,
    AUTHORITY_KEYS,
    [],
    "invalid-authority",
  );
  if (
    typeof authority.requestIdentity !== "string" ||
    !REQUEST_IDENTITY.test(authority.requestIdentity)
  ) {
    fail("invalid-authority");
  }

  let chainId: Eip155ChainId;
  try {
    if (
      typeof authority.approvedChainId !== "string" ||
      authority.approvedChainId.length > 85
    ) {
      fail("invalid-authority");
    }
    chainId = canonicalizeEip155ChainId(authority.approvedChainId);
  } catch {
    fail("invalid-authority");
  }

  if (
    typeof authority.approvedAccount !== "string" ||
    !ADDRESS.test(authority.approvedAccount)
  ) {
    fail("invalid-authority");
  }
  let account: string;
  try {
    account = getAddress(authority.approvedAccount);
  } catch {
    fail("invalid-authority");
  }
  if (account !== authority.approvedAccount || account === ZeroAddress) {
    fail("invalid-authority");
  }

  if (!Number.isSafeInteger(authority.expiresAt)) {
    fail("invalid-authority");
  }
  const expiresAt = authority.expiresAt as number;
  if (expiresAt <= nowSeconds) fail("expired");
  if (expiresAt - nowSeconds > MAX_WALLET_CALL_INTENT_TTL_SECONDS) {
    fail("invalid-authority");
  }

  return Object.freeze({
    identity: authority.requestIdentity,
    chainId,
    chainNumber: BigInt(chainId.slice("eip155:".length)),
    account,
    expiresAt,
  });
}

function canonicalQuantity(
  candidate: unknown,
  allowZero: boolean,
): `0x${string}` {
  if (
    typeof candidate !== "string" ||
    candidate.length > 66 ||
    !HEX_QUANTITY.test(candidate)
  ) {
    fail("invalid-params");
  }
  let numeric: bigint;
  try {
    numeric = BigInt(candidate);
  } catch {
    fail("invalid-params");
  }
  if (numeric > MAX_UINT256 || (!allowZero && numeric === 0n)) {
    fail("invalid-params");
  }
  return `0x${numeric.toString(16)}`;
}

function canonicalTarget(candidate: unknown): string {
  if (typeof candidate !== "string" || !ADDRESS.test(candidate)) {
    fail("invalid-params");
  }
  try {
    const address = getAddress(candidate);
    if (address === ZeroAddress) fail("invalid-params");
    return address;
  } catch {
    fail("invalid-params");
  }
}

function canonicalData(
  candidate: unknown,
  maximumBytes = MAX_WALLET_CALL_INTENT_DATA_BYTES,
): `0x${string}` {
  if (
    typeof candidate !== "string" ||
    candidate.length > maximumBytes * 2 + 2 ||
    !HEX_DATA.test(candidate)
  ) {
    fail("invalid-params");
  }
  return candidate as `0x${string}`;
}

/** One standalone WalletConnect transaction, outside the bundle budget. */
export function createStandaloneContractCallIntent(
  authorityCandidate: unknown,
  callCandidate: unknown,
  nowSeconds: number,
) {
  if (!Number.isSafeInteger(nowSeconds) || nowSeconds < 0) {
    fail("invalid-clock");
  }
  const { identity, chainId, account, expiresAt } = canonicalAuthority(
    authorityCandidate,
    nowSeconds,
  );
  if (!WALLETCONNECT_TRANSACTION_IDENTITY.test(identity))
    fail("invalid-authority");
  const fields = captureExactRecord(
    callCandidate,
    ["to", "value", "data"],
    [],
    "invalid-params",
  );
  const call = Object.freeze({
    to: fields.to === null ? null : canonicalTarget(fields.to),
    value: canonicalQuantity(fields.value, true),
    data: canonicalData(fields.data, MAX_CONTRACT_CALL_DATA_BYTES),
  });
  if (call.to === null && call.data === "0x") fail("invalid-params");
  const fingerprint = keccak256(
    toUtf8Bytes(
      JSON.stringify([
        "wren.standalone-contract-call.v1",
        identity,
        chainId,
        account,
        expiresAt,
        call.to,
        call.value,
        call.data,
      ]),
    ),
  ) as `0x${string}`;
  return Object.freeze({
    identity,
    chainId,
    account,
    expiresAt,
    fingerprint,
    call,
  });
}

function ignoredCapabilities(candidate: unknown): readonly string[] {
  let keys: readonly PropertyKey[];
  try {
    if (
      !candidate ||
      typeof candidate !== "object" ||
      Array.isArray(candidate)
    ) {
      fail("invalid-params");
    }
    const prototype = Object.getPrototypeOf(candidate);
    if (prototype !== Object.prototype && prototype !== null) {
      fail("invalid-params");
    }
    keys = Reflect.ownKeys(candidate as object);
  } catch {
    fail("invalid-params");
  }
  if (
    keys.length > MAX_WALLET_CALL_INTENT_CAPABILITIES ||
    keys.some((key) => typeof key !== "string" || !CAPABILITY_NAME.test(key))
  ) {
    fail("invalid-params");
  }

  const names: string[] = [];
  for (const key of keys) {
    const name = key as string;
    try {
      const descriptor = Object.getOwnPropertyDescriptor(
        candidate as object,
        name,
      );
      if (!descriptor?.enumerable || !("value" in descriptor)) {
        fail("invalid-params");
      }

      const capability = descriptor.value;
      const capabilityPrototype =
        capability &&
        typeof capability === "object" &&
        !Array.isArray(capability)
          ? Object.getPrototypeOf(capability)
          : undefined;
      if (
        !capability ||
        typeof capability !== "object" ||
        Array.isArray(capability) ||
        (capabilityPrototype !== Object.prototype &&
          capabilityPrototype !== null)
      ) {
        fail("unsupported-capability");
      }
      const capabilityKeys = Reflect.ownKeys(capability);
      if (
        capabilityKeys.length === 0 ||
        capabilityKeys.length > MAX_WALLET_CALL_INTENT_CAPABILITY_FIELDS ||
        capabilityKeys.some(
          (capabilityKey) => typeof capabilityKey !== "string",
        )
      ) {
        fail("unsupported-capability");
      }
      const optional = Object.getOwnPropertyDescriptor(capability, "optional");
      if (
        !optional?.enumerable ||
        !("value" in optional) ||
        optional.value !== true
      ) {
        fail("unsupported-capability");
      }
      for (const capabilityKey of capabilityKeys) {
        const payload = Object.getOwnPropertyDescriptor(
          capability,
          capabilityKey,
        );
        // Unknown optional-capability payload is deliberately ignored. Check
        // only its descriptor so it can neither invoke an accessor nor grant
        // an unimplemented capability.
        if (!payload?.enumerable || !("value" in payload)) {
          fail("unsupported-capability");
        }
      }
    } catch {
      fail("unsupported-capability");
    }
    names.push(name);
  }
  names.sort();
  return Object.freeze(names);
}

function canonicalId(candidate: unknown): string {
  if (
    typeof candidate !== "string" ||
    candidate.length === 0 ||
    candidate.length > MAX_WALLET_CALL_INTENT_ID_BYTES ||
    !validUnicode(candidate)
  ) {
    fail("invalid-params");
  }
  let length: number;
  try {
    length = toUtf8Bytes(candidate).length;
  } catch {
    fail("invalid-params");
  }
  if (length > MAX_WALLET_CALL_INTENT_ID_BYTES) fail("invalid-params");
  return candidate;
}

function intentFingerprint(
  input: Omit<WalletCallIntent, "fingerprint">,
): `0x${string}` {
  const encoded = AbiCoder.defaultAbiCoder().encode(
    [
      "string",
      "string",
      "uint8",
      "bool",
      "string",
      "string",
      "uint256",
      "address",
      "bool",
      "string",
      "bool",
      "tuple(address,bytes,uint256,string[])[]",
      "string[]",
      "uint256",
    ],
    [
      WALLET_CALL_INTENT_FINGERPRINT_DOMAIN,
      input.kind,
      input.schemaVersion,
      input.confirmable,
      input.protocolVersion,
      input.identity,
      BigInt(input.chainId.slice("eip155:".length)),
      input.account,
      input.id !== undefined,
      input.id ?? "",
      input.atomic,
      input.calls.map((call) => [
        call.to,
        call.data,
        BigInt(call.value),
        call.ignoredCapabilities,
      ]),
      input.ignoredCapabilities,
      input.expiresAt,
    ],
  );
  return keccak256(encoded) as `0x${string}`;
}

/**
 * Owns and canonicalizes one EIP-5792 v2 request without granting review,
 * signing, submission, persistence, or external-transport authority.
 */
export function createWalletCallIntent(
  authorityCandidate: unknown,
  paramsCandidate: unknown,
  nowSeconds: number,
): WalletCallIntent {
  if (!Number.isSafeInteger(nowSeconds) || nowSeconds < 0) {
    fail("invalid-clock");
  }
  const authority = canonicalAuthority(authorityCandidate, nowSeconds);
  const params = captureExactArray(paramsCandidate, 1, 1);
  const request = captureExactRecord(
    params[0],
    REQUEST_REQUIRED_KEYS,
    REQUEST_OPTIONAL_KEYS,
    "invalid-params",
  );
  if (request.version !== "2.0.0") {
    fail("invalid-params");
  }
  if (request.atomicRequired !== false) {
    if (request.atomicRequired === true) fail("unsupported-atomicity");
    fail("invalid-params");
  }

  const requestChainId = canonicalQuantity(request.chainId, false);
  if (BigInt(requestChainId) !== authority.chainNumber) {
    fail("invalid-params");
  }
  if (Object.hasOwn(request, "from")) {
    if (typeof request.from !== "string" || !ADDRESS.test(request.from)) {
      fail("invalid-params");
    }
    try {
      // Both all-lowercase and correctly checksummed inputs are safe to parse;
      // the owned output always uses the authority's canonical checksum spelling.
      const signer = getAddress(request.from);
      if (
        (request.from !== request.from.toLowerCase() &&
          request.from !== signer) ||
        signer !== authority.account
      ) {
        fail("invalid-params");
      }
    } catch {
      fail("invalid-params");
    }
  }

  const hasId = Object.hasOwn(request, "id");
  const id = hasId ? canonicalId(request.id) : undefined;
  const topCapabilities = Object.hasOwn(request, "capabilities")
    ? ignoredCapabilities(request.capabilities)
    : Object.freeze([]);
  const callCandidates = captureExactArray(
    request.calls,
    1,
    MAX_WALLET_CALL_INTENT_CALLS,
    "capacity",
  );
  let aggregateDataBytes = 0;
  const calls = callCandidates.map((candidate) => {
    const call = captureExactRecord(
      candidate,
      CALL_REQUIRED_KEYS,
      CALL_OPTIONAL_KEYS,
      "invalid-params",
    );
    const data = Object.hasOwn(call, "data") ? canonicalData(call.data) : "0x";
    aggregateDataBytes += (data.length - 2) / 2;
    if (aggregateDataBytes > MAX_WALLET_CALL_INTENT_AGGREGATE_DATA_BYTES) {
      fail("invalid-params");
    }
    return Object.freeze({
      to: canonicalTarget(call.to),
      data,
      value: Object.hasOwn(call, "value")
        ? canonicalQuantity(call.value, true)
        : "0x0",
      ignoredCapabilities: Object.hasOwn(call, "capabilities")
        ? ignoredCapabilities(call.capabilities)
        : Object.freeze([]),
    });
  });

  const canonical = Object.freeze({
    kind: "wallet-call-intent" as const,
    schemaVersion: 1 as const,
    confirmable: false as const,
    protocolVersion: "2.0.0" as const,
    identity: authority.identity,
    chainId: authority.chainId,
    account: authority.account,
    ...(id === undefined ? {} : { id }),
    atomic: false as const,
    calls: Object.freeze(calls),
    ignoredCapabilities: topCapabilities,
    expiresAt: authority.expiresAt,
  });
  return Object.freeze({
    ...canonical,
    fingerprint: intentFingerprint(canonical),
  });
}
