import {
  AbiCoder,
  getAddress,
  keccak256,
  Signature,
  Transaction,
  verifyAuthorization,
  ZeroAddress,
} from "ethers";

import type { SecretAccount } from "./account";
import type { EvmChainConfig } from "./chain";
import { parseEip7702AccountCode } from "./eip7702Awareness";

export const EIP7702_REVOCATION_PROFILE =
  "eip7702-self-revocation-type4-v1" as const;
export const EIP7702_REVOCATION_ZERO_DELEGATE = ZeroAddress;
export const EIP7702_REVOCATION_INTRINSIC_GAS = 46_000n;
export const EIP7702_REVOCATION_MAX_TTL_MS = 60_000;

const HASH = /^0x[0-9a-f]{64}$/;
const OPERATION_ID = /^txop:[0-9a-f]{32}$/;
const HALF_ORDER =
  0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0n;
const MAX_NONCE = BigInt(Number.MAX_SAFE_INTEGER);
const MAX_GAS_LIMIT = 12_500_000n;
const MAX_FEE_PER_GAS = 9_999_000_000_000n;
const DUMMY_AUTHORIZATION_SIGNATURE = Object.freeze({
  yParity: 0 as const,
  r: `0x${"0".repeat(63)}1`,
  s: `0x${"0".repeat(63)}1`,
});
const DUMMY_AUTHORIZATION = Signature.from(DUMMY_AUTHORIZATION_SIGNATURE);

export class Eip7702RevocationError extends Error {
  constructor(
    readonly code:
      "invalid-preflight" | "invalid-operation" | "expired" | "invalid-result",
  ) {
    super(`EIP-7702 revocation failed: ${code}`);
    this.name = "Eip7702RevocationError";
  }
}

export interface Eip7702RevocationPreflight {
  readonly phase: "eip7702-revocation-preflight-evidence";
  readonly profile: typeof EIP7702_REVOCATION_PROFILE;
  readonly confirmable: false;
  readonly signer: SecretAccount;
  readonly chain: EvmChainConfig;
  readonly transaction: Readonly<{
    readonly chainId: bigint;
    readonly nonce: bigint;
    readonly authorizationNonce: bigint;
    readonly expectedFinalNonce: bigint;
    readonly to: string;
    readonly value: 0n;
    readonly data: "0x";
    readonly gasLimit: bigint;
    readonly maxFeePerGas: bigint;
    readonly maxPriorityFeePerGas: bigint;
    readonly authorizationAddress: typeof ZeroAddress;
    /** Nonbroadcastable outer-unsigned commitment with a fixed dummy auth signature. */
    readonly templateSerialized: `0x04${string}`;
  }>;
  readonly evidence: Readonly<{
    readonly configFingerprint: `0x${string}`;
    readonly anchorNumber: bigint;
    readonly anchorHash: `0x${string}`;
    readonly currentDelegate: string;
    readonly authorityCode: `0x${string}`;
    readonly delegateCodeHash: `0x${string}`;
    readonly anchoredBalance: bigint;
    readonly pendingBalance: bigint;
    readonly maximumNativeFee: bigint;
    readonly nativeBalanceAfter: bigint;
    readonly simulationSucceeded: true;
    readonly observedAtMs: number;
    readonly expiresAtMs: number;
  }>;
  readonly fingerprint: `0x${string}`;
}

export interface CreateEip7702RevocationPreflightInput {
  readonly signer: SecretAccount;
  readonly chain: EvmChainConfig;
  readonly configFingerprint: string;
  readonly anchorNumber: bigint;
  readonly anchorHash: string;
  readonly authorityCode: string;
  readonly delegateCode: string;
  readonly anchoredBalance: bigint;
  readonly pendingBalance: bigint;
  readonly nonce: bigint;
  readonly gasLimit: bigint;
  readonly maxFeePerGas: bigint;
  readonly maxPriorityFeePerGas: bigint;
  readonly simulationSucceeded: true;
  readonly observedAtMs: number;
  readonly expiresAtMs: number;
}

