import type {
  WrenVaultEip712V3SignRequest,
  WrenVaultEip712V3SignResult,
  WrenVaultEip712V4SignRequest,
  WrenVaultPersonalSignRequest,
  WrenVaultSigningRequest,
} from "../../../modules/wren-vault/src/WrenVault.types";
import {
  isCanonicalDerivationPath,
  type SecretAccount,
} from "../../domain/account";
import {
  MAX_PERSONAL_SIGN_TTL_SECONDS,
  MAX_PERSONAL_SIGN_IDENTITY_LENGTH,
  MAX_PERSONAL_SIGN_MESSAGE_BYTES,
  MAX_REQUESTER_LABEL_LENGTH,
  MAX_REQUESTER_URL_LENGTH,
  type PersonalSignReview,
} from "../../domain/personalSign";
import {
  MAX_EIP712_IDENTITY_LENGTH,
  MAX_EIP712_PAYLOAD_BYTES,
  MAX_EIP712_REQUESTER_LABEL_LENGTH,
  MAX_EIP712_REQUESTER_URL_LENGTH,
  MAX_EIP712_TTL_SECONDS,
  type Eip712Review,
} from "../../domain/eip712";
import type { Eip712V3CompatibilityReview } from "../../domain/eip712V3Compatibility";
import type {
  NativeEip712V4SignResult,
  NativePersonalSignResult,
  NativeSigningResult,
} from "../../ports/vault";
import { getBytes, keccak256, recoverAddress, verifyMessage } from "ethers";

const REQUEST_IDENTITY = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;
const CHAIN_ID = /^eip155:([1-9][0-9]*)$/;
const ADDRESS = /^0x[0-9a-f]{40}$/;
const MESSAGE = /^0x(?:[0-9a-f]{2})*$/;
const DIGEST = /^0x[0-9a-f]{64}$/;
const SIGNATURE = /^0x[0-9a-f]{128}(?:1b|1c)$/;
const MAX_CHAIN_ID = (1n << 256n) - 1n;
const UNSAFE_REQUESTER_TEXT = /[\u0000-\u001f\u007f-\u009f\p{Cf}]/u;

interface SigningRequestBaseReview {
  readonly identity: string;
  readonly chainId: string;
  readonly address: string;
  readonly expiresAt: number;
  readonly requester: Readonly<{
    readonly verified: boolean;
    readonly label: string;
    readonly url?: string;
  }>;
}

interface SigningRequestLimits {
  readonly label: string;
  readonly maxIdentityLength: number;
  readonly maxTtlSeconds: number;
  readonly maxRequesterLabelLength: number;
  readonly maxRequesterUrlLength: number;
}

function normalizeSigningRequestBase(
  account: SecretAccount,
  review: SigningRequestBaseReview,
  nowSeconds: number,
  limits: SigningRequestLimits,
) {
  const { label } = limits;
  if (!Number.isSafeInteger(nowSeconds)) {
    throw new Error("Invalid current time");
  }
  if (
    !REQUEST_IDENTITY.test(review.identity) ||
    review.identity.length > limits.maxIdentityLength
  ) {
    throw new Error(`Invalid ${label} identity`);
  }
  const chainMatch = CHAIN_ID.exec(review.chainId);
  if (!chainMatch?.[1] || BigInt(chainMatch[1]) > MAX_CHAIN_ID) {
    throw new Error(`Invalid ${label} chain`);
  }
  if (
    !ADDRESS.test(review.address) ||
    review.address !== account.address.toLowerCase()
  ) {
    throw new Error(
      `${label.charAt(0).toUpperCase()}${label.slice(1)} account mismatch`,
    );
  }
  if (!/^[0-9a-f]{32}$/.test(account.vaultId)) {
    throw new Error(`Invalid ${label} vault`);
  }
  if (account.type !== "seed" && account.type !== "private-key") {
    throw new Error(`Invalid ${label} account type`);
  }
  const expectedPath = account.derivationPath;
  if (
    (account.type === "seed" &&
      (expectedPath === null || !isCanonicalDerivationPath(expectedPath))) ||
    (account.type === "private-key" && expectedPath !== null)
  ) {
    throw new Error(`Invalid ${label} derivation path`);
  }
  if (
    !Number.isSafeInteger(review.expiresAt) ||
    review.expiresAt <= nowSeconds ||
    review.expiresAt - nowSeconds > limits.maxTtlSeconds
  ) {
    throw new Error(`Invalid ${label} expiry`);
  }
  if (
    review.requester.verified !== false ||
    review.requester.label.length === 0 ||
    review.requester.label.length > limits.maxRequesterLabelLength ||
    UNSAFE_REQUESTER_TEXT.test(review.requester.label) ||
    (review.requester.url !== undefined &&
      !isCanonicalRequesterUrl(
        review.requester.url,
        limits.maxRequesterUrlLength,
      ))
  ) {
    throw new Error(`Invalid ${label} requester`);
  }
  return {
    identity: review.identity,
    vaultId: account.vaultId,
    accountType: account.type,
    address: review.address,
    derivationPath: expectedPath,
    chainId: review.chainId,
    expiresAt: review.expiresAt,
    requesterLabel: review.requester.label,
    requesterUrl: review.requester.url ?? null,
  };
}

