import { getAddress, keccak256, Transaction } from "ethers";

import {
  ERC20_TRANSFER_PREFLIGHT_PROFILE,
  erc20TokenIdentityFingerprint,
  validateErc20TransferPreflight,
  type Erc20TransferPreflight,
} from "./erc20TransferPreflight";
import type { Eip1559FeeEditPreparation } from "./eip1559FeeEdit";
import type { OpStackL1FeeEvidence } from "./opStackFee";

const OPERATION_ID = /^txop:[0-9a-f]{32}$/;
const HASH = /^0x[0-9a-f]{64}$/;
const HALF_ORDER =
  0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0n;

export class Erc20TransferSigningError extends Error {
  constructor(
    readonly code:
      "invalid-preflight" | "invalid-operation" | "expired" | "invalid-result",
  ) {
    super(code);
    this.name = "Erc20TransferSigningError";
  }
}

export interface Erc20TransferSigningRequest {
  readonly kind: "erc20Transfer";
  readonly phase: "erc20-transfer-signing-request";
  readonly profile: typeof ERC20_TRANSFER_PREFLIGHT_PROFILE;
  readonly confirmable: false;
  readonly operationId: `txop:${string}`;
  readonly signer: Readonly<{
    id: string;
    type: "seed" | "private-key";
    address: string;
    vaultId: string;
    derivationPath: string | null;
  }>;
  readonly chain: Readonly<{
    readonly id: "eip155:1" | "eip155:11155111" | "eip155:8453";
    readonly name: "Mainnet" | "Sepolia" | "Base";
    readonly testnet: boolean;
    readonly currency: Readonly<{
      readonly symbol: "ETH" | "sepETH";
      readonly decimals: 18;
    }>;
  }>;
  readonly token: Readonly<{
    readonly contractAddress: string;
    readonly decimals: number;
    readonly provenanceFingerprint: `0x${string}`;
  }>;
  readonly transfer: Readonly<{ recipient: string; amount: string }>;
  readonly transaction: Readonly<{
    readonly chainId: string;
    readonly nonce: string;
    readonly to: string;
    readonly value: "0";
    readonly data: `0x${string}`;
    readonly gasLimit: string;
    readonly maxFeePerGas: string;
    readonly maxPriorityFeePerGas: string;
    readonly unsignedSerialized: `0x02${string}`;
  }>;
  /** Human-review facts derived only from the exact admitted preflight. */
  readonly reviewEvidence: Readonly<{
    readonly maximumNativeFee: string;
    readonly tokenBalanceAfter: string;
    readonly nativeBalanceAfter: string;
    readonly provenance: "custom" | "reviewed-catalog";
    readonly warnings: readonly (
      "testnet" | "unverified-recipient" | "custom-token"
    )[];
    /** Exact user-fee preparation, omitted from automatic-fee requests. */
    readonly feeEdit?: Eip1559FeeEditPreparation;
    readonly additionalFee?: OpStackL1FeeEvidence;
  }>;
  readonly configFingerprint: `0x${string}`;
  /** Native ABI name: exact preflight evidence commitment. */
  readonly preflightReviewFingerprint: `0x${string}`;
  readonly evidenceExpiresAtMs: number;
  readonly createdAtMs: number;
}

export type Erc20TransferSigningAuthorization =
  | Readonly<{
      readonly outcome: "signed";
      readonly phase: "signed-erc20-transfer-evidence";
      readonly profile: typeof ERC20_TRANSFER_PREFLIGHT_PROFILE;
      readonly broadcastable: false;
      readonly operationId: `txop:${string}`;
      readonly identity: `txop:${string}`;
      readonly rawTransaction: `0x02${string}`;
      readonly transactionHash: `0x${string}`;
      readonly preflightReviewFingerprint: `0x${string}`;
      readonly recoveredSigner: string;
      readonly evidenceExpiresAtMs: number;
    }>
  | Readonly<{
      readonly outcome: "rejected" | "expired" | "interrupted";
      readonly identity: `txop:${string}`;
    }>;

function fail(code: Erc20TransferSigningError["code"]): never {
  throw new Erc20TransferSigningError(code);
}

function time(value: unknown, code: Erc20TransferSigningError["code"]): number {
  if (!Number.isSafeInteger(value) || (value as number) <= 0) fail(code);
  return value as number;
}