export interface Eip7702RevocationSigningRequest {
  readonly kind: "eip7702Revocation";
  readonly phase: "eip7702-revocation-signing-request";
  readonly profile: typeof EIP7702_REVOCATION_PROFILE;
  readonly confirmable: false;
  readonly operationId: `txop:${string}`;
  readonly signer: Readonly<{
    readonly id: string;
    readonly type: "seed" | "private-key";
    readonly address: string;
    readonly vaultId: string;
    readonly derivationPath: string | null;
  }>;
  readonly chain: Readonly<{
    readonly id: string;
    readonly name: string;
    readonly testnet: boolean;
    readonly currency: Readonly<{ symbol: string; decimals: number }>;
  }>;
  readonly transaction: Readonly<{
    readonly chainId: string;
    readonly nonce: string;
    readonly authorizationNonce: string;
    readonly expectedFinalNonce: string;
    readonly to: string;
    readonly value: "0";
    readonly data: "0x";
    readonly gasLimit: string;
    readonly maxFeePerGas: string;
    readonly maxPriorityFeePerGas: string;
    readonly authorizationAddress: typeof ZeroAddress;
    readonly templateSerialized: `0x04${string}`;
  }>;
  readonly reviewEvidence: Readonly<{
    readonly currentDelegate: string;
    readonly delegateCodeHash: `0x${string}`;
    readonly maximumNativeFee: string;
    readonly nativeBalanceAfter: string;
    readonly simulationSucceeded: true;
    readonly warnings: readonly ("testnet" | "delegated-account")[];
  }>;
  readonly configFingerprint: `0x${string}`;
  readonly preflightFingerprint: `0x${string}`;
  readonly evidenceExpiresAtMs: number;
  readonly createdAtMs: number;
}

export type Eip7702RevocationSigningAuthorization =
  | Readonly<{
      readonly outcome: "signed";
      readonly phase: "signed-eip7702-revocation-evidence";
      readonly profile: typeof EIP7702_REVOCATION_PROFILE;
      readonly broadcastable: false;
      readonly operationId: `txop:${string}`;
      readonly identity: `txop:${string}`;
      readonly rawTransaction: `0x04${string}`;
      readonly transactionHash: `0x${string}`;
      readonly preflightFingerprint: `0x${string}`;
      readonly recoveredSigner: string;
      readonly evidenceExpiresAtMs: number;
    }>
  | Readonly<{
      readonly outcome: "rejected" | "expired" | "interrupted";
      readonly identity: `txop:${string}`;
    }>;

function fail(code: Eip7702RevocationError["code"]): never {
  throw new Eip7702RevocationError(code);
}

function time(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) <= 0) {
    fail("invalid-preflight");
  }
  return value as number;
}

function checkedHash(value: unknown): `0x${string}` {
  if (typeof value !== "string" || !HASH.test(value)) {
    fail("invalid-preflight");
  }
  return value as `0x${string}`;
}

function templateTransaction(input: CreateEip7702RevocationPreflightInput) {
  const transaction = Transaction.from({
    type: 4,
    chainId: BigInt(input.chain.id.slice("eip155:".length)),
    nonce: Number(input.nonce),
    to: input.signer.address,
    value: 0n,
    data: "0x",
    gasLimit: input.gasLimit,
    maxFeePerGas: input.maxFeePerGas,
    maxPriorityFeePerGas: input.maxPriorityFeePerGas,
    accessList: [],
    authorizationList: [
      {
        address: ZeroAddress,
        chainId: BigInt(input.chain.id.slice("eip155:".length)),
        nonce: input.nonce + 1n,
        signature: DUMMY_AUTHORIZATION,
      },
    ],
  });
  if (transaction.signature !== null || transaction.type !== 4) {
    fail("invalid-preflight");
  }
  return transaction;
}

