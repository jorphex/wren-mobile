import {
  matchesImportedSigningChain,
  signingChainKeys,
  usesOpStackFees,
} from "./chainSigningProfiles";
import { getAddress, keccak256, Transaction } from "ethers";

import { createSecretAccount } from "./account";
import { canonicalizeEip155ChainId } from "./chain";
import { createContact } from "./contact";
import {
  revalidateNativeTransferPreflight,
  type NativeTransferPreflight,
} from "./nativeTransferPreflight";
import {
  revalidateEip1559FeeEditPreparation,
  type Eip1559FeeEditPreparation,
} from "./eip1559FeeEdit";
import {
  encodeOpStackFeeAmounts,
  hasOperatorFee,
  OP_STACK_GAS_PRICE_ORACLE,
} from "./opStackFee";

const OPERATION_ID = /^txop:[0-9a-f]{32}$/;
const HASH = /^0x[0-9a-f]{64}$/;
const RAW_TYPE_2_TRANSACTION = /^0x02[0-9a-f]+$/;
const CANONICAL_DECIMAL = /^(0|[1-9][0-9]*)$/;
const MAX_RAW_TRANSACTION_BYTES = 1_024;
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
const MAX_GAS_LIMIT = 12_500_000n;
const MAX_FEE_PER_GAS = 9_999_000_000_000n;
const MAX_UINT64 = (1n << 64n) - 1n;
const MAX_UINT256 = (1n << 256n) - 1n;
const MAX_UINT256_DECIMAL_DIGITS = 78;
const MAX_NONCE_DECIMAL_DIGITS = 16;
const MAX_GAS_DECIMAL_DIGITS = 8;
const MAX_BLOCK_DECIMAL_DIGITS = 20;
const SECP256K1_HALF_ORDER =
  0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0n;

export const NATIVE_TRANSFER_EXECUTION_VALIDATION = Object.freeze({
  InvalidPreflight: "invalid-preflight",
  UnsupportedTransaction: "unsupported-transaction",
  InvalidOperationId: "invalid-operation-id",
  InvalidCurrentTime: "invalid-current-time",
  ExpiredEvidence: "expired-evidence",
  InvalidRequest: "invalid-request",
  RequestExpired: "request-expired",
  InvalidResultShape: "invalid-result-shape",
  IdentityMismatch: "identity-mismatch",
  RawTransactionInvalid: "raw-transaction-invalid",
  TransactionMismatch: "transaction-mismatch",
  SignerMismatch: "signer-mismatch",
  SignatureInvalid: "signature-invalid",
} as const);

export type NativeTransferExecutionErrorCode =
  (typeof NATIVE_TRANSFER_EXECUTION_VALIDATION)[keyof typeof NATIVE_TRANSFER_EXECUTION_VALIDATION];

export class NativeTransferExecutionError extends Error {
  constructor(readonly code: NativeTransferExecutionErrorCode) {
    super(code);
    this.name = "NativeTransferExecutionError";
  }
}

export interface NativeTransferSigningRequest {
  readonly kind: "nativeTransfer";
  readonly phase: "native-transfer-signing-request";
  /** Signing admission is owned by a future native controller, not this value. */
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
    readonly currency: Readonly<{
      readonly symbol: string;
      readonly decimals: number;
    }>;
  }>;
  readonly recipient: Readonly<{
    readonly address: string;
    readonly contact?: Readonly<{
      readonly contactId: string;
      readonly label: string;
      readonly address: string;
      readonly contactUpdatedAt: number;
      readonly trust: "local-unverified";
    }>;
  }>;
  readonly transaction: Readonly<{
    readonly type: "eip1559";
    readonly chainId: string;
    readonly nonce: string;
    readonly to: string;
    readonly value: string;
    readonly gasLimit: string;
    readonly maxFeePerGas: string;
    readonly maxPriorityFeePerGas: string;
    readonly data: "0x";
    readonly accessList: readonly [];
    readonly unsignedSerialized: string;
  }>;
  readonly reviewEvidence: Readonly<{
    readonly availableBalance: string;
    readonly simulation: Readonly<{
      readonly blockNumber: string;
      readonly gasUsed: string;
      readonly succeeded: true;
    }>;
    readonly recipientCode: "no-code" | "contract" | "eip-7702-delegation";
    readonly additionalFee?: Readonly<{
      readonly kind: "op-stack-l1-fee";
      readonly l1Fee: string;
      readonly operatorFee?: string;
      readonly oracle: typeof OP_STACK_GAS_PRICE_ORACLE;
      readonly unsignedTransaction: `0x02${string}`;
    }>;
    /** Exact immutable user-fee preparation; omitted from automatic requests. */
    readonly feeEdit?: Eip1559FeeEditPreparation;
  }>;
  readonly preflightFingerprint: string;
  readonly configFingerprint: string;
  readonly evidenceExpiresAtMs: number;
  readonly createdAtMs: number;
}

/** Signed bytes are evidence only; they grant no broadcast authority. */
export type NativeTransferSigningAuthorization =
  | Readonly<{
      readonly outcome: "signed";
      readonly phase: "signed-transaction-evidence";
      readonly broadcastable: false;
      readonly operationId: `txop:${string}`;
      readonly identity: `txop:${string}`;
      readonly rawTransaction: string;
      readonly transactionHash: string;
      readonly preflightFingerprint: string;
      readonly evidenceExpiresAtMs: number;
    }>
  | Readonly<{
      readonly outcome: "rejected" | "expired" | "interrupted";
      readonly identity: `txop:${string}`;
    }>;