function assertValidEip712Payload(
  review: Readonly<{
    readonly typedDataHex: string;
    readonly byteLength: number;
  }>,
  label: string,
): void {
  if (
    !MESSAGE.test(review.typedDataHex) ||
    review.typedDataHex.length <= 2 ||
    (review.typedDataHex.length - 2) / 2 !== review.byteLength ||
    review.byteLength > MAX_EIP712_PAYLOAD_BYTES
  ) {
    throw new Error(`Invalid ${label} payload`);
  }
}

export function normalizePersonalSignRequest(
  account: SecretAccount,
  review: PersonalSignReview,
  nowSeconds: number,
): WrenVaultPersonalSignRequest {
  const base = normalizeSigningRequestBase(account, review, nowSeconds, {
    label: "personal-sign",
    maxIdentityLength: MAX_PERSONAL_SIGN_IDENTITY_LENGTH,
    maxTtlSeconds: MAX_PERSONAL_SIGN_TTL_SECONDS,
    maxRequesterLabelLength: MAX_REQUESTER_LABEL_LENGTH,
    maxRequesterUrlLength: MAX_REQUESTER_URL_LENGTH,
  });
  if (
    !MESSAGE.test(review.messageHex) ||
    (review.messageHex.length - 2) / 2 > MAX_PERSONAL_SIGN_MESSAGE_BYTES
  ) {
    throw new Error("Invalid personal-sign message");
  }
  return Object.freeze({
    kind: "personalSign",
    ...base,
    messageHex: review.messageHex,
  });
}

export function normalizeEip712V4SignRequest(
  account: SecretAccount,
  review: Eip712Review,
  nowSeconds: number,
): WrenVaultEip712V4SignRequest {
  if (
    review.version !== "V4" ||
    !DIGEST.test(review.domainSeparator) ||
    !DIGEST.test(review.messageHash) ||
    !DIGEST.test(review.digest)
  ) {
    throw new Error("Invalid EIP-712 review evidence");
  }
  const base = normalizeSigningRequestBase(account, review, nowSeconds, {
    label: "EIP-712",
    maxIdentityLength: MAX_EIP712_IDENTITY_LENGTH,
    maxTtlSeconds: MAX_EIP712_TTL_SECONDS,
    maxRequesterLabelLength: MAX_EIP712_REQUESTER_LABEL_LENGTH,
    maxRequesterUrlLength: MAX_EIP712_REQUESTER_URL_LENGTH,
  });
  assertValidEip712Payload(review, "EIP-712");
  return Object.freeze({
    kind: "eip712V4",
    ...base,
    typedDataHex: review.typedDataHex,
  });
}

export function normalizeEip712V3SignRequest(
  account: SecretAccount,
  review: Eip712V3CompatibilityReview,
  nowSeconds: number,
): WrenVaultEip712V3SignRequest {
  if (review.version !== "V3" || review.signable !== false) {
    throw new Error("Invalid EIP-712 V3 review evidence");
  }
  const base = normalizeSigningRequestBase(account, review, nowSeconds, {
    label: "EIP-712 V3",
    maxIdentityLength: MAX_EIP712_IDENTITY_LENGTH,
    maxTtlSeconds: MAX_EIP712_TTL_SECONDS,
    maxRequesterLabelLength: MAX_EIP712_REQUESTER_LABEL_LENGTH,
    maxRequesterUrlLength: MAX_EIP712_REQUESTER_URL_LENGTH,
  });
  assertValidEip712Payload(review, "EIP-712 V3");
  return Object.freeze({
    kind: "eip712V3",
    ...base,
    typedDataHex: review.typedDataHex,
    sourceCommitment: keccak256(review.typedDataHex) as `0x${string}`,
  });
}

function isCanonicalRequesterUrl(
  value: string,
  maxLength = MAX_REQUESTER_URL_LENGTH,
) {
  if (value.length > maxLength) return false;
  try {
    const url = new URL(value);
    return (
      (url.protocol === "https:" || url.protocol === "http:") &&
      Boolean(url.hostname) &&
      !url.username &&
      !url.password &&
      url.toString() === value
    );
  } catch {
    return false;
  }
}

export function decodePersonalSignResult(
  request: WrenVaultPersonalSignRequest,
  candidate: unknown,
): NativePersonalSignResult {
  return decodeSigningResult(request, candidate, (signature) => {
    try {
      return verifyMessage(
        getBytes(request.messageHex),
        signature,
      ).toLowerCase();
    } catch {
      throw new Error("Native vault returned an invalid signature");
    }
  });
}