export function createEip7702RevocationPreflight(
  input: CreateEip7702RevocationPreflightInput,
): Eip7702RevocationPreflight {
  const chainId = BigInt(input.chain.id.slice("eip155:".length));
  const signer = getAddress(input.signer.address);
  const accountCode = parseEip7702AccountCode(input.authorityCode);
  if (
    signer !== input.signer.address ||
    chainId === 0n ||
    (input.chain.id !== "eip155:1" && input.chain.id !== "eip155:11155111") ||
    accountCode.kind !== "delegated" ||
    input.nonce < 0n ||
    input.nonce > MAX_NONCE - 2n ||
    input.gasLimit < EIP7702_REVOCATION_INTRINSIC_GAS ||
    input.gasLimit > MAX_GAS_LIMIT ||
    input.maxFeePerGas <= 0n ||
    input.maxFeePerGas > MAX_FEE_PER_GAS ||
    input.maxPriorityFeePerGas < 0n ||
    input.maxPriorityFeePerGas > input.maxFeePerGas ||
    input.anchoredBalance < 0n ||
    input.pendingBalance < 0n ||
    input.simulationSucceeded !== true
  ) {
    fail("invalid-preflight");
  }
  const observedAtMs = time(input.observedAtMs);
  const expiresAtMs = time(input.expiresAtMs);
  if (
    expiresAtMs <= observedAtMs ||
    expiresAtMs - observedAtMs > EIP7702_REVOCATION_MAX_TTL_MS
  ) {
    fail("invalid-preflight");
  }
  const anchorHash = checkedHash(input.anchorHash);
  const configFingerprint = checkedHash(input.configFingerprint);
  const delegateCodeHash = keccak256(input.delegateCode) as `0x${string}`;
  const maximumNativeFee = input.gasLimit * input.maxFeePerGas;
  const minimumBalance =
    input.anchoredBalance < input.pendingBalance
      ? input.anchoredBalance
      : input.pendingBalance;
  if (minimumBalance < maximumNativeFee) fail("invalid-preflight");
  const transaction = templateTransaction(input);
  const templateSerialized = transaction.unsignedSerialized as `0x04${string}`;
  const fingerprint = keccak256(
    AbiCoder.defaultAbiCoder().encode(
      [
        "string",
        "address",
        "uint256",
        "bytes32",
        "uint256",
        "bytes32",
        "address",
        "bytes32",
        "uint256",
        "uint256",
        "uint256",
        "uint256",
        "uint256",
        "bytes32",
        "uint256",
      ],
      [
        EIP7702_REVOCATION_PROFILE,
        signer,
        chainId,
        configFingerprint,
        input.anchorNumber,
        anchorHash,
        accountCode.delegate,
        delegateCodeHash,
        input.nonce,
        input.nonce + 1n,
        input.gasLimit,
        input.maxFeePerGas,
        input.maxPriorityFeePerGas,
        keccak256(templateSerialized),
        expiresAtMs,
      ],
    ),
  ) as `0x${string}`;
  return Object.freeze({
    phase: "eip7702-revocation-preflight-evidence",
    profile: EIP7702_REVOCATION_PROFILE,
    confirmable: false,
    signer: Object.freeze({ ...input.signer }),
    chain: Object.freeze({
      ...input.chain,
      nativeCurrency: Object.freeze({ ...input.chain.nativeCurrency }),
      rpcEndpoints: Object.freeze(
        input.chain.rpcEndpoints.map((endpoint) =>
          Object.freeze({ ...endpoint }),
        ),
      ),
    }),
    transaction: Object.freeze({
      chainId,
      nonce: input.nonce,
      authorizationNonce: input.nonce + 1n,
      expectedFinalNonce: input.nonce + 2n,
      to: signer,
      value: 0n,
      data: "0x",
      gasLimit: input.gasLimit,
      maxFeePerGas: input.maxFeePerGas,
      maxPriorityFeePerGas: input.maxPriorityFeePerGas,
      authorizationAddress: ZeroAddress,
      templateSerialized,
    }),
    evidence: Object.freeze({
      configFingerprint,
      anchorNumber: input.anchorNumber,
      anchorHash,
      currentDelegate: accountCode.delegate,
      authorityCode: input.authorityCode.toLowerCase() as `0x${string}`,
      delegateCodeHash,
      anchoredBalance: input.anchoredBalance,
      pendingBalance: input.pendingBalance,
      maximumNativeFee,
      nativeBalanceAfter: minimumBalance - maximumNativeFee,
      simulationSucceeded: true,
      observedAtMs,
      expiresAtMs,
    }),
    fingerprint,
  });
}