type ExactRecord = Record<string, unknown>;

function fail(code: NativeTransferExecutionErrorCode): never {
  throw new NativeTransferExecutionError(code);
}

function exactRecord(
  input: unknown,
  keys: readonly string[],
  code: NativeTransferExecutionErrorCode,
): ExactRecord {
  if (!input || typeof input !== "object" || Array.isArray(input)) fail(code);
  try {
    const prototype = Object.getPrototypeOf(input);
    const ownKeys = Reflect.ownKeys(input);
    if (
      (prototype !== Object.prototype && prototype !== null) ||
      ownKeys.length !== keys.length ||
      ownKeys.some((key) => typeof key !== "string" || !keys.includes(key))
    ) {
      fail(code);
    }
    const output = Object.create(null) as ExactRecord;
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(input, key);
      if (!descriptor?.enumerable || !("value" in descriptor)) fail(code);
      output[key] = descriptor.value;
    }
    return output;
  } catch (error) {
    if (error instanceof NativeTransferExecutionError) throw error;
    fail(code);
  }
}

function ownDataValue(
  input: unknown,
  key: string,
  code: NativeTransferExecutionErrorCode,
): unknown {
  try {
    const descriptor =
      input && typeof input === "object"
        ? Object.getOwnPropertyDescriptor(input, key)
        : undefined;
    if (!descriptor?.enumerable || !("value" in descriptor)) fail(code);
    return descriptor.value;
  } catch (error) {
    if (error instanceof NativeTransferExecutionError) throw error;
    fail(code);
  }
}

function freezeDeep<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>)) {
      freezeDeep(child);
    }
  }
  return value;
}

function validHash(value: unknown): value is string {
  return typeof value === "string" && HASH.test(value);
}

function canonicalDecimalText(value: unknown, maximumDigits: number): boolean {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= maximumDigits &&
    CANONICAL_DECIMAL.test(value)
  );
}

function canonicalAddress(value: unknown): string {
  if (typeof value !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(value)) {
    fail(NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidPreflight);
  }
  try {
    const canonical = getAddress(value);
    if (canonical !== value || canonical === ZERO_ADDRESS) {
      fail(NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidPreflight);
    }
    return canonical;
  } catch (error) {
    if (error instanceof NativeTransferExecutionError) throw error;
    fail(NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidPreflight);
  }
}

function decimal(value: unknown): string {
  if (typeof value !== "bigint" || value < 0n) {
    fail(NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidPreflight);
  }
  return value.toString();
}

function canonicalFeeEdit(
  candidate: unknown,
  expected: Readonly<{
    chainId: string;
    signerId: string;
    signerAddress: string;
    configFingerprint: string;
    nonce: bigint;
    to: string;
    value: bigint;
    gasLimit: bigint;
    maxFeePerGas: bigint;
    maxPriorityFeePerGas: bigint;
    unsignedSerialized: string;
  }>,
): Eip1559FeeEditPreparation {
  let preparation: Eip1559FeeEditPreparation;
  try {
    preparation = revalidateEip1559FeeEditPreparation(candidate);
  } catch {
    fail(NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidRequest);
  }
  if (
    preparation.source.profile !== "native-transfer-type2-v1" ||
    preparation.source.chainId !== expected.chainId ||
    preparation.source.configFingerprint !== expected.configFingerprint ||
    preparation.source.signerId !== expected.signerId ||
    preparation.source.signerAddress !== expected.signerAddress ||
    preparation.edited.chainId !== expected.chainId ||
    preparation.edited.nonce !== expected.nonce ||
    preparation.edited.to !== expected.to ||
    preparation.edited.value !== expected.value ||
    preparation.edited.data !== "0x" ||
    preparation.edited.gasLimit !== expected.gasLimit ||
    preparation.edited.maxFeePerGas !== expected.maxFeePerGas ||
    preparation.edited.maxPriorityFeePerGas !== expected.maxPriorityFeePerGas ||
    preparation.edited.unsignedSerialized !== expected.unsignedSerialized
  ) {
    fail(NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidRequest);
  }
  return preparation;
}

