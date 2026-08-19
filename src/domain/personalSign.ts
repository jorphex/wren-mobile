import { getAddress, toUtf8Bytes, toUtf8String } from "ethers";
import { SiweMessage } from "siwe";

/** A review must be short-lived enough that a stale approval cannot be reused. */
export const MAX_PERSONAL_SIGN_TTL_SECONDS = 15 * 60;
/** Limits the signed payload and the amount of untrusted content a review can render. */
export const MAX_PERSONAL_SIGN_MESSAGE_BYTES = 8 * 1024;
export const MAX_PERSONAL_SIGN_IDENTITY_LENGTH = 256;
export const MAX_REQUESTER_LABEL_LENGTH = 80;
export const MAX_REQUESTER_URL_LENGTH = 2_048;

const EIP155_CHAIN = /^eip155:([1-9][0-9]*)$/;
const REQUEST_IDENTITY = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;
const EVM_ADDRESS = /^0x[0-9a-f]{40}$/i;
const HEX_BYTES = /^0x(?:[0-9a-f]{2})*$/i;
const MAX_EVM_CHAIN_ID = (1n << 256n) - 1n;

export type PersonalSignEncoding = "utf8" | "hex";
export type PersonalSignRisk =
  | "unverified-requester"
  | "opaque-message"
  | "non-printing-characters"
  | "siwe-origin-unverified"
  | "siwe-origin-mismatch"
  | "siwe-address-mismatch"
  | "siwe-chain-mismatch"
  | "siwe-expired"
  | "siwe-not-yet-valid"
  | "siwe-issued-in-future"
  | "siwe-malformed";

export interface PersonalSignSiwe {
  readonly scheme?: string;
  readonly domain: string;
  readonly address: string;
  readonly statement?: string;
  readonly uri: string;
  readonly version: string;
  readonly chainId: string;
  readonly nonce: string;
  readonly issuedAt?: string;
  readonly expirationTime?: string;
  readonly notBefore?: string;
  readonly requestId?: string;
  readonly resources?: readonly string[];
}

export interface PersonalSignRequester {
  readonly label: string;
  readonly url?: string;
  readonly verified: false;
}

export interface PersonalSignDisplay {
  readonly format: PersonalSignEncoding;
  readonly value: string;
}

export interface PersonalSignReview {
  readonly identity: string;
  readonly chainId: string;
  readonly address: string;
  readonly requester: PersonalSignRequester;
  readonly messageHex: string;
  readonly display: PersonalSignDisplay;
  readonly encoding: PersonalSignEncoding;
  readonly byteLength: number;
  readonly expiresAt: number;
  readonly risks: readonly PersonalSignRisk[];
  readonly siwe?: PersonalSignSiwe;
}

export interface PersonalSignReviewInput {
  /** Stable local request identity, normally the WalletConnect topic and request id. */
  readonly identity: string;
  readonly chainId: string;
  readonly selectedAddress: string;
  readonly params: unknown;
  /** Peer-provided metadata. It is rendered only as explicitly unverified context. */
  readonly requester: unknown;
  /** Unix seconds. */
  readonly expiresAt: number;
}

export type PersonalSignReviewFailureCode =
  | "invalid-identity"
  | "invalid-chain"
  | "invalid-address"
  | "invalid-expiry"
  | "invalid-params"
  | "invalid-message"
  | "message-too-large"
  | "invalid-requester";

export class PersonalSignReviewError extends Error {
  constructor(readonly code: PersonalSignReviewFailureCode) {
    super(code);
    this.name = "PersonalSignReviewError";
  }
}

function fail(code: PersonalSignReviewFailureCode): never {
  throw new PersonalSignReviewError(code);
}

function isValidUnicode(value: string) {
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

function canonicalChainId(value: string) {
  if (typeof value !== "string") fail("invalid-chain");
  const match = EIP155_CHAIN.exec(value);
  if (!match?.[1] || match[1].length > 78) fail("invalid-chain");

  try {
    if (BigInt(match[1]) > MAX_EVM_CHAIN_ID) fail("invalid-chain");
  } catch {
    fail("invalid-chain");
  }
  return value;
}

function canonicalAddress(value: string) {
  if (typeof value !== "string" || !EVM_ADDRESS.test(value)) {
    fail("invalid-address");
  }
  try {
    return getAddress(value).toLowerCase();
  } catch {
    fail("invalid-address");
  }
}

function normalizeParams(params: unknown, selectedAddress: string) {
  if (!Array.isArray(params) || params.length < 2 || params.length > 3) {
    fail("invalid-params");
  }

  const first = params[0];
  const second = params[1];
  if (typeof first !== "string" || typeof second !== "string") {
    fail("invalid-params");
  }

  // Standard [message, address] wins when both values equal the selected address.
  if (matchesSelectedAddress(second, selectedAddress)) return first;
  if (matchesSelectedAddress(first, selectedAddress)) return second;
  fail("invalid-params");
}

function matchesSelectedAddress(value: string, selectedAddress: string) {
  if (!EVM_ADDRESS.test(value)) return false;
  return value.toLowerCase() === selectedAddress;
}

function hexToBytes(value: string) {
  const bytes = new Uint8Array((value.length - 2) / 2);
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Number.parseInt(
      value.slice(2 + index * 2, 4 + index * 2),
      16,
    );
  }
  return bytes;
}