export function createErc20TransferSigningRequest(
  preflightCandidate: unknown,
  operationId: string,
  createdAtMs: number,
): Erc20TransferSigningRequest {
  let preflight: Erc20TransferPreflight;
  try {
    preflight = validateErc20TransferPreflight(preflightCandidate);
  } catch {
    fail("invalid-preflight");
  }
  if (
    !OPERATION_ID.test(operationId) ||
    time(createdAtMs, "invalid-operation") >=
      preflight.rail.evidence.expiresAtMs
  )
    fail("invalid-operation");
  const transaction = preflight.rail.unsignedTransaction;
  const chain = preflight.rail.chain;
  if (
    transaction.value !== 0n ||
    transaction.to.toLowerCase() !==
      preflight.token.contractAddress.toLowerCase() ||
    (chain.id !== "eip155:1" &&
      chain.id !== "eip155:11155111" &&
      chain.id !== "eip155:8453")
  )
    fail("invalid-preflight");
  const requestChain =
    chain.id === "eip155:1" &&
    chain.name === "Mainnet" &&
    chain.testnet === false &&
    chain.currency.symbol === "ETH"
      ? Object.freeze({
          id: "eip155:1" as const,
          name: "Mainnet" as const,
          testnet: false as const,
          currency: Object.freeze({
            symbol: "ETH" as const,
            decimals: 18 as const,
          }),
        })
      : chain.id === "eip155:11155111" &&
          chain.name === "Sepolia" &&
          chain.testnet === true &&
          chain.currency.symbol === "sepETH"
        ? Object.freeze({
            id: "eip155:11155111" as const,
            name: "Sepolia" as const,
            testnet: true as const,
            currency: Object.freeze({
              symbol: "sepETH" as const,
              decimals: 18 as const,
            }),
          })
        : chain.id === "eip155:8453" &&
            chain.name === "Base" &&
            chain.testnet === false &&
            chain.currency.symbol === "ETH"
          ? Object.freeze({
              id: "eip155:8453" as const,
              name: "Base" as const,
              testnet: false as const,
              currency: Object.freeze({
                symbol: "ETH" as const,
                decimals: 18 as const,
              }),
            })
          : fail("invalid-preflight");
  return Object.freeze({
    kind: "erc20Transfer",
    phase: "erc20-transfer-signing-request",
    profile: ERC20_TRANSFER_PREFLIGHT_PROFILE,
    confirmable: false,
    operationId: operationId as `txop:${string}`,
    signer: Object.freeze({ ...preflight.rail.signer }),
    chain: Object.freeze({
      ...requestChain,
    }),
    token: Object.freeze({
      contractAddress: getAddress(preflight.token.contractAddress),
      decimals: preflight.token.decimals,
      provenanceFingerprint: erc20TokenIdentityFingerprint(preflight.token),
    }),
    transfer: Object.freeze({
      recipient: getAddress(preflight.transfer.recipient),
      amount: preflight.transfer.amount.toString(),
    }),
    transaction: Object.freeze({
      chainId: transaction.chainId.toString(),
      nonce: transaction.nonce.toString(),
      to: transaction.to,
      value: "0",
      data: transaction.data,
      gasLimit: transaction.gasLimit.toString(),
      maxFeePerGas: transaction.maxFeePerGas.toString(),
      maxPriorityFeePerGas: transaction.maxPriorityFeePerGas.toString(),
      unsignedSerialized: transaction.serialized as `0x02${string}`,
    }),
    reviewEvidence: Object.freeze({
      maximumNativeFee: preflight.nativeFeeCoverage.maximumFee.toString(),
      tokenBalanceAfter: preflight.tokenBalance.after.toString(),
      nativeBalanceAfter:
        preflight.nativeFeeCoverage.remainingMinimum.toString(),
      provenance: preflight.token.source,
      warnings: Object.freeze([
        ...(preflight.rail.chain.testnet ? (["testnet"] as const) : []),
        "unverified-recipient" as const,
        ...(preflight.token.source === "custom"
          ? (["custom-token"] as const)
          : []),
      ]),
      ...(preflight.rail.evidence.feeEdit
        ? { feeEdit: preflight.rail.evidence.feeEdit }
        : {}),
      ...(preflight.rail.evidence.additionalFee?.kind === "op-stack-l1-fee"
        ? { additionalFee: preflight.rail.evidence.additionalFee }
        : {}),
    }),
    configFingerprint: preflight.rail.evidence
      .configFingerprint as `0x${string}`,
    preflightReviewFingerprint: preflight.fingerprint,
    evidenceExpiresAtMs: preflight.rail.evidence.expiresAtMs,
    createdAtMs,
  });
}