function canonicalPreflight(preflight: unknown): NativeTransferSigningRequest {
  let validatedPreflight: NativeTransferPreflight;
  try {
    validatedPreflight = revalidateNativeTransferPreflight(preflight);
  } catch {
    fail(NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidPreflight);
  }
  const root = exactRecord(
    validatedPreflight,
    [
      "phase",
      "confirmable",
      "signer",
      "chain",
      "recipient",
      "amount",
      "evidence",
      "gas",
      "fee",
      "maximumFee",
      "maximumCost",
      "remainingBalance",
      "unsignedTransaction",
      "risks",
      "fingerprint",
    ],
    NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidPreflight,
  );
  if (
    root.phase !== "priced-preflight-evidence" ||
    root.confirmable !== false
  ) {
    fail(NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidPreflight);
  }

  const signer = exactRecord(
    root.signer,
    ["id", "type", "address", "vaultId", "derivationPath"],
    NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidPreflight,
  );
  let validatedSigner: ReturnType<typeof createSecretAccount>;
  try {
    validatedSigner = createSecretAccount({
      type: signer.type as "seed" | "private-key",
      address: signer.address as string,
      vaultId: signer.vaultId as string,
      derivationPath: signer.derivationPath as string | null,
    });
  } catch {
    fail(NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidPreflight);
  }
  if (
    signer.id !== validatedSigner.id ||
    signer.address !== validatedSigner.address ||
    signer.type !== validatedSigner.type ||
    signer.vaultId !== validatedSigner.vaultId ||
    signer.derivationPath !== validatedSigner.derivationPath
  ) {
    fail(NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidPreflight);
  }

  const chain = exactRecord(
    root.chain,
    signingChainKeys(root.chain),
    NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidPreflight,
  );
  const currency = exactRecord(
    chain.currency,
    ["symbol", "decimals"],
    NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidPreflight,
  );
  let chainId: string;
  try {
    chainId = canonicalizeEip155ChainId(chain.id);
  } catch {
    fail(NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidPreflight);
  }
  if (
    !matchesImportedSigningChain(chain, currency, "native-transfer") ||
    typeof chain.name !== "string" ||
    chain.name.length === 0 ||
    chain.name !== chain.name.trim() ||
    typeof chain.testnet !== "boolean" ||
    typeof currency.symbol !== "string" ||
    currency.symbol.length === 0 ||
    currency.symbol !== currency.symbol.trim() ||
    !Number.isInteger(currency.decimals) ||
    (currency.decimals as number) < 0 ||
    (currency.decimals as number) > 255
  ) {
    fail(NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidPreflight);
  }

  const recipientHasContact =
    !!root.recipient &&
    typeof root.recipient === "object" &&
    Object.hasOwn(root.recipient, "contact");
  const recipient = exactRecord(
    root.recipient,
    recipientHasContact ? ["address", "contact"] : ["address"],
    NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidPreflight,
  );
  const recipientAddress = canonicalAddress(recipient.address);
  let validatedContact: NativeTransferSigningRequest["recipient"]["contact"];
  if (recipientHasContact) {
    const contact = exactRecord(
      recipient.contact,
      ["kind", "contactId", "label", "address", "contactUpdatedAt", "trust"],
      NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidPreflight,
    );
    if (
      contact.kind !== "contact" ||
      contact.trust !== "local-unverified" ||
      !Number.isSafeInteger(contact.contactUpdatedAt) ||
      (contact.contactUpdatedAt as number) <= 0
    ) {
      fail(NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidPreflight);
    }
    try {
      const canonical = createContact({
        id: contact.contactId as string,
        label: contact.label as string,
        address: contact.address as string,
        createdAt: 1,
        updatedAt: contact.contactUpdatedAt as number,
      });
      if (
        canonical.address !== recipientAddress ||
        canonical.address !== contact.address ||
        canonical.label !== contact.label
      ) {
        fail(NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidPreflight);
      }
      validatedContact = {
        contactId: canonical.id,
        label: canonical.label,
        address: canonical.address,
        contactUpdatedAt: canonical.updatedAt,
        trust: "local-unverified",
      };
    } catch (error) {
      if (error instanceof NativeTransferExecutionError) throw error;
      fail(NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidPreflight);
    }
  }

  const amount = exactRecord(
    root.amount,
    ["baseUnits"],
    NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidPreflight,
  );
  const feeKind = ownDataValue(
    root.fee,
    "kind",
    NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidPreflight,
  );
  const fee = exactRecord(
    root.fee,
    feeKind === "eip1559"
      ? [
          "kind",
          "nextBaseFeePerGas",
          "maxBaseFeePerGas",
          "maxPriorityFeePerGas",
          "maxFeePerGas",
        ]
      : ["kind", "gasPrice"],
    NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidPreflight,
  );
  if (fee.kind !== "eip1559") {
    fail(NATIVE_TRANSFER_EXECUTION_VALIDATION.UnsupportedTransaction);
  }

  const unsignedType = ownDataValue(
    root.unsignedTransaction,
    "type",
    NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidPreflight,
  );
  const unsigned = exactRecord(
    root.unsignedTransaction,
    unsignedType === "eip1559"
      ? [
          "type",
          "chainId",
          "nonce",
          "to",
          "value",
          "gasLimit",
          "maxFeePerGas",
          "maxPriorityFeePerGas",
          "data",
          "serialized",
        ]
      : [
          "type",
          "chainId",
          "nonce",
          "to",
          "value",
          "gasLimit",
          "gasPrice",
          "data",
          "serialized",
        ],
    NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidPreflight,
  );
  if (unsigned.type !== "eip1559") {
    fail(NATIVE_TRANSFER_EXECUTION_VALIDATION.UnsupportedTransaction);
  }

  let hasFeeEdit = false;
  let hasAdditionalFee = false;
  try {
    hasFeeEdit =
      root.evidence !== null &&
      typeof root.evidence === "object" &&
      !Array.isArray(root.evidence) &&
      Object.hasOwn(root.evidence, "feeEdit");
    hasAdditionalFee =
      root.evidence !== null &&
      typeof root.evidence === "object" &&
      !Array.isArray(root.evidence) &&
      Object.hasOwn(root.evidence, "additionalFee");
  } catch {
    fail(NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidPreflight);
  }
  const evidence = exactRecord(
    root.evidence,
    [
      "configFingerprint",
      "additionalFeeSemantics",
      ...(hasAdditionalFee ? ["additionalFee"] : []),
      ...(hasFeeEdit ? ["feeEdit"] : []),
      "block",
      "balances",
      "nonces",
      "code",
      "simulation",
      "observedAtMs",
      "evaluatedAtMs",
      "expiresAtMs",
    ],
    NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidPreflight,
  );
  if (
    !validHash(root.fingerprint) ||
    !validHash(evidence.configFingerprint) ||
    (evidence.additionalFeeSemantics !== "none" &&
      evidence.additionalFeeSemantics !== "op-stack-l1-fee") ||
    !Number.isSafeInteger(evidence.expiresAtMs) ||
    (evidence.expiresAtMs as number) <= 0
  ) {
    fail(NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidPreflight);
  }
  const additionalFee = hasAdditionalFee
    ? exactRecord(
        evidence.additionalFee,
        [
          "kind",
          "l1Fee",
          "oracle",
          "unsignedTransaction",
          ...(hasOperatorFee(evidence.additionalFee) ? ["operatorFee"] : []),
        ],
        NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidPreflight,
      )
    : undefined;
  if (
    usesOpStackFees(chainId) !== !!additionalFee ||
    (additionalFee &&
      (evidence.additionalFeeSemantics !== "op-stack-l1-fee" ||
        additionalFee.kind !== "op-stack-l1-fee" ||
        typeof additionalFee.l1Fee !== "bigint" ||
        additionalFee.l1Fee < 0n ||
        additionalFee.l1Fee > MAX_UINT256 ||
        (hasOperatorFee(additionalFee) &&
          (typeof additionalFee.operatorFee !== "bigint" ||
            additionalFee.operatorFee < 0n ||
            additionalFee.operatorFee > MAX_UINT256)) ||
        additionalFee.oracle !== OP_STACK_GAS_PRICE_ORACLE ||
        additionalFee.unsignedTransaction !== unsigned.serialized))
  ) {
    fail(NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidPreflight);
  }

  const feeEdit = hasFeeEdit
    ? canonicalFeeEdit(evidence.feeEdit, {
        chainId,
        signerId: validatedSigner.id,
        signerAddress: validatedSigner.address,
        configFingerprint: evidence.configFingerprint as string,
        nonce: unsigned.nonce as bigint,
        to: recipientAddress,
        value: unsigned.value as bigint,
        gasLimit: unsigned.gasLimit as bigint,
        maxFeePerGas: unsigned.maxFeePerGas as bigint,
        maxPriorityFeePerGas: unsigned.maxPriorityFeePerGas as bigint,
        unsignedSerialized: unsigned.serialized as string,
      })
    : undefined;

  const numericChainId = BigInt(chainId.slice("eip155:".length));
  let decoded: Transaction;
  try {
    if (
      typeof unsigned.serialized !== "string" ||
      !/^0x02[0-9a-f]+$/.test(unsigned.serialized)
    ) {
      fail(NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidPreflight);
    }
    decoded = Transaction.from(unsigned.serialized);
  } catch (error) {
    if (error instanceof NativeTransferExecutionError) throw error;
    fail(NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidPreflight);
  }

  const nonce = decimal(unsigned.nonce);
  const value = decimal(unsigned.value);
  const gasLimit = decimal(unsigned.gasLimit);
  const maxFeePerGas = decimal(unsigned.maxFeePerGas);
  const maxPriorityFeePerGas = decimal(unsigned.maxPriorityFeePerGas);
  if (
    unsigned.chainId !== numericChainId ||
    unsigned.to !== recipientAddress ||
    unsigned.data !== "0x" ||
    amount.baseUnits !== unsigned.value ||
    fee.maxFeePerGas !== unsigned.maxFeePerGas ||
    fee.maxPriorityFeePerGas !== unsigned.maxPriorityFeePerGas ||
    decoded.type !== 2 ||
    decoded.chainId !== numericChainId ||
    decoded.nonce !== Number(unsigned.nonce) ||
    decoded.to !== recipientAddress ||
    decoded.value !== unsigned.value ||
    decoded.gasLimit !== unsigned.gasLimit ||
    decoded.maxFeePerGas !== unsigned.maxFeePerGas ||
    decoded.maxPriorityFeePerGas !== unsigned.maxPriorityFeePerGas ||
    decoded.data !== "0x" ||
    decoded.accessList === null ||
    decoded.accessList.length !== 0 ||
    decoded.signature !== null ||
    decoded.unsignedSerialized !== unsigned.serialized
  ) {
    fail(NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidPreflight);
  }

  return freezeDeep({
    kind: "nativeTransfer" as const,
    phase: "native-transfer-signing-request" as const,
    confirmable: false as const,
    operationId: "txop:00000000000000000000000000000000" as const,
    signer: {
      id: validatedSigner.id,
      type: validatedSigner.type,
      address: validatedSigner.address,
      vaultId: validatedSigner.vaultId,
      derivationPath: validatedSigner.derivationPath,
    },
    chain: {
      id: chainId,
      name: chain.name as string,
      testnet: chain.testnet as boolean,
      ...(typeof chain.signingProfileHash === "string"
        ? { signingProfileHash: chain.signingProfileHash }
        : {}),
      currency: {
        symbol: currency.symbol as string,
        decimals: currency.decimals as number,
      },
    },
    recipient: validatedContact
      ? { address: recipientAddress, contact: validatedContact }
      : { address: recipientAddress },
    transaction: {
      type: "eip1559" as const,
      chainId: numericChainId.toString(),
      nonce,
      to: recipientAddress,
      value,
      gasLimit,
      maxFeePerGas,
      maxPriorityFeePerGas,
      data: "0x" as const,
      accessList: [] as const,
      unsignedSerialized: unsigned.serialized as string,
    },
    reviewEvidence: {
      availableBalance: (
        validatedPreflight.remainingBalance + validatedPreflight.maximumCost
      ).toString(),
      simulation: {
        blockNumber:
          validatedPreflight.evidence.simulation.blockNumber.toString(),
        gasUsed: validatedPreflight.evidence.simulation.gasUsed.toString(),
        succeeded: true as const,
      },
      recipientCode: validatedPreflight.evidence.code.recipient.classification,
      ...(additionalFee
        ? {
            additionalFee: {
              kind: "op-stack-l1-fee" as const,
              ...encodeOpStackFeeAmounts(
                {
                  l1Fee: additionalFee.l1Fee as bigint,
                  operatorFee: additionalFee.operatorFee as bigint | undefined,
                },
                (value) => value.toString(),
              ),
              oracle: OP_STACK_GAS_PRICE_ORACLE,
              unsignedTransaction: unsigned.serialized as `0x02${string}`,
            },
          }
        : {}),
      ...(feeEdit ? { feeEdit } : {}),
    },
    preflightFingerprint: root.fingerprint,
    configFingerprint: evidence.configFingerprint,
    evidenceExpiresAtMs: evidence.expiresAtMs as number,
    createdAtMs: 0,
  });
}