export function createEip7702RevocationSigningRequest(
  preflight: Eip7702RevocationPreflight,
  operationId: string,
  createdAtMs: number,
): Eip7702RevocationSigningRequest {
  if (
    !OPERATION_ID.test(operationId) ||
    !Number.isSafeInteger(createdAtMs) ||
    createdAtMs <= 0 ||
    createdAtMs > preflight.evidence.expiresAtMs
  ) {
    fail("invalid-operation");
  }
  const tx = preflight.transaction;
  return Object.freeze({
    kind: "eip7702Revocation",
    phase: "eip7702-revocation-signing-request",
    profile: EIP7702_REVOCATION_PROFILE,
    confirmable: false,
    operationId: operationId as `txop:${string}`,
    signer: Object.freeze({ ...preflight.signer }),
    chain: Object.freeze({
      id: preflight.chain.id,
      name: preflight.chain.name,
      testnet: preflight.chain.testnet,
      currency: Object.freeze({
        symbol: preflight.chain.nativeCurrency.symbol,
        decimals: preflight.chain.nativeCurrency.decimals,
      }),
    }),
    transaction: Object.freeze({
      chainId: tx.chainId.toString(),
      nonce: tx.nonce.toString(),
      authorizationNonce: tx.authorizationNonce.toString(),
      expectedFinalNonce: tx.expectedFinalNonce.toString(),
      to: tx.to,
      value: "0",
      data: "0x",
      gasLimit: tx.gasLimit.toString(),
      maxFeePerGas: tx.maxFeePerGas.toString(),
      maxPriorityFeePerGas: tx.maxPriorityFeePerGas.toString(),
      authorizationAddress: ZeroAddress,
      templateSerialized: tx.templateSerialized,
    }),
    reviewEvidence: Object.freeze({
      currentDelegate: preflight.evidence.currentDelegate,
      delegateCodeHash: preflight.evidence.delegateCodeHash,
      maximumNativeFee: preflight.evidence.maximumNativeFee.toString(),
      nativeBalanceAfter: preflight.evidence.nativeBalanceAfter.toString(),
      simulationSucceeded: true,
      warnings: Object.freeze([
        ...(preflight.chain.testnet ? (["testnet"] as const) : []),
        "delegated-account" as const,
      ]),
    }),
    configFingerprint: preflight.evidence.configFingerprint,
    preflightFingerprint: preflight.fingerprint,
    evidenceExpiresAtMs: preflight.evidence.expiresAtMs,
    createdAtMs,
  });
}

function sameTransactionTemplate(
  signed: Transaction,
  template: Transaction,
): boolean {
  const auth = signed.authorizationList?.[0];
  const expectedAuth = template.authorizationList?.[0];
  return (
    signed.type === 4 &&
    signed.chainId === template.chainId &&
    signed.nonce === template.nonce &&
    signed.to === template.to &&
    signed.value === 0n &&
    signed.data === "0x" &&
    signed.gasLimit === template.gasLimit &&
    signed.maxFeePerGas === template.maxFeePerGas &&
    signed.maxPriorityFeePerGas === template.maxPriorityFeePerGas &&
    signed.accessList?.length === 0 &&
    signed.authorizationList?.length === 1 &&
    auth?.address === ZeroAddress &&
    auth.chainId === expectedAuth?.chainId &&
    auth.nonce === expectedAuth.nonce
  );
}