/** Validates exact signed bytes; no native result itself grants broadcast authority. */
export function verifyErc20TransferSigningResult(
  request: Erc20TransferSigningRequest,
  candidate: unknown,
  nowMs: () => number = Date.now,
): Erc20TransferSigningAuthorization {
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate))
    fail("invalid-result");
  const ownKeys = Reflect.ownKeys(candidate);
  if (ownKeys.some((key) => typeof key !== "string")) fail("invalid-result");
  const record = Object.create(null) as Record<string, unknown>;
  for (const key of ownKeys) {
    const descriptor = Object.getOwnPropertyDescriptor(candidate, key);
    if (!descriptor?.enumerable || !("value" in descriptor))
      fail("invalid-result");
    record[key as string] = descriptor.value;
  }
  if (
    record.outcome === "rejected" ||
    record.outcome === "expired" ||
    record.outcome === "interrupted"
  ) {
    if (ownKeys.length !== 2 || record.identity !== request.operationId)
      fail("invalid-result");
    return Object.freeze({
      outcome: record.outcome,
      identity: request.operationId,
    });
  }
  if (
    record.outcome !== "signed" ||
    record.phase !== "signed-erc20-transfer-evidence" ||
    record.profile !== ERC20_TRANSFER_PREFLIGHT_PROFILE ||
    record.broadcastable !== false ||
    record.operationId !== request.operationId ||
    record.identity !== request.operationId ||
    record.preflightReviewFingerprint !== request.preflightReviewFingerprint ||
    record.evidenceExpiresAtMs !== request.evidenceExpiresAtMs ||
    typeof record.rawTransaction !== "string" ||
    typeof record.transactionHash !== "string" ||
    typeof record.recoveredSigner !== "string" ||
    ownKeys.length !== 11 ||
    nowMs() >= request.evidenceExpiresAtMs
  )
    fail("invalid-result");
  let transaction: Transaction;
  try {
    transaction = Transaction.from(record.rawTransaction);
  } catch {
    fail("invalid-result");
  }
  const decodedRecipient = `0x${transaction.data.slice(34, 74)}`;
  const decodedAmount = BigInt(`0x${transaction.data.slice(74)}`);
  if (
    !/^0x02[0-9a-f]+$/.test(record.rawTransaction) ||
    !HASH.test(record.transactionHash) ||
    transaction.type !== 2 ||
    transaction.signature === null ||
    !transaction.isValid() ||
    BigInt(transaction.signature.r) === 0n ||
    BigInt(transaction.signature._s) === 0n ||
    BigInt(transaction.signature._s) > HALF_ORDER ||
    transaction.serialized !== record.rawTransaction ||
    transaction.unsignedSerialized !== request.transaction.unsignedSerialized ||
    transaction.hash !== record.transactionHash ||
    keccak256(record.rawTransaction) !== record.transactionHash ||
    transaction.from !== request.signer.address ||
    record.recoveredSigner !== request.signer.address ||
    transaction.chainId.toString() !== request.transaction.chainId ||
    transaction.to !== request.transaction.to ||
    transaction.value !== 0n ||
    transaction.data !== request.transaction.data ||
    getAddress(decodedRecipient) !== request.transfer.recipient ||
    decodedAmount.toString() !== request.transfer.amount
  )
    fail("invalid-result");
  return Object.freeze({
    outcome: "signed",
    phase: "signed-erc20-transfer-evidence",
    profile: ERC20_TRANSFER_PREFLIGHT_PROFILE,
    broadcastable: false,
    operationId: request.operationId,
    identity: request.operationId,
    rawTransaction: record.rawTransaction as `0x02${string}`,
    transactionHash: record.transactionHash as `0x${string}`,
    preflightReviewFingerprint: request.preflightReviewFingerprint,
    recoveredSigner: request.signer.address,
    evidenceExpiresAtMs: request.evidenceExpiresAtMs,
  });
}