/**
 * Convert priced evidence into exact public signing provenance. This remains
 * non-confirmable and contains no caller-provided digest or display verdict.
 */
export function createNativeTransferSigningRequest(
  preflight: NativeTransferPreflight,
  operationId: string,
  nowMs: number,
): NativeTransferSigningRequest {
  if (!OPERATION_ID.test(operationId)) {
    fail(NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidOperationId);
  }
  if (!Number.isSafeInteger(nowMs) || nowMs < 0) {
    fail(NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidCurrentTime);
  }
  const canonical = canonicalPreflight(preflight);
  if (nowMs >= canonical.evidenceExpiresAtMs) {
    fail(NATIVE_TRANSFER_EXECUTION_VALIDATION.ExpiredEvidence);
  }
  return freezeDeep({
    ...canonical,
    operationId: operationId as `txop:${string}`,
    createdAtMs: nowMs,
  });
}

function canonicalRequest(
  input: NativeTransferSigningRequest,
): NativeTransferSigningRequest {
  const root = exactRecord(
    input,
    [
      "kind",
      "phase",
      "confirmable",
      "operationId",
      "signer",
      "chain",
      "recipient",
      "transaction",
      "reviewEvidence",
      "preflightFingerprint",
      "configFingerprint",
      "evidenceExpiresAtMs",
      "createdAtMs",
    ],
    NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidRequest,
  );
  if (
    root.kind !== "nativeTransfer" ||
    root.phase !== "native-transfer-signing-request" ||
    root.confirmable !== false ||
    typeof root.operationId !== "string" ||
    !OPERATION_ID.test(root.operationId) ||
    !validHash(root.preflightFingerprint) ||
    !validHash(root.configFingerprint) ||
    !Number.isSafeInteger(root.createdAtMs) ||
    !Number.isSafeInteger(root.evidenceExpiresAtMs) ||
    (root.createdAtMs as number) < 0 ||
    (root.evidenceExpiresAtMs as number) <= (root.createdAtMs as number)
  ) {
    fail(NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidRequest);
  }

  const signer = exactRecord(
    root.signer,
    ["id", "type", "address", "vaultId", "derivationPath"],
    NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidRequest,
  );
  let account: ReturnType<typeof createSecretAccount>;
  try {
    account = createSecretAccount({
      type: signer.type as "seed" | "private-key",
      address: signer.address as string,
      vaultId: signer.vaultId as string,
      derivationPath: signer.derivationPath as string | null,
    });
  } catch {
    fail(NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidRequest);
  }
  if (signer.id !== account.id || signer.address !== account.address) {
    fail(NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidRequest);
  }

  const chain = exactRecord(
    root.chain,
    signingChainKeys(root.chain),
    NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidRequest,
  );
  const currency = exactRecord(
    chain.currency,
    ["symbol", "decimals"],
    NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidRequest,
  );
  let chainId: string;
  try {
    chainId = canonicalizeEip155ChainId(chain.id);
  } catch {
    fail(NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidRequest);
  }
  if (
    !matchesImportedSigningChain(chain, currency, "native-transfer") ||
    typeof chain.name !== "string" ||
    chain.name.length === 0 ||
    chain.name !== chain.name.trim() ||
    typeof chain.testnet !== "boolean" ||
    typeof currency.symbol !== "string" ||
    currency.symbol.length === 0 ||
    currency.symbol !== currency.symbol.trim() ||
    !Number.isInteger(currency.decimals) ||
    (currency.decimals as number) < 0 ||
    (currency.decimals as number) > 255
  ) {
    fail(NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidRequest);
  }

  const hasContact =
    !!root.recipient &&
    typeof root.recipient === "object" &&
    Object.hasOwn(root.recipient, "contact");
  const recipient = exactRecord(
    root.recipient,
    hasContact ? ["address", "contact"] : ["address"],
    NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidRequest,
  );
  const recipientAddress = (() => {
    try {
      const value = getAddress(recipient.address as string);
      if (value !== recipient.address || value === ZERO_ADDRESS) {
        throw new Error();
      }
      return value;
    } catch {
      fail(NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidRequest);
    }
  })();
  let canonicalContact: NativeTransferSigningRequest["recipient"]["contact"];
  if (hasContact) {
    const contact = exactRecord(
      recipient.contact,
      ["contactId", "label", "address", "contactUpdatedAt", "trust"],
      NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidRequest,
    );
    if (
      contact.trust !== "local-unverified" ||
      !Number.isSafeInteger(contact.contactUpdatedAt) ||
      (contact.contactUpdatedAt as number) <= 0
    ) {
      fail(NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidRequest);
    }
    try {
      const validated = createContact({
        id: contact.contactId as string,
        label: contact.label as string,
        address: contact.address as string,
        createdAt: 1,
        updatedAt: contact.contactUpdatedAt as number,
      });
      if (
        validated.address !== recipientAddress ||
        validated.address !== contact.address ||
        validated.label !== contact.label
      ) {
        fail(NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidRequest);
      }
      canonicalContact = {
        contactId: validated.id,
        label: validated.label,
        address: validated.address,
        contactUpdatedAt: validated.updatedAt,
        trust: "local-unverified",
      };
    } catch (error) {
      if (error instanceof NativeTransferExecutionError) throw error;
      fail(NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidRequest);
    }
  }

  const transaction = exactRecord(
    root.transaction,
    [
      "type",
      "chainId",
      "nonce",
      "to",
      "value",
      "gasLimit",
      "maxFeePerGas",
      "maxPriorityFeePerGas",
      "data",
      "accessList",
      "unsignedSerialized",
    ],
    NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidRequest,
  );
  if (
    transaction.type !== "eip1559" ||
    !canonicalDecimalText(transaction.chainId, MAX_UINT256_DECIMAL_DIGITS) ||
    transaction.chainId !== chainId.slice("eip155:".length) ||
    transaction.to !== recipientAddress ||
    transaction.data !== "0x" ||
    !Array.isArray(transaction.accessList) ||
    transaction.accessList.length !== 0 ||
    !Object.isFrozen(transaction.accessList) ||
    !canonicalDecimalText(transaction.nonce, MAX_NONCE_DECIMAL_DIGITS) ||
    !canonicalDecimalText(transaction.value, MAX_UINT256_DECIMAL_DIGITS) ||
    !canonicalDecimalText(transaction.gasLimit, MAX_GAS_DECIMAL_DIGITS) ||
    !canonicalDecimalText(
      transaction.maxFeePerGas,
      MAX_UINT256_DECIMAL_DIGITS,
    ) ||
    !canonicalDecimalText(
      transaction.maxPriorityFeePerGas,
      MAX_UINT256_DECIMAL_DIGITS,
    ) ||
    typeof transaction.unsignedSerialized !== "string" ||
    transaction.unsignedSerialized.length > 2 + MAX_RAW_TRANSACTION_BYTES * 2 ||
    !RAW_TYPE_2_TRANSACTION.test(transaction.unsignedSerialized)
  ) {
    fail(NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidRequest);
  }
  let decoded: Transaction;
  let decodedUnsignedSerialized: string;
  try {
    decoded = Transaction.from(transaction.unsignedSerialized);
    decodedUnsignedSerialized = decoded.unsignedSerialized;
  } catch {
    fail(NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidRequest);
  }
  const decodedMaxFeePerGas = decoded.maxFeePerGas;
  const decodedMaxPriorityFeePerGas = decoded.maxPriorityFeePerGas;
  if (
    decoded.type !== 2 ||
    decoded.signature !== null ||
    decoded.chainId.toString() !== transaction.chainId ||
    decoded.nonce.toString() !== transaction.nonce ||
    decoded.to !== transaction.to ||
    decoded.value.toString() !== transaction.value ||
    decoded.gasLimit.toString() !== transaction.gasLimit ||
    decoded.maxFeePerGas?.toString() !== transaction.maxFeePerGas ||
    decoded.maxPriorityFeePerGas?.toString() !==
      transaction.maxPriorityFeePerGas ||
    decoded.data !== "0x" ||
    decoded.accessList === null ||
    decoded.accessList.length !== 0 ||
    decodedUnsignedSerialized !== transaction.unsignedSerialized
  ) {
    fail(NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidRequest);
  }
  if (
    decoded.nonce > Number.MAX_SAFE_INTEGER ||
    decoded.gasLimit === 0n ||
    decoded.gasLimit > MAX_GAS_LIMIT ||
    decodedMaxFeePerGas === null ||
    decodedMaxPriorityFeePerGas === null ||
    decodedMaxPriorityFeePerGas > decodedMaxFeePerGas ||
    decodedMaxFeePerGas > MAX_FEE_PER_GAS
  ) {
    fail(NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidRequest);
  }
  let hasFeeEdit = false;
  let hasAdditionalFee = false;
  try {
    hasFeeEdit =
      root.reviewEvidence !== null &&
      typeof root.reviewEvidence === "object" &&
      !Array.isArray(root.reviewEvidence) &&
      Object.hasOwn(root.reviewEvidence, "feeEdit");
    hasAdditionalFee =
      root.reviewEvidence !== null &&
      typeof root.reviewEvidence === "object" &&
      !Array.isArray(root.reviewEvidence) &&
      Object.hasOwn(root.reviewEvidence, "additionalFee");
  } catch {
    fail(NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidRequest);
  }
  const reviewEvidence = exactRecord(
    root.reviewEvidence,
    [
      "availableBalance",
      "simulation",
      "recipientCode",
      ...(hasAdditionalFee ? ["additionalFee"] : []),
      ...(hasFeeEdit ? ["feeEdit"] : []),
    ],
    NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidRequest,
  );
  const reviewSimulation = exactRecord(
    reviewEvidence.simulation,
    ["blockNumber", "gasUsed", "succeeded"],
    NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidRequest,
  );
  if (
    !canonicalDecimalText(
      reviewEvidence.availableBalance,
      MAX_UINT256_DECIMAL_DIGITS,
    ) ||
    !canonicalDecimalText(
      reviewSimulation.blockNumber,
      MAX_BLOCK_DECIMAL_DIGITS,
    ) ||
    !canonicalDecimalText(reviewSimulation.gasUsed, MAX_GAS_DECIMAL_DIGITS) ||
    reviewSimulation.succeeded !== true ||
    (reviewEvidence.recipientCode !== "no-code" &&
      reviewEvidence.recipientCode !== "contract" &&
      reviewEvidence.recipientCode !== "eip-7702-delegation")
  ) {
    fail(NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidRequest);
  }
  const availableBalance = BigInt(reviewEvidence.availableBalance as string);
  const simulationBlockNumber = BigInt(reviewSimulation.blockNumber as string);
  const simulationGasUsed = BigInt(reviewSimulation.gasUsed as string);
  const additionalFeeRecord = hasAdditionalFee
    ? exactRecord(
        reviewEvidence.additionalFee,
        [
          "kind",
          "l1Fee",
          "oracle",
          "unsignedTransaction",
          ...(hasOperatorFee(reviewEvidence.additionalFee)
            ? ["operatorFee"]
            : []),
        ],
        NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidRequest,
      )
    : undefined;
  if (
    usesOpStackFees(chainId) !== !!additionalFeeRecord ||
    (additionalFeeRecord &&
      (additionalFeeRecord.kind !== "op-stack-l1-fee" ||
        !canonicalDecimalText(
          additionalFeeRecord.l1Fee,
          MAX_UINT256_DECIMAL_DIGITS,
        ) ||
        (hasOperatorFee(additionalFeeRecord) &&
          !canonicalDecimalText(
            additionalFeeRecord.operatorFee,
            MAX_UINT256_DECIMAL_DIGITS,
          )) ||
        additionalFeeRecord.oracle !== OP_STACK_GAS_PRICE_ORACLE ||
        additionalFeeRecord.unsignedTransaction !==
          transaction.unsignedSerialized))
  ) {
    fail(NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidRequest);
  }
  const additionalL1Fee = additionalFeeRecord
    ? BigInt(additionalFeeRecord.l1Fee as string)
    : 0n;
  const operatorFee = hasOperatorFee(additionalFeeRecord)
    ? BigInt(additionalFeeRecord!.operatorFee as string)
    : undefined;
  const maximumCost =
    decoded.value +
    decoded.gasLimit * decodedMaxFeePerGas! +
    additionalL1Fee +
    (operatorFee ?? 0n);
  if (
    availableBalance > MAX_UINT256 ||
    maximumCost > MAX_UINT256 ||
    availableBalance < maximumCost ||
    simulationBlockNumber > MAX_UINT64 ||
    simulationGasUsed === 0n ||
    simulationGasUsed > decoded.gasLimit
  ) {
    fail(NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidRequest);
  }
  const feeEdit = hasFeeEdit
    ? canonicalFeeEdit(reviewEvidence.feeEdit, {
        chainId,
        signerId: account.id,
        signerAddress: account.address,
        configFingerprint: root.configFingerprint as string,
        nonce: BigInt(decoded.nonce),
        to: recipientAddress,
        value: decoded.value,
        gasLimit: decoded.gasLimit,
        maxFeePerGas: decodedMaxFeePerGas!,
        maxPriorityFeePerGas: decodedMaxPriorityFeePerGas!,
        unsignedSerialized: transaction.unsignedSerialized as string,
      })
    : undefined;
  return freezeDeep({
    kind: "nativeTransfer" as const,
    phase: "native-transfer-signing-request" as const,
    confirmable: false as const,
    operationId: root.operationId as `txop:${string}`,
    signer: {
      id: account.id,
      type: account.type,
      address: account.address,
      vaultId: account.vaultId,
      derivationPath: account.derivationPath,
    },
    chain: {
      id: chainId,
      name: chain.name as string,
      testnet: chain.testnet as boolean,
      ...(typeof chain.signingProfileHash === "string"
        ? { signingProfileHash: chain.signingProfileHash }
        : {}),
      currency: {
        symbol: currency.symbol as string,
        decimals: currency.decimals as number,
      },
    },
    recipient: canonicalContact
      ? { address: recipientAddress, contact: canonicalContact }
      : { address: recipientAddress },
    transaction: {
      type: "eip1559" as const,
      chainId: decoded.chainId.toString(),
      nonce: decoded.nonce.toString(),
      to: recipientAddress,
      value: decoded.value.toString(),
      gasLimit: decoded.gasLimit.toString(),
      maxFeePerGas: decoded.maxFeePerGas!.toString(),
      maxPriorityFeePerGas: decoded.maxPriorityFeePerGas!.toString(),
      data: "0x" as const,
      accessList: [] as const,
      unsignedSerialized: transaction.unsignedSerialized as string,
    },
    reviewEvidence: {
      availableBalance: availableBalance.toString(),
      simulation: {
        blockNumber: simulationBlockNumber.toString(),
        gasUsed: simulationGasUsed.toString(),
        succeeded: true as const,
      },
      recipientCode: reviewEvidence.recipientCode as
        "no-code" | "contract" | "eip-7702-delegation",
      ...(additionalFeeRecord
        ? {
            additionalFee: {
              kind: "op-stack-l1-fee" as const,
              ...encodeOpStackFeeAmounts(
                { l1Fee: additionalL1Fee, operatorFee },
                (value) => value.toString(),
              ),
              oracle: OP_STACK_GAS_PRICE_ORACLE,
              unsignedTransaction:
                transaction.unsignedSerialized as `0x02${string}`,
            },
          }
        : {}),
      ...(feeEdit ? { feeEdit } : {}),
    },
    preflightFingerprint: root.preflightFingerprint as string,
    configFingerprint: root.configFingerprint as string,
    evidenceExpiresAtMs: root.evidenceExpiresAtMs as number,
    createdAtMs: root.createdAtMs as number,
  });
}