export function decodeEip712V4SignResult(
  request: WrenVaultEip712V4SignRequest,
  expectedDigest: string,
  candidate: unknown,
): NativeEip712V4SignResult {
  if (!DIGEST.test(expectedDigest)) {
    throw new Error("Invalid EIP-712 review digest");
  }
  return decodeSigningResult(request, candidate, (signature) => {
    try {
      return recoverAddress(expectedDigest, signature).toLowerCase();
    } catch {
      throw new Error("Native vault returned an invalid signature");
    }
  });
}

export function decodeEip712V3SignResult(
  request: WrenVaultEip712V3SignRequest,
  candidate: unknown,
): WrenVaultEip712V3SignResult {
  if (!isPlainDataRecord(candidate)) {
    throw new Error("Native vault returned an invalid EIP-712 V3 result");
  }
  const result = candidate;
  if (result.identity !== request.identity) {
    throw new Error("Native vault returned the wrong EIP-712 V3 identity");
  }
  if (result.outcome !== "signed") {
    if (
      result.outcome !== "rejected" &&
      result.outcome !== "expired" &&
      result.outcome !== "interrupted"
    ) {
      throw new Error("Native vault returned an invalid EIP-712 V3 outcome");
    }
    assertExactKeys(result, ["identity", "outcome"]);
    return Object.freeze({
      outcome: result.outcome,
      identity: request.identity,
    });
  }

  assertExactKeys(result, [
    "digest",
    "identity",
    "inputCommitment",
    "outcome",
    "signature",
    "signer",
  ]);
  if (
    typeof result.inputCommitment !== "string" ||
    !DIGEST.test(result.inputCommitment) ||
    result.inputCommitment !== request.sourceCommitment ||
    keccak256(request.typedDataHex) !== request.sourceCommitment ||
    typeof result.digest !== "string" ||
    !DIGEST.test(result.digest) ||
    typeof result.signature !== "string" ||
    !SIGNATURE.test(result.signature) ||
    typeof result.signer !== "string" ||
    !ADDRESS.test(result.signer) ||
    result.signer !== request.address
  ) {
    throw new Error("Native vault returned invalid EIP-712 V3 evidence");
  }
  let recovered: string;
  try {
    recovered = recoverAddress(result.digest, result.signature).toLowerCase();
  } catch {
    throw new Error("Native vault returned an invalid EIP-712 V3 signature");
  }
  if (recovered !== request.address) {
    throw new Error(
      "Native vault returned EIP-712 V3 evidence for another account",
    );
  }
  return Object.freeze({
    outcome: "signed",
    identity: request.identity,
    inputCommitment: request.sourceCommitment,
    digest: result.digest as `0x${string}`,
    signature: result.signature as `0x${string}`,
    signer: request.address,
  });
}

function decodeSigningResult(
  request: WrenVaultSigningRequest,
  candidate: unknown,
  recoverSigner: (signature: string) => string,
): NativeSigningResult {
  if (!isPlainDataRecord(candidate)) {
    throw new Error("Native vault returned an invalid signing result");
  }
  const result = candidate;
  if (result.identity !== request.identity) {
    throw new Error("Native vault returned the wrong signing identity");
  }
  if (result.outcome === "signed") {
    assertExactKeys(result, ["identity", "outcome", "signature"]);
    if (
      typeof result.signature !== "string" ||
      !SIGNATURE.test(result.signature)
    ) {
      throw new Error("Native vault returned an invalid signature");
    }
    if (recoverSigner(result.signature) !== request.address) {
      throw new Error("Native vault returned a signature for another account");
    }
    return Object.freeze({
      outcome: "signed",
      identity: request.identity,
      signature: result.signature,
    });
  }
  if (
    result.outcome !== "rejected" &&
    result.outcome !== "expired" &&
    result.outcome !== "interrupted"
  ) {
    throw new Error("Native vault returned an invalid signing outcome");
  }
  assertExactKeys(result, ["identity", "outcome"]);
  return Object.freeze({ outcome: result.outcome, identity: request.identity });
}

function isPlainDataRecord(
  candidate: unknown,
): candidate is Record<string, unknown> {
  if (
    candidate === null ||
    typeof candidate !== "object" ||
    Array.isArray(candidate)
  ) {
    return false;
  }
  const prototype = Object.getPrototypeOf(candidate);
  if (prototype !== Object.prototype && prototype !== null) return false;
  if (Object.getOwnPropertySymbols(candidate).length !== 0) return false;
  return Object.values(Object.getOwnPropertyDescriptors(candidate)).every(
    (descriptor) =>
      descriptor.enumerable === true &&
      Object.prototype.hasOwnProperty.call(descriptor, "value"),
  );
}

function assertExactKeys(candidate: object, expected: readonly string[]) {
  const actual = Object.keys(candidate).sort();
  if (
    actual.length !== expected.length ||
    actual.some((key, index) => key !== expected[index])
  ) {
    throw new Error("Native vault returned unexpected signing fields");
  }
}