export function verifyEip7702RevocationSigningResult(
  request: Eip7702RevocationSigningRequest,
  candidate: unknown,
  nowMs: () => number = Date.now,
): Eip7702RevocationSigningAuthorization {
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
    fail("invalid-result");
  }
  const keys = Reflect.ownKeys(candidate);
  if (keys.some((key) => typeof key !== "string")) fail("invalid-result");
  const record = candidate as Record<string, unknown>;
  if (
    record.outcome === "rejected" ||
    record.outcome === "expired" ||
    record.outcome === "interrupted"
  ) {
    if (keys.length !== 2 || record.identity !== request.operationId) {
      fail("invalid-result");
    }
    return Object.freeze({
      outcome: record.outcome,
      identity: request.operationId,
    });
  }
  if (
    record.outcome !== "signed" ||
    record.phase !== "signed-eip7702-revocation-evidence" ||
    record.profile !== EIP7702_REVOCATION_PROFILE ||
    record.broadcastable !== false ||
    record.operationId !== request.operationId ||
    record.identity !== request.operationId ||
    record.preflightFingerprint !== request.preflightFingerprint ||
    record.evidenceExpiresAtMs !== request.evidenceExpiresAtMs ||
    typeof record.rawTransaction !== "string" ||
    typeof record.transactionHash !== "string" ||
    record.recoveredSigner !== request.signer.address ||
    keys.length !== 11 ||
    nowMs() >= request.evidenceExpiresAtMs
  ) {
    fail("invalid-result");
  }
  let signed: Transaction;
  let template: Transaction;
  try {
    signed = Transaction.from(record.rawTransaction);
    template = Transaction.from(request.transaction.templateSerialized);
  } catch {
    fail("invalid-result");
  }
  const auth = signed.authorizationList?.[0];
  let authSigner: string;
  try {
    if (!auth) fail("invalid-result");
    authSigner = verifyAuthorization(
      {
        address: auth.address,
        chainId: auth.chainId,
        nonce: auth.nonce,
      },
      auth.signature,
    );
  } catch {
    fail("invalid-result");
  }
  const outerSignature = signed.signature;
  if (
    !/^0x04[0-9a-f]+$/.test(record.rawTransaction) ||
    !HASH.test(record.transactionHash as string) ||
    outerSignature === null ||
    auth === undefined ||
    !signed.isValid() ||
    BigInt(outerSignature.r) === 0n ||
    BigInt(outerSignature._s) === 0n ||
    BigInt(outerSignature._s) > HALF_ORDER ||
    BigInt(auth.signature.r) === 0n ||
    BigInt(auth.signature._s) === 0n ||
    BigInt(auth.signature._s) > HALF_ORDER ||
    signed.serialized !== record.rawTransaction ||
    signed.hash !== record.transactionHash ||
    keccak256(record.rawTransaction as string) !== record.transactionHash ||
    signed.from !== request.signer.address ||
    authSigner !== request.signer.address ||
    !sameTransactionTemplate(signed, template) ||
    auth.nonce.toString() !== request.transaction.authorizationNonce
  ) {
    fail("invalid-result");
  }
  return Object.freeze({
    outcome: "signed",
    phase: "signed-eip7702-revocation-evidence",
    profile: EIP7702_REVOCATION_PROFILE,
    broadcastable: false,
    operationId: request.operationId,
    identity: request.operationId,
    rawTransaction: record.rawTransaction as `0x04${string}`,
    transactionHash: record.transactionHash as `0x${string}`,
    preflightFingerprint: request.preflightFingerprint,
    recoveredSigner: request.signer.address,
    evidenceExpiresAtMs: request.evidenceExpiresAtMs,
  });
}