/**
 * Verify a native terminal result against reviewed bytes. A signed result is
 * still evidence only and must pass a future broadcast-authority boundary.
 */
export function verifyNativeTransferSigningResult(
  request: NativeTransferSigningRequest,
  candidate: unknown,
): NativeTransferSigningAuthorization {
  const outcome = ownDataValue(
    candidate,
    "outcome",
    NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidResultShape,
  );
  const discriminant = exactRecord(
    candidate,
    outcome === "signed"
      ? ["outcome", "identity", "rawTransaction"]
      : ["outcome", "identity"],
    NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidResultShape,
  );
  if (
    discriminant.outcome !== outcome ||
    (discriminant.outcome !== "signed" &&
      discriminant.outcome !== "rejected" &&
      discriminant.outcome !== "expired" &&
      discriminant.outcome !== "interrupted")
  ) {
    fail(NATIVE_TRANSFER_EXECUTION_VALIDATION.InvalidResultShape);
  }
  const validatedRequest = canonicalRequest(request);
  if (discriminant.identity !== validatedRequest.operationId) {
    fail(NATIVE_TRANSFER_EXECUTION_VALIDATION.IdentityMismatch);
  }
  if (discriminant.outcome !== "signed") {
    return freezeDeep({
      outcome: discriminant.outcome,
      identity: validatedRequest.operationId,
    });
  }
  if (Date.now() >= validatedRequest.evidenceExpiresAtMs) {
    fail(NATIVE_TRANSFER_EXECUTION_VALIDATION.RequestExpired);
  }

  const raw = discriminant.rawTransaction;
  if (
    typeof raw !== "string" ||
    raw.length > 2 + MAX_RAW_TRANSACTION_BYTES * 2 ||
    !RAW_TYPE_2_TRANSACTION.test(raw)
  ) {
    fail(NATIVE_TRANSFER_EXECUTION_VALIDATION.RawTransactionInvalid);
  }

  let transaction: Transaction;
  try {
    transaction = Transaction.from(raw);
  } catch {
    fail(NATIVE_TRANSFER_EXECUTION_VALIDATION.RawTransactionInvalid);
  }
  const transactionSignature = transaction.signature;
  if (transaction.type !== 2 || transactionSignature === null) {
    fail(NATIVE_TRANSFER_EXECUTION_VALIDATION.RawTransactionInvalid);
  }
  const r = BigInt(transactionSignature.r);
  const s = BigInt(transactionSignature._s);
  if (r === 0n || s === 0n || s > SECP256K1_HALF_ORDER) {
    fail(NATIVE_TRANSFER_EXECUTION_VALIDATION.SignatureInvalid);
  }
  let canonicalSerialized: string;
  try {
    canonicalSerialized = transaction.serialized;
  } catch {
    fail(NATIVE_TRANSFER_EXECUTION_VALIDATION.RawTransactionInvalid);
  }
  if (canonicalSerialized !== raw) {
    fail(NATIVE_TRANSFER_EXECUTION_VALIDATION.RawTransactionInvalid);
  }

  const expected = validatedRequest.transaction;
  if (
    transaction.chainId.toString() !== expected.chainId ||
    transaction.nonce.toString() !== expected.nonce ||
    transaction.to !== expected.to ||
    transaction.value.toString() !== expected.value ||
    transaction.gasLimit.toString() !== expected.gasLimit ||
    transaction.maxFeePerGas?.toString() !== expected.maxFeePerGas ||
    transaction.maxPriorityFeePerGas?.toString() !==
      expected.maxPriorityFeePerGas ||
    transaction.data !== "0x" ||
    transaction.accessList === null ||
    transaction.accessList.length !== 0 ||
    transaction.unsignedSerialized !== expected.unsignedSerialized
  ) {
    fail(NATIVE_TRANSFER_EXECUTION_VALIDATION.TransactionMismatch);
  }
  let recoveredFrom: string | null;
  let transactionHash: string | null;
  try {
    recoveredFrom = transaction.from;
    transactionHash = transaction.hash;
  } catch {
    fail(NATIVE_TRANSFER_EXECUTION_VALIDATION.SignatureInvalid);
  }
  if (recoveredFrom !== validatedRequest.signer.address) {
    fail(NATIVE_TRANSFER_EXECUTION_VALIDATION.SignerMismatch);
  }

  const localHash = keccak256(raw);
  if (!transactionHash || transactionHash !== localHash) {
    fail(NATIVE_TRANSFER_EXECUTION_VALIDATION.RawTransactionInvalid);
  }
  return freezeDeep({
    outcome: "signed" as const,
    phase: "signed-transaction-evidence" as const,
    broadcastable: false as const,
    operationId: validatedRequest.operationId,
    identity: validatedRequest.operationId,
    rawTransaction: raw,
    transactionHash: localHash,
    preflightFingerprint: validatedRequest.preflightFingerprint,
    evidenceExpiresAtMs: validatedRequest.evidenceExpiresAtMs,
  });
}