function bytesToHex(bytes: Uint8Array) {
  let output = "0x";
  for (const byte of bytes) output += byte.toString(16).padStart(2, "0");
  return output;
}

function isSafeDisplayControl(codePoint: number) {
  return codePoint === 0x0a || codePoint === 0x0d;
}

function safeTextDisplay(value: string) {
  let output = "";
  let changed = false;

  for (const character of value) {
    const codePoint = character.codePointAt(0);
    if (codePoint === undefined) fail("invalid-message");
    const isControl =
      (codePoint <= 0x1f && !isSafeDisplayControl(codePoint)) ||
      (codePoint >= 0x7f && codePoint <= 0x9f) ||
      (codePoint >= 0x202a && codePoint <= 0x202e) ||
      (codePoint >= 0x2066 && codePoint <= 0x2069) ||
      /\p{Cf}/u.test(character);
    if (isControl) {
      output += `\\u{${codePoint.toString(16).toUpperCase()}}`;
      changed = true;
    } else {
      output += character;
    }
  }

  return { value: output, changed };
}

function hasUnsafeRequesterCharacter(value: string) {
  for (const character of value) {
    const codePoint = character.codePointAt(0);
    if (
      codePoint === undefined ||
      codePoint <= 0x1f ||
      (codePoint >= 0x7f && codePoint <= 0x9f) ||
      /\p{Cf}/u.test(character)
    ) {
      return true;
    }
  }
  return false;
}

function normalizeMessage(value: string) {
  if (!isValidUnicode(value)) fail("invalid-message");
  const isHexPrefixed = /^0x/i.test(value);
  if (isHexPrefixed && value.length > MAX_PERSONAL_SIGN_MESSAGE_BYTES * 2 + 2) {
    fail("message-too-large");
  }
  if (isHexPrefixed && !HEX_BYTES.test(value)) fail("invalid-message");
  if (!isHexPrefixed && value.length > MAX_PERSONAL_SIGN_MESSAGE_BYTES) {
    fail("message-too-large");
  }

  const messageHex = isHexPrefixed
    ? value.toLowerCase()
    : bytesToHex(toUtf8Bytes(value));
  const bytes = hexToBytes(messageHex);
  if (bytes.length > MAX_PERSONAL_SIGN_MESSAGE_BYTES) {
    fail("message-too-large");
  }

  if (bytes.length === 32) {
    return {
      messageHex,
      encoding: "hex" as const,
      decoded: undefined,
      display: Object.freeze({ format: "hex" as const, value: messageHex }),
      risks: ["opaque-message" as const],
    };
  }

  try {
    const decoded = toUtf8String(bytes);
    const display = safeTextDisplay(decoded);
    return {
      messageHex,
      encoding: "utf8" as const,
      decoded,
      display: Object.freeze({ format: "utf8" as const, value: display.value }),
      risks: display.changed
        ? (["non-printing-characters"] as const)
        : ([] as const),
    };
  } catch {
    return {
      messageHex,
      encoding: "hex" as const,
      decoded: undefined,
      display: Object.freeze({ format: "hex" as const, value: messageHex }),
      risks: ["opaque-message" as const],
    };
  }
}

function normalizeRequester(value: unknown): PersonalSignRequester {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  ) {
    fail("invalid-requester");
  }

  const record = value as Readonly<Record<string, unknown>>;
  if (!Object.keys(record).every((key) => key === "label" || key === "url")) {
    fail("invalid-requester");
  }
  const suppliedLabel = record.label;
  if (
    typeof suppliedLabel !== "string" ||
    suppliedLabel.length > MAX_REQUESTER_LABEL_LENGTH ||
    !isValidUnicode(suppliedLabel) ||
    hasUnsafeRequesterCharacter(suppliedLabel)
  ) {
    fail("invalid-requester");
  }
  const label =
    suppliedLabel.replace(/\s+/gu, " ").trim() || "Unknown requester";
  if (label.length > MAX_REQUESTER_LABEL_LENGTH) fail("invalid-requester");

  const suppliedUrl = record.url;
  if (suppliedUrl !== undefined && typeof suppliedUrl !== "string") {
    fail("invalid-requester");
  }
  const urlText = suppliedUrl?.trim();
  if (urlText !== undefined && !isValidUnicode(urlText))
    fail("invalid-requester");
  if (urlText !== undefined && urlText.length > MAX_REQUESTER_URL_LENGTH) {
    fail("invalid-requester");
  }

  if (!urlText) return Object.freeze({ label, verified: false });

  try {
    const url = new URL(urlText);
    if (
      (url.protocol !== "https:" && url.protocol !== "http:") ||
      !url.hostname ||
      url.username ||
      url.password
    ) {
      fail("invalid-requester");
    }
    const normalizedUrl = url.toString();
    if (normalizedUrl.length > MAX_REQUESTER_URL_LENGTH) {
      fail("invalid-requester");
    }
    return Object.freeze({ label, url: normalizedUrl, verified: false });
  } catch (error) {
    if (error instanceof PersonalSignReviewError) throw error;
    fail("invalid-requester");
  }
}

const SIWE_MARKER = "wants you to sign in with your Ethereum account";

function parseSiwe(
  message: string,
  account: string,
  chainId: string,
  requester: PersonalSignRequester,
  nowSeconds: number,
  risks: PersonalSignRisk[],
): PersonalSignSiwe | undefined {
  if (!message.includes(SIWE_MARKER)) return;
  try {
    const parsed = new SiweMessage(message);
    const exactChainId = message.match(/\nChain ID: ([0-9]+)\n/)?.[1];
    if (!exactChainId) throw new Error("missing exact SIWE chain");
    const resources = parsed.resources
      ? Object.freeze([...parsed.resources])
      : undefined;
    const siwe: PersonalSignSiwe = Object.freeze({
      ...(parsed.scheme !== undefined && { scheme: parsed.scheme }),
      domain: parsed.domain,
      address: parsed.address,
      ...(parsed.statement !== undefined && { statement: parsed.statement }),
      uri: parsed.uri,
      version: parsed.version,
      chainId: exactChainId,
      nonce: parsed.nonce,
      ...(parsed.issuedAt !== undefined && { issuedAt: parsed.issuedAt }),
      ...(parsed.expirationTime !== undefined && {
        expirationTime: parsed.expirationTime,
      }),
      ...(parsed.notBefore !== undefined && { notBefore: parsed.notBefore }),
      ...(parsed.requestId !== undefined && { requestId: parsed.requestId }),
      ...(resources !== undefined && { resources }),
    });

    risks.push("siwe-origin-unverified");
    if (requester.url && !siweOriginMatches(requester.url, siwe)) {
      risks.push("siwe-origin-mismatch");
    }
    if (siwe.address.toLowerCase() !== account) {
      risks.push("siwe-address-mismatch");
    }
    if (siwe.chainId !== chainId.slice("eip155:".length)) {
      risks.push("siwe-chain-mismatch");
    }
    const now = nowSeconds * 1_000;
    if (siwe.expirationTime && Date.parse(siwe.expirationTime) <= now) {
      risks.push("siwe-expired");
    }
    if (siwe.notBefore && Date.parse(siwe.notBefore) > now) {
      risks.push("siwe-not-yet-valid");
    }
    if (siwe.issuedAt && Date.parse(siwe.issuedAt) > now) {
      risks.push("siwe-issued-in-future");
    }
    return siwe;
  } catch {
    risks.push("siwe-malformed");
    return;
  }
}

function siweOriginMatches(origin: string, siwe: PersonalSignSiwe) {
  try {
    const originUrl = new URL(origin);
    const domainUrl = new URL(`${siwe.scheme ?? "https"}://${siwe.domain}`);
    return (
      originUrl.hostname.toLowerCase() === domainUrl.hostname.toLowerCase() &&
      (originUrl.port || undefined) === (domainUrl.port || undefined)
    );
  } catch {
    return false;
  }
}

/**
 * Converts an admitted personal_sign request into a bounded, native-ready review
 * payload. This is intentionally domain-only: it neither advertises nor signs.
 */
export function createPersonalSignReview(
  input: PersonalSignReviewInput,
  nowSeconds: number,
): PersonalSignReview {
  if (
    typeof input.identity !== "string" ||
    input.identity.length === 0 ||
    input.identity.length > MAX_PERSONAL_SIGN_IDENTITY_LENGTH ||
    !REQUEST_IDENTITY.test(input.identity)
  ) {
    fail("invalid-identity");
  }
  if (!Number.isSafeInteger(nowSeconds)) fail("invalid-expiry");
  if (
    !Number.isSafeInteger(input.expiresAt) ||
    input.expiresAt <= nowSeconds ||
    input.expiresAt - nowSeconds > MAX_PERSONAL_SIGN_TTL_SECONDS
  ) {
    fail("invalid-expiry");
  }

  const chainId = canonicalChainId(input.chainId);
  const address = canonicalAddress(input.selectedAddress);
  const message = normalizeMessage(normalizeParams(input.params, address));
  const requester = normalizeRequester(input.requester);
  const mutableRisks: PersonalSignRisk[] = [
    "unverified-requester",
    ...message.risks,
  ];
  const siwe =
    message.decoded !== undefined
      ? parseSiwe(
          message.decoded,
          address,
          chainId,
          requester,
          nowSeconds,
          mutableRisks,
        )
      : undefined;
  const risks = Object.freeze(mutableRisks);

  return Object.freeze({
    identity: input.identity,
    chainId,
    address,
    requester,
    messageHex: message.messageHex,
    display: message.display,
    encoding: message.encoding,
    byteLength: (message.messageHex.length - 2) / 2,
    expiresAt: input.expiresAt,
    risks,
    ...(siwe !== undefined && { siwe }),
  });
}
