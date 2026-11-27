import {
  matchesImportedSigningChain,
  matchesSigningFeeModel,
  signingPriorityFeeFloor,
  signingChainKeys,
  usesOpStackFees,
} from "./chainSigningProfiles";
import { getAddress, keccak256, toUtf8Bytes, Transaction } from "ethers";

import { createSecretAccount, type SecretAccount } from "./account";
import { canonicalizeEip155ChainId, type Eip155ChainId } from "./chain";
import { createContact, type ContactId } from "./contact";
import {
  revalidateEip1559FeeEditPreparation,
  type Eip1559FeeEditPreparation,
} from "./eip1559FeeEdit";
import {
  encodeOpStackFeeAmounts,
  hasOperatorFee,
  operatorFeeFingerprint,
  opStackFeeTotal,
  OP_STACK_GAS_PRICE_ORACLE,
  type OpStackL1FeeEvidence,
} from "./opStackFee";

const MAX_UINT256 = (1n << 256n) - 1n;
const MAX_UINT64 = (1n << 64n) - 1n;
const MAX_DATE_MILLISECONDS = 8_640_000_000_000_000;
const MAX_EXPIRY_MS = 60_000;
const MAX_GAS_LIMIT = 12_500_000n;
const MAX_FEE_PER_GAS = 9_999_000_000_000n;
const MAX_CODE_BYTES = 24_576;
const QUANTITY = /^0x(?:0|[1-9a-f][0-9a-f]*)$/;
const HASH = /^0x[0-9a-f]{64}$/;
const CODE = /^0x(?:[0-9a-f]{2})*$/;
const EIP_7702_DELEGATION = /^0xef0100[0-9a-f]{40}$/;
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

export const NATIVE_TRANSFER_PREFLIGHT_VALIDATION = Object.freeze({
  InvalidShape: "invalid-shape",
  DraftInvalid: "draft-invalid",
  ChainMismatch: "chain-mismatch",
  ConfigFingerprintInvalid: "config-fingerprint-invalid",
  AdditionalFeeUnsupported: "additional-fee-unsupported",
  BlockInvalid: "block-invalid",
  BalanceInvalid: "balance-invalid",
  NonceInvalid: "nonce-invalid",
  PendingNonceMismatch: "pending-nonce-mismatch",
  CodeInvalid: "code-invalid",
  SenderCodePresent: "sender-code-present",
  GasInvalid: "gas-invalid",
  FeeInvalid: "fee-invalid",
  InsufficientBalance: "insufficient-balance",
  ExpiryInvalid: "expiry-invalid",
  PreparedInvalid: "prepared-invalid",
  SimulationInvalid: "simulation-invalid",
  SerializationInvalid: "serialization-invalid",
} as const);

export type NativeTransferPreflightErrorCode =
  (typeof NATIVE_TRANSFER_PREFLIGHT_VALIDATION)[keyof typeof NATIVE_TRANSFER_PREFLIGHT_VALIDATION];

export class NativeTransferPreflightError extends Error {
  constructor(readonly code: NativeTransferPreflightErrorCode) {
    super(code);
    this.name = "NativeTransferPreflightError";
  }
}

/** The fee reserve was valid, but the exact transfer would exceed the balance. */
export class NativeTransferFundingError extends NativeTransferPreflightError {
  constructor(readonly affordableAmount: bigint) {
    super(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.InsufficientBalance);
    this.name = "NativeTransferFundingError";
  }
}

export type EvmCodeClassification =
  "no-code" | "contract" | "eip-7702-delegation";

export interface NativeTransferPreflightInput {
  readonly signer: Readonly<{
    id: string;
    type: "seed" | "private-key";
    address: string;
    vaultId: string;
    derivationPath: string | null;
  }>;
  readonly chain: Readonly<{
    id: string;
    name: string;
    testnet: boolean;
    signingProfileHash?: string;
    currency: Readonly<{ symbol: string; decimals: number }>;
  }>;
  readonly recipient: Readonly<{
    address: string;
    contact?: Readonly<{
      kind: "contact";
      contactId: string;
      label: string;
      address: string;
      contactUpdatedAt: number;
      trust: "local-unverified";
    }>;
  }>;
  readonly amount: Readonly<{ decimal: string; baseUnits: bigint }>;
  /** SHA-256/keccak-like 32-byte fingerprint of the selected RPC configuration. */
  readonly configFingerprint: string;
  readonly additionalFeeSemantics: "none" | "op-stack-l1-fee";
  readonly additionalFee?: Readonly<{
    kind: "op-stack-l1-fee";
    l1Fee: unknown;
    operatorFee?: unknown;
    oracle: unknown;
    unsignedTransaction: unknown;
  }>;
  readonly feePolicy?: "user-override";
  readonly feeEdit?: Eip1559FeeEditPreparation;
  readonly anchoredBlock: Readonly<{
    number: unknown;
    hash: unknown;
    gasLimit: unknown;
  }>;
  readonly balances: Readonly<{ anchored: unknown; pending: unknown }>;
  readonly nonces: Readonly<{ anchored: unknown; pending: unknown }>;
  readonly code: Readonly<{ sender: unknown; recipient: unknown }>;
  readonly gasEstimate: unknown;
  readonly fee:
    | Readonly<{
        kind: "eip1559";
        /** `baseFeePerGas[1]` from a one-block `eth_feeHistory` response. */
        nextBaseFeePerGas: unknown;
        maxPriorityFeePerGas: unknown;
        /** Derived by `deriveEip1559FeeInput`; rechecked before use. */
        maxFeePerGas: unknown;
      }>
    | Readonly<{ kind: "legacy"; gasPrice: unknown }>;
  readonly observedAtMs: number;
  readonly expiresAtMs: number;
}

export interface NativeTransferSimulationProof {
  readonly blockNumber: unknown;
  readonly blockHash: unknown;
  readonly parentHash: unknown;
  readonly gasUsed: unknown;
  readonly callCount: unknown;
  readonly succeeded: unknown;
}

export interface Eip1559FeeHistory {
  readonly oldestBlock: unknown;
  readonly baseFeePerGas: unknown;
  readonly gasUsedRatio: unknown;
  readonly reward: unknown;
}

export interface NativeTransferPreflightPreparation {
  readonly phase: "simulation-request-prepared";
  /** Canonical source is retained solely so the final constructor can revalidate it. */
  readonly source: NativeTransferPreflightInput;
  readonly simulationCall:
    | Readonly<{
        type: "0x2";
        nonce: string;
        from: string;
        to: string;
        gas: string;
        value: string;
        input: "0x";
        maxFeePerGas: string;
        maxPriorityFeePerGas: string;
        accessList: readonly [];
      }>
    | Readonly<{
        type: "0x0";
        nonce: string;
        from: string;
        to: string;
        gas: string;
        value: string;
        input: "0x";
        gasPrice: string;
      }>;
  readonly unsignedTransaction: NativeUnsignedTransaction;
  readonly fingerprint: string;
}

export type NativeUnsignedTransaction =
  | Readonly<{
      type: "eip1559";
      chainId: bigint;
      nonce: bigint;
      to: string;
      value: bigint;
      gasLimit: bigint;
      maxFeePerGas: bigint;
      maxPriorityFeePerGas: bigint;
      data: "0x";
      serialized: string;
    }>
  | Readonly<{
      type: "legacy";
      chainId: bigint;
      nonce: bigint;
      to: string;
      value: bigint;
      gasLimit: bigint;
      gasPrice: bigint;
      data: "0x";
      serialized: string;
    }>;

export interface NativeTransferPreflight {
  readonly phase: "priced-preflight-evidence";
  /** Evidence is intentionally not an authorization or broadcast capability. */
  readonly confirmable: false;
  readonly signer: Readonly<{
    id: string;
    type: "seed" | "private-key";
    address: string;
    vaultId: string;
    derivationPath: string | null;
  }>;
  readonly chain: Readonly<{
    id: Eip155ChainId;
    name: string;
    testnet: boolean;
    signingProfileHash?: string;
    currency: Readonly<{ symbol: string; decimals: number }>;
  }>;
  readonly recipient: Readonly<{
    address: string;
    contact?: Readonly<{
      kind: "contact";
      contactId: ContactId;
      label: string;
      address: string;
      contactUpdatedAt: number;
      trust: "local-unverified";
    }>;
  }>;
  readonly amount: Readonly<{ baseUnits: bigint }>;
  readonly evidence: Readonly<{
    configFingerprint: string;
    additionalFeeSemantics: "none" | "op-stack-l1-fee";
    additionalFee?: OpStackL1FeeEvidence;
    feeEdit?: Eip1559FeeEditPreparation;
    block: Readonly<{ number: bigint; hash: string; gasLimit: bigint }>;
    balances: Readonly<{ anchored: bigint; pending: bigint }>;
    nonces: Readonly<{ anchored: bigint; pending: bigint }>;
    code: Readonly<{
      sender: Readonly<{ hash: string; classification: EvmCodeClassification }>;
      recipient: Readonly<{
        hash: string;
        classification: EvmCodeClassification;
      }>;
    }>;
    simulation: Readonly<{
      blockNumber: bigint;
      blockHash: string;
      parentHash: string;
      gasUsed: bigint;
      callCount: 1;
      succeeded: true;
    }>;
    observedAtMs: number;
    evaluatedAtMs: number;
    expiresAtMs: number;
  }>;
  readonly gas: Readonly<{ estimated: bigint; limit: bigint }>;
  readonly fee:
    | Readonly<{
        kind: "eip1559";
        nextBaseFeePerGas: bigint;
        maxBaseFeePerGas: bigint;
        maxPriorityFeePerGas: bigint;
        maxFeePerGas: bigint;
      }>
    | Readonly<{ kind: "legacy"; gasPrice: bigint }>;
  readonly maximumFee: bigint;
  readonly maximumCost: bigint;
  readonly remainingBalance: bigint;
  readonly unsignedTransaction: NativeUnsignedTransaction;
  readonly risks: readonly NativeTransferPreflightRisk[];
  readonly fingerprint: string;
}

export type NativeTransferPreflightRisk =
  | "zero-value"
  | "self-transfer"
  | "local-contact-unverified"
  | "testnet"
  | "recipient-contract"
  | "recipient-eip-7702-delegation";

type CanonicalDraft = Pick<
  NativeTransferPreflight,
  "signer" | "chain" | "recipient" | "amount"
>;

type CanonicalPreparation = {
  readonly source: NativeTransferPreflightInput;
  readonly additionalFee: OpStackL1FeeEvidence | null;
  readonly feeEdit: Eip1559FeeEditPreparation | null;
  readonly draft: CanonicalDraft;
  readonly block: {
    readonly number: bigint;
    readonly hash: string;
    readonly gasLimit: bigint;
  };
  readonly balances: { readonly anchored: bigint; readonly pending: bigint };
  readonly nonces: { readonly anchored: bigint; readonly pending: bigint };
  readonly code: {
    readonly sender: {
      readonly raw: string;
      readonly hash: string;
      readonly classification: EvmCodeClassification;
    };
    readonly recipient: {
      readonly raw: string;
      readonly hash: string;
      readonly classification: EvmCodeClassification;
    };
  };
  readonly gas: { readonly estimated: bigint; readonly limit: bigint };
  readonly fee: NativeTransferPreflight["fee"];
  readonly maximumFee: bigint;
  readonly maximumCost: bigint;
  readonly unsignedTransaction: NativeUnsignedTransaction;
};

function fail(code: NativeTransferPreflightErrorCode): never {
  throw new NativeTransferPreflightError(code);
}

function exactRecord(
  input: unknown,
  expected: readonly string[],
  code: NativeTransferPreflightErrorCode,
): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input)) fail(code);
  try {
    const prototype = Object.getPrototypeOf(input);
    const keys = Reflect.ownKeys(input);
    if (
      (prototype !== Object.prototype && prototype !== null) ||
      keys.length !== expected.length ||
      keys.some((key) => typeof key !== "string" || !expected.includes(key))
    ) {
      fail(code);
    }
    const output = Object.create(null) as Record<string, unknown>;
    for (const key of expected) {
      const descriptor = Object.getOwnPropertyDescriptor(input, key);
      if (!descriptor?.enumerable || !("value" in descriptor)) fail(code);
      output[key] = descriptor.value;
    }
    return output;
  } catch (error) {
    if (error instanceof NativeTransferPreflightError) throw error;
    fail(code);
  }
}

function canonicalAddress(
  value: unknown,
  code: NativeTransferPreflightErrorCode,
): string {
  if (typeof value !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(value))
    fail(code);
  try {
    const address = getAddress(value);
    if (address !== value || address === ZERO_ADDRESS) fail(code);
    return address;
  } catch (error) {
    if (error instanceof NativeTransferPreflightError) throw error;
    fail(code);
  }
}

/** Parse only canonical lowercase JSON-RPC quantities bounded to uint256. */
export function parseCanonicalEthereumQuantity(value: unknown): bigint {
  if (typeof value !== "string" || value.length > 66 || !QUANTITY.test(value)) {
    throw new NativeTransferPreflightError(
      NATIVE_TRANSFER_PREFLIGHT_VALIDATION.InvalidShape,
    );
  }
  const parsed = BigInt(value);
  if (parsed > MAX_UINT256) {
    throw new NativeTransferPreflightError(
      NATIVE_TRANSFER_PREFLIGHT_VALIDATION.InvalidShape,
    );
  }
  return parsed;
}

/** Parse a canonical Ethereum quantity only when it fits nonce/block/gas uint64. */
export function parseCanonicalUint64Quantity(value: unknown): bigint {
  const parsed = parseCanonicalEthereumQuantity(value);
  if (parsed > MAX_UINT64) {
    throw new NativeTransferPreflightError(
      NATIVE_TRANSFER_PREFLIGHT_VALIDATION.InvalidShape,
    );
  }
  return parsed;
}

function quantity(
  value: unknown,
  code: NativeTransferPreflightErrorCode,
): bigint {
  try {
    return parseCanonicalEthereumQuantity(value);
  } catch {
    fail(code);
  }
}

function uint64(
  value: unknown,
  code: NativeTransferPreflightErrorCode,
): bigint {
  try {
    return parseCanonicalUint64Quantity(value);
  } catch {
    fail(code);
  }
}

function canonicalHash(
  value: unknown,
  code: NativeTransferPreflightErrorCode,
): string {
  if (typeof value !== "string" || !HASH.test(value)) fail(code);
  return value;
}

/** Distinguish empty accounts, regular contracts, and exact EIP-7702 designators. */
export function classifyEvmCode(value: unknown): EvmCodeClassification {
  if (
    typeof value !== "string" ||
    value.length > 2 + MAX_CODE_BYTES * 2 ||
    !CODE.test(value)
  ) {
    throw new NativeTransferPreflightError(
      NATIVE_TRANSFER_PREFLIGHT_VALIDATION.CodeInvalid,
    );
  }
  if (value === "0x") return "no-code";
  return EIP_7702_DELEGATION.test(value) ? "eip-7702-delegation" : "contract";
}

function freezeDeep<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>))
      freezeDeep(child);
  }
  return value;
}

function add(
  left: bigint,
  right: bigint,
  code: NativeTransferPreflightErrorCode,
): bigint {
  const result = left + right;
  if (result > MAX_UINT256) fail(code);
  return result;
}

function multiply(
  left: bigint,
  right: bigint,
  code: NativeTransferPreflightErrorCode,
): bigint {
  const result = left * right;
  if (result > MAX_UINT256) fail(code);
  return result;
}

function formatBaseUnits(value: bigint, decimals: number): string {
  if (decimals === 0) return value.toString();
  const padded = value.toString().padStart(decimals + 1, "0");
  const fraction = padded.slice(-decimals).replace(/0+$/, "");
  return fraction
    ? `${padded.slice(0, -decimals)}.${fraction}`
    : padded.slice(0, -decimals);
}

function canonicalAuthority(input: Record<string, unknown>): CanonicalDraft {
  const signerRecord = exactRecord(
    input.signer,
    ["id", "type", "address", "vaultId", "derivationPath"],
    NATIVE_TRANSFER_PREFLIGHT_VALIDATION.DraftInvalid,
  );
  if (signerRecord.type !== "seed" && signerRecord.type !== "private-key")
    fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.DraftInvalid);
  let signer: SecretAccount;
  try {
    signer = createSecretAccount({
      type: signerRecord.type,
      address: signerRecord.address as string,
      vaultId: signerRecord.vaultId as string,
      derivationPath: signerRecord.derivationPath as string | null,
    });
  } catch {
    fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.DraftInvalid);
  }
  if (signer.id !== signerRecord.id || signer.address !== signerRecord.address)
    fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.DraftInvalid);

  const chainRecord = exactRecord(
    input.chain,
    signingChainKeys(input.chain),
    NATIVE_TRANSFER_PREFLIGHT_VALIDATION.DraftInvalid,
  );
  const currencyRecord = exactRecord(
    chainRecord.currency,
    ["symbol", "decimals"],
    NATIVE_TRANSFER_PREFLIGHT_VALIDATION.DraftInvalid,
  );
  let id: Eip155ChainId;
  try {
    id = canonicalizeEip155ChainId(chainRecord.id);
  } catch {
    fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.DraftInvalid);
  }
  if (
    !matchesImportedSigningChain(
      chainRecord,
      currencyRecord,
      "native-transfer",
    ) ||
    typeof chainRecord.name !== "string" ||
    chainRecord.name.length === 0 ||
    chainRecord.name !== chainRecord.name.trim() ||
    typeof chainRecord.testnet !== "boolean" ||
    typeof currencyRecord.symbol !== "string" ||
    currencyRecord.symbol.length === 0 ||
    currencyRecord.symbol !== currencyRecord.symbol.trim() ||
    !Number.isInteger(currencyRecord.decimals) ||
    (currencyRecord.decimals as number) < 0 ||
    (currencyRecord.decimals as number) > 255
  )
    fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.DraftInvalid);

  const recipientRecord = exactRecord(
    input.recipient,
    input.recipient &&
      typeof input.recipient === "object" &&
      Object.hasOwn(input.recipient, "contact")
      ? ["address", "contact"]
      : ["address"],
    NATIVE_TRANSFER_PREFLIGHT_VALIDATION.DraftInvalid,
  );
  const recipientAddress = canonicalAddress(
    recipientRecord.address,
    NATIVE_TRANSFER_PREFLIGHT_VALIDATION.DraftInvalid,
  );
  let contact: CanonicalDraft["recipient"]["contact"];
  if (Object.hasOwn(recipientRecord, "contact")) {
    const contactRecord = exactRecord(
      recipientRecord.contact,
      ["kind", "contactId", "label", "address", "contactUpdatedAt", "trust"],
      NATIVE_TRANSFER_PREFLIGHT_VALIDATION.DraftInvalid,
    );
    if (
      contactRecord.kind !== "contact" ||
      contactRecord.trust !== "local-unverified" ||
      !Number.isSafeInteger(contactRecord.contactUpdatedAt) ||
      (contactRecord.contactUpdatedAt as number) <= 0
    )
      fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.DraftInvalid);
    try {
      const parsed = createContact({
        id: contactRecord.contactId as string,
        label: contactRecord.label as string,
        address: contactRecord.address as string,
        createdAt: 1,
        updatedAt: contactRecord.contactUpdatedAt as number,
      });
      if (
        parsed.address !== recipientAddress ||
        parsed.label !== contactRecord.label ||
        parsed.address !== contactRecord.address
      )
        fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.DraftInvalid);
      contact = Object.freeze({
        kind: "contact",
        contactId: parsed.id,
        label: parsed.label,
        address: parsed.address,
        contactUpdatedAt: parsed.updatedAt,
        trust: "local-unverified",
      });
    } catch (error) {
      if (error instanceof NativeTransferPreflightError) throw error;
      fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.DraftInvalid);
    }
  }

  const amountRecord = exactRecord(
    input.amount,
    ["decimal", "baseUnits"],
    NATIVE_TRANSFER_PREFLIGHT_VALIDATION.DraftInvalid,
  );
  const valueBaseUnits = bigintUint256(
    amountRecord.baseUnits,
    NATIVE_TRANSFER_PREFLIGHT_VALIDATION.DraftInvalid,
  );
  if (
    typeof amountRecord.decimal !== "string" ||
    amountRecord.decimal !==
      formatBaseUnits(valueBaseUnits, currencyRecord.decimals as number)
  )
    fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.DraftInvalid);

  return freezeDeep({
    signer: {
      id: signer.id,
      type: signer.type,
      address: signer.address,
      vaultId: signer.vaultId,
      derivationPath: signer.derivationPath,
    },
    chain: {
      id,
      name: chainRecord.name,
      testnet: chainRecord.testnet,
      ...(typeof chainRecord.signingProfileHash === "string"
        ? { signingProfileHash: chainRecord.signingProfileHash }
        : {}),
      currency: {
        symbol: currencyRecord.symbol,
        decimals: currencyRecord.decimals as number,
      },
    },
    recipient: contact
      ? { address: recipientAddress, contact }
      : { address: recipientAddress },
    amount: { baseUnits: valueBaseUnits },
  });
}

function bigintUint256(
  value: unknown,
  code: NativeTransferPreflightErrorCode,
): bigint {
  if (typeof value !== "bigint" || value < 0n || value > MAX_UINT256)
    fail(code);
  return value;
}

function canonicalFee(
  value: unknown,
  feeEdit: Eip1559FeeEditPreparation | null,
  chainId: Eip155ChainId,
): NativeTransferPreflight["fee"] {
  const record = exactRecord(
    value,
    value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      (value as { kind?: unknown }).kind === "eip1559"
      ? ["kind", "nextBaseFeePerGas", "maxPriorityFeePerGas", "maxFeePerGas"]
      : ["kind", "gasPrice"],
    NATIVE_TRANSFER_PREFLIGHT_VALIDATION.FeeInvalid,
  );
  if (record.kind === "eip1559") {
    const nextBaseFeePerGas = quantity(
      record.nextBaseFeePerGas,
      NATIVE_TRANSFER_PREFLIGHT_VALIDATION.FeeInvalid,
    );
    const maxPriorityFeePerGas = quantity(
      record.maxPriorityFeePerGas,
      NATIVE_TRANSFER_PREFLIGHT_VALIDATION.FeeInvalid,
    );
    if (
      !matchesSigningFeeModel(
        chainId,
        maxPriorityFeePerGas,
        nextBaseFeePerGas,
      ) ||
      nextBaseFeePerGas > MAX_FEE_PER_GAS ||
      maxPriorityFeePerGas > MAX_FEE_PER_GAS
    )
      fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.FeeInvalid);
    const automaticMaxBaseFeePerGas =
      (multiply(
        nextBaseFeePerGas,
        81n,
        NATIVE_TRANSFER_PREFLIGHT_VALIDATION.FeeInvalid,
      ) +
        63n) /
      64n;
    const receivedMaxFeePerGas = quantity(
      record.maxFeePerGas,
      NATIVE_TRANSFER_PREFLIGHT_VALIDATION.FeeInvalid,
    );
    if (receivedMaxFeePerGas < maxPriorityFeePerGas)
      fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.FeeInvalid);
    const maxBaseFeePerGas = feeEdit
      ? receivedMaxFeePerGas - maxPriorityFeePerGas
      : automaticMaxBaseFeePerGas;
    const maxFeePerGas = feeEdit
      ? receivedMaxFeePerGas
      : add(
          automaticMaxBaseFeePerGas,
          maxPriorityFeePerGas,
          NATIVE_TRANSFER_PREFLIGHT_VALIDATION.FeeInvalid,
        );
    if (maxFeePerGas > MAX_FEE_PER_GAS)
      fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.FeeInvalid);
    if (
      (!feeEdit && receivedMaxFeePerGas !== maxFeePerGas) ||
      (feeEdit &&
        (feeEdit.fees.maxFeePerGas !== receivedMaxFeePerGas ||
          feeEdit.fees.maxPriorityFeePerGas !== maxPriorityFeePerGas))
    )
      fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.FeeInvalid);
    return Object.freeze({
      kind: "eip1559",
      nextBaseFeePerGas,
      maxBaseFeePerGas,
      maxPriorityFeePerGas,
      maxFeePerGas,
    });
  }
  if (record.kind !== "legacy")
    fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.FeeInvalid);
  const gasPrice = quantity(
    record.gasPrice,
    NATIVE_TRANSFER_PREFLIGHT_VALIDATION.FeeInvalid,
  );
  if (gasPrice === 0n || gasPrice > MAX_FEE_PER_GAS)
    fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.FeeInvalid);
  return Object.freeze({ kind: "legacy", gasPrice });
}

function canonicalFeeEdit(
  policy: unknown,
  candidate: unknown,
  draft: CanonicalDraft,
  configFingerprint: string,
): Eip1559FeeEditPreparation | null {
  if (policy === undefined && candidate === undefined) return null;
  if (policy !== "user-override" || candidate === undefined) {
    fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.FeeInvalid);
  }
  let preparation: Eip1559FeeEditPreparation;
  try {
    preparation = revalidateEip1559FeeEditPreparation(candidate);
  } catch {
    fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.FeeInvalid);
  }
  if (
    preparation.source.profile !== "native-transfer-type2-v1" ||
    preparation.source.chainId !== draft.chain.id ||
    preparation.source.configFingerprint !== configFingerprint ||
    preparation.source.signerId !== draft.signer.id ||
    preparation.source.signerAddress !== draft.signer.address
  ) {
    fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.FeeInvalid);
  }
  return preparation;
}

function canonicalAdditionalFee(
  candidate: unknown,
  semantics: unknown,
  chainId: Eip155ChainId,
): OpStackL1FeeEvidence | null {
  if (candidate === undefined) {
    if (semantics !== "none" || usesOpStackFees(chainId)) {
      fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.AdditionalFeeUnsupported);
    }
    return null;
  }
  const record = exactRecord(
    candidate,
    [
      "kind",
      "l1Fee",
      "oracle",
      "unsignedTransaction",
      ...(hasOperatorFee(candidate) ? ["operatorFee"] : []),
    ],
    NATIVE_TRANSFER_PREFLIGHT_VALIDATION.AdditionalFeeUnsupported,
  );
  if (
    semantics !== "op-stack-l1-fee" ||
    !usesOpStackFees(chainId) ||
    record.kind !== "op-stack-l1-fee" ||
    record.oracle !== OP_STACK_GAS_PRICE_ORACLE ||
    typeof record.unsignedTransaction !== "string" ||
    record.unsignedTransaction.length > 2 + 1_024 * 2 ||
    !/^0x02[0-9a-f]+$/.test(record.unsignedTransaction)
  ) {
    fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.AdditionalFeeUnsupported);
  }
  const parseAmount = (value: unknown) =>
    typeof value === "bigint"
      ? bigintUint256(
          value,
          NATIVE_TRANSFER_PREFLIGHT_VALIDATION.AdditionalFeeUnsupported,
        )
      : quantity(
          value,
          NATIVE_TRANSFER_PREFLIGHT_VALIDATION.AdditionalFeeUnsupported,
        );
  return Object.freeze({
    kind: "op-stack-l1-fee" as const,
    l1Fee: parseAmount(record.l1Fee),
    ...(hasOperatorFee(record)
      ? { operatorFee: parseAmount(record.operatorFee) }
      : {}),
    oracle: OP_STACK_GAS_PRICE_ORACLE,
    unsignedTransaction: record.unsignedTransaction as `0x02${string}`,
  });
}

/**
 * Derive the deliberately conservative first-chain EIP-1559 policy from one
 * exact 20-block fee-history response. Reward percentile zero is used; the
 * upper median avoids letting a single low sample collapse the priority fee.
 */
export function deriveEip1559FeeInput(
  value: unknown,
  anchoredBlock: unknown,
  anchoredBaseFeePerGas: unknown,
  chainId?: Eip155ChainId,
): Readonly<{
  kind: "eip1559";
  nextBaseFeePerGas: string;
  maxPriorityFeePerGas: string;
  maxFeePerGas: string;
}> {
  const requiredKeys = [
    "oldestBlock",
    "baseFeePerGas",
    "gasUsedRatio",
    "reward",
  ] as const;
  // The execution API adds these optional EIP-4844 histories to the same
  // response. They do not price a type-2 transfer, but remain part of the
  // strict RPC boundary and must be canonical when a client returns them.
  const optionalKeys = ["baseFeePerBlobGas", "blobGasUsedRatio"] as const;
  let receivedKeys: readonly PropertyKey[];
  try {
    receivedKeys = Reflect.ownKeys(value as object);
  } catch {
    fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.FeeInvalid);
  }
  const allowedKeys: readonly string[] = [...requiredKeys, ...optionalKeys];
  if (
    requiredKeys.some((key) => !receivedKeys.includes(key)) ||
    receivedKeys.some(
      (key) => typeof key !== "string" || !allowedKeys.includes(key),
    )
  ) {
    fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.FeeInvalid);
  }
  const record = exactRecord(
    value,
    [
      ...requiredKeys,
      ...optionalKeys.filter((key) => receivedKeys.includes(key)),
    ],
    NATIVE_TRANSFER_PREFLIGHT_VALIDATION.FeeInvalid,
  );
  const oldestBlock = uint64(
    record.oldestBlock,
    NATIVE_TRANSFER_PREFLIGHT_VALIDATION.FeeInvalid,
  );
  const anchor = uint64(
    anchoredBlock,
    NATIVE_TRANSFER_PREFLIGHT_VALIDATION.FeeInvalid,
  );
  if (oldestBlock > MAX_UINT64 - 19n || oldestBlock + 19n !== anchor) {
    fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.FeeInvalid);
  }
  if (
    !Array.isArray(record.baseFeePerGas) ||
    record.baseFeePerGas.length !== 21 ||
    !Array.isArray(record.gasUsedRatio) ||
    record.gasUsedRatio.length !== 20 ||
    !Array.isArray(record.reward) ||
    record.reward.length !== 20
  )
    fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.FeeInvalid);
  const baseFees = record.baseFeePerGas.map((entry) =>
    quantity(entry, NATIVE_TRANSFER_PREFLIGHT_VALIDATION.FeeInvalid),
  );
  if (
    baseFees[19] !==
    quantity(
      anchoredBaseFeePerGas,
      NATIVE_TRANSFER_PREFLIGHT_VALIDATION.FeeInvalid,
    )
  ) {
    fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.FeeInvalid);
  }
  const ratios = record.gasUsedRatio.map((entry) => {
    if (
      typeof entry !== "number" ||
      !Number.isFinite(entry) ||
      entry < 0 ||
      entry > 1
    )
      fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.FeeInvalid);
    return entry;
  });
  if (record.baseFeePerBlobGas !== undefined) {
    if (
      !Array.isArray(record.baseFeePerBlobGas) ||
      record.baseFeePerBlobGas.length !== 21
    ) {
      fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.FeeInvalid);
    }
    record.baseFeePerBlobGas.forEach((entry) => {
      quantity(entry, NATIVE_TRANSFER_PREFLIGHT_VALIDATION.FeeInvalid);
    });
  }
  if (record.blobGasUsedRatio !== undefined) {
    if (
      !Array.isArray(record.blobGasUsedRatio) ||
      record.blobGasUsedRatio.length !== 20
    ) {
      fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.FeeInvalid);
    }
    record.blobGasUsedRatio.forEach((entry) => {
      if (
        typeof entry !== "number" ||
        !Number.isFinite(entry) ||
        entry < 0 ||
        entry > 1
      ) {
        fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.FeeInvalid);
      }
    });
  }
  const rewards = record.reward.map((row) => {
    if (!Array.isArray(row) || row.length !== 2)
      fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.FeeInvalid);
    quantity(row[1], NATIVE_TRANSFER_PREFLIGHT_VALIDATION.FeeInvalid);
    return quantity(row[0], NATIVE_TRANSFER_PREFLIGHT_VALIDATION.FeeInvalid);
  });
  const sample = (start: number, eligible: (ratio: number) => boolean) =>
    rewards.filter((_, index) => index >= start && eligible(ratios[index]!));
  const candidates = [
    sample(10, (ratio) => ratio > 0.1 && ratio <= 0.9),
    sample(10, (ratio) => ratio > 0.1 && ratio <= 1.05),
    sample(0, (ratio) => ratio > 0.1 && ratio <= 1.05),
    sample(10, (ratio) => ratio > 0),
    sample(0, (ratio) => ratio > 0),
  ];
  const usable = candidates.find((candidate) => candidate.length > 0) ?? [
    rewards[19]!,
  ];
  const sorted = [...usable].sort((left, right) =>
    left < right ? -1 : left > right ? 1 : 0,
  );
  const observedPriority = sorted[Math.floor(sorted.length / 2)]!;
  const minimumPriority = signingPriorityFeeFloor(chainId);
  const priority =
    observedPriority < minimumPriority ? minimumPriority : observedPriority;
  if (
    chainId !== undefined &&
    (!matchesSigningFeeModel(chainId, priority, baseFees[19]) ||
      !matchesSigningFeeModel(chainId, priority, baseFees[20]))
  )
    fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.FeeInvalid);
  if (baseFees[20]! > MAX_FEE_PER_GAS || priority > MAX_FEE_PER_GAS)
    fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.FeeInvalid);
  const maxBaseFeePerGas =
    (multiply(
      baseFees[20]!,
      81n,
      NATIVE_TRANSFER_PREFLIGHT_VALIDATION.FeeInvalid,
    ) +
      63n) /
    64n;
  const maxFeePerGas = add(
    maxBaseFeePerGas,
    priority,
    NATIVE_TRANSFER_PREFLIGHT_VALIDATION.FeeInvalid,
  );
  if (maxFeePerGas > MAX_FEE_PER_GAS)
    fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.FeeInvalid);
  return Object.freeze({
    kind: "eip1559",
    nextBaseFeePerGas: `0x${baseFees[20]!.toString(16)}`,
    maxPriorityFeePerGas: `0x${priority.toString(16)}`,
    maxFeePerGas: `0x${maxFeePerGas.toString(16)}`,
  });
}

type UnsignedTransactionBase =
  | Omit<Extract<NativeUnsignedTransaction, { type: "eip1559" }>, "serialized">
  | Omit<Extract<NativeUnsignedTransaction, { type: "legacy" }>, "serialized">;

function serializeUnsigned(transaction: UnsignedTransactionBase): string {
  try {
    if (transaction.nonce > BigInt(Number.MAX_SAFE_INTEGER)) {
      fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.SerializationInvalid);
    }
    const encoded =
      transaction.type === "eip1559"
        ? Transaction.from({
            type: 2,
            chainId: transaction.chainId,
            nonce: Number(transaction.nonce),
            to: transaction.to,
            value: transaction.value,
            gasLimit: transaction.gasLimit,
            maxFeePerGas: transaction.maxFeePerGas,
            maxPriorityFeePerGas: transaction.maxPriorityFeePerGas,
            data: "0x",
          }).unsignedSerialized
        : Transaction.from({
            type: 0,
            chainId: transaction.chainId,
            nonce: Number(transaction.nonce),
            to: transaction.to,
            value: transaction.value,
            gasLimit: transaction.gasLimit,
            gasPrice: transaction.gasPrice,
            data: "0x",
          }).unsignedSerialized;
    if (typeof encoded !== "string" || !/^0x[0-9a-f]+$/.test(encoded))
      fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.SerializationInvalid);
    return encoded;
  } catch (error) {
    if (error instanceof NativeTransferPreflightError) throw error;
    fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.SerializationInvalid);
  }
}

function canonicalPreparation(input: unknown): CanonicalPreparation {
  let hasFeePolicy = false;
  let hasFeeEdit = false;
  let hasAdditionalFee = false;
  try {
    hasFeePolicy =
      input !== null &&
      typeof input === "object" &&
      !Array.isArray(input) &&
      Object.hasOwn(input, "feePolicy");
    hasFeeEdit =
      input !== null &&
      typeof input === "object" &&
      !Array.isArray(input) &&
      Object.hasOwn(input, "feeEdit");
    hasAdditionalFee =
      input !== null &&
      typeof input === "object" &&
      !Array.isArray(input) &&
      Object.hasOwn(input, "additionalFee");
  } catch {
    fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.InvalidShape);
  }
  const record = exactRecord(
    input,
    [
      "signer",
      "chain",
      "recipient",
      "amount",
      "configFingerprint",
      "additionalFeeSemantics",
      ...(hasAdditionalFee ? ["additionalFee"] : []),
      ...(hasFeePolicy ? ["feePolicy"] : []),
      ...(hasFeeEdit ? ["feeEdit"] : []),
      "anchoredBlock",
      "balances",
      "nonces",
      "code",
      "gasEstimate",
      "fee",
      "observedAtMs",
      "expiresAtMs",
    ],
    NATIVE_TRANSFER_PREFLIGHT_VALIDATION.InvalidShape,
  );
  const draft = canonicalAuthority(record);
  const configFingerprint = canonicalHash(
    record.configFingerprint,
    NATIVE_TRANSFER_PREFLIGHT_VALIDATION.ConfigFingerprintInvalid,
  );
  const additionalFee = canonicalAdditionalFee(
    hasAdditionalFee ? record.additionalFee : undefined,
    record.additionalFeeSemantics,
    draft.chain.id,
  );
  const feeEdit = canonicalFeeEdit(
    hasFeePolicy ? record.feePolicy : undefined,
    hasFeeEdit ? record.feeEdit : undefined,
    draft,
    configFingerprint,
  );
  if (
    !Number.isSafeInteger(record.observedAtMs) ||
    !Number.isSafeInteger(record.expiresAtMs) ||
    (record.observedAtMs as number) < 0 ||
    (record.expiresAtMs as number) <= (record.observedAtMs as number) ||
    (record.expiresAtMs as number) >
      (record.observedAtMs as number) + MAX_EXPIRY_MS ||
    (record.expiresAtMs as number) > MAX_DATE_MILLISECONDS
  )
    fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.ExpiryInvalid);

  const blockRecord = exactRecord(
    record.anchoredBlock,
    ["number", "hash", "gasLimit"],
    NATIVE_TRANSFER_PREFLIGHT_VALIDATION.BlockInvalid,
  );
  const block = Object.freeze({
    number: uint64(
      blockRecord.number,
      NATIVE_TRANSFER_PREFLIGHT_VALIDATION.BlockInvalid,
    ),
    hash: canonicalHash(
      blockRecord.hash,
      NATIVE_TRANSFER_PREFLIGHT_VALIDATION.BlockInvalid,
    ),
    gasLimit: uint64(
      blockRecord.gasLimit,
      NATIVE_TRANSFER_PREFLIGHT_VALIDATION.BlockInvalid,
    ),
  });
  if (block.gasLimit === 0n)
    fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.BlockInvalid);
  const balancesRecord = exactRecord(
    record.balances,
    ["anchored", "pending"],
    NATIVE_TRANSFER_PREFLIGHT_VALIDATION.BalanceInvalid,
  );
  const balances = Object.freeze({
    anchored: quantity(
      balancesRecord.anchored,
      NATIVE_TRANSFER_PREFLIGHT_VALIDATION.BalanceInvalid,
    ),
    pending: quantity(
      balancesRecord.pending,
      NATIVE_TRANSFER_PREFLIGHT_VALIDATION.BalanceInvalid,
    ),
  });
  const noncesRecord = exactRecord(
    record.nonces,
    ["anchored", "pending"],
    NATIVE_TRANSFER_PREFLIGHT_VALIDATION.NonceInvalid,
  );
  const nonces = Object.freeze({
    anchored: uint64(
      noncesRecord.anchored,
      NATIVE_TRANSFER_PREFLIGHT_VALIDATION.NonceInvalid,
    ),
    pending: uint64(
      noncesRecord.pending,
      NATIVE_TRANSFER_PREFLIGHT_VALIDATION.NonceInvalid,
    ),
  });
  if (nonces.anchored !== nonces.pending)
    fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.PendingNonceMismatch);
  const codeRecord = exactRecord(
    record.code,
    ["sender", "recipient"],
    NATIVE_TRANSFER_PREFLIGHT_VALIDATION.CodeInvalid,
  );
  const senderClassification = classifyEvmCode(codeRecord.sender);
  const recipientClassification = classifyEvmCode(codeRecord.recipient);
  if (senderClassification !== "no-code")
    fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.SenderCodePresent);
  const code = Object.freeze({
    sender: Object.freeze({
      raw: codeRecord.sender as string,
      hash: keccak256(codeRecord.sender as string),
      classification: senderClassification,
    }),
    recipient: Object.freeze({
      raw: codeRecord.recipient as string,
      hash: keccak256(codeRecord.recipient as string),
      classification: recipientClassification,
    }),
  });

  const estimated = uint64(
    record.gasEstimate,
    NATIVE_TRANSFER_PREFLIGHT_VALIDATION.GasInvalid,
  );
  if (estimated === 0n) fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.GasInvalid);
  const padded = (estimated * 3n + 1n) / 2n;
  const cap = block.gasLimit < MAX_GAS_LIMIT ? block.gasLimit : MAX_GAS_LIMIT;
  if (estimated > cap) fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.GasInvalid);
  const limit = padded > cap ? cap : padded;
  if (limit === 0n) fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.GasInvalid);
  const gas = Object.freeze({ estimated, limit });
  const fee = canonicalFee(record.fee, feeEdit, draft.chain.id);
  const maximumFee = multiply(
    gas.limit,
    fee.kind === "eip1559" ? fee.maxFeePerGas : fee.gasPrice,
    NATIVE_TRANSFER_PREFLIGHT_VALIDATION.FeeInvalid,
  );
  const feeReserve = add(
    maximumFee,
    opStackFeeTotal(additionalFee),
    NATIVE_TRANSFER_PREFLIGHT_VALIDATION.InsufficientBalance,
  );
  const chainNumericId = BigInt(draft.chain.id.slice("eip155:".length));
  const transactionBase =
    fee.kind === "eip1559"
      ? {
          type: "eip1559" as const,
          chainId: chainNumericId,
          nonce: nonces.pending,
          to: draft.recipient.address,
          value: draft.amount.baseUnits,
          gasLimit: gas.limit,
          maxFeePerGas: fee.maxFeePerGas,
          maxPriorityFeePerGas: fee.maxPriorityFeePerGas,
          data: "0x" as const,
        }
      : {
          type: "legacy" as const,
          chainId: chainNumericId,
          nonce: nonces.pending,
          to: draft.recipient.address,
          value: draft.amount.baseUnits,
          gasLimit: gas.limit,
          gasPrice: fee.gasPrice,
          data: "0x" as const,
        };
  const unsignedTransaction = Object.freeze({
    ...transactionBase,
    serialized: serializeUnsigned(transactionBase),
  }) as NativeUnsignedTransaction;
  if (
    feeEdit &&
    (unsignedTransaction.type !== "eip1559" ||
      feeEdit.edited.chainId !== draft.chain.id ||
      feeEdit.edited.nonce !== nonces.pending ||
      feeEdit.edited.to !== draft.recipient.address ||
      feeEdit.edited.value !== draft.amount.baseUnits ||
      feeEdit.edited.data !== "0x" ||
      feeEdit.edited.gasLimit !== gas.limit ||
      feeEdit.edited.unsignedSerialized !== unsignedTransaction.serialized)
  ) {
    fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.FeeInvalid);
  }
  if (
    additionalFee &&
    additionalFee.unsignedTransaction !== unsignedTransaction.serialized
  ) {
    fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.AdditionalFeeUnsupported);
  }
  const available =
    balances.anchored < balances.pending ? balances.anchored : balances.pending;
  const affordable = available - feeReserve;
  if (draft.amount.baseUnits > affordable) {
    throw new NativeTransferFundingError(affordable);
  }
  const maximumCost = draft.amount.baseUnits + feeReserve;
  const source = freezeDeep({
    signer: draft.signer,
    chain: draft.chain,
    recipient: draft.recipient,
    amount: {
      decimal: formatBaseUnits(
        draft.amount.baseUnits,
        draft.chain.currency.decimals,
      ),
      baseUnits: draft.amount.baseUnits,
    },
    configFingerprint,
    additionalFeeSemantics: additionalFee?.kind ?? ("none" as const),
    ...(additionalFee
      ? {
          additionalFee: {
            kind: additionalFee.kind,
            ...encodeOpStackFeeAmounts(
              additionalFee,
              (value) => `0x${value.toString(16)}`,
            ),
            oracle: additionalFee.oracle,
            unsignedTransaction: additionalFee.unsignedTransaction,
          },
        }
      : {}),
    ...(feeEdit ? { feePolicy: "user-override" as const, feeEdit } : {}),
    anchoredBlock: {
      number: `0x${block.number.toString(16)}`,
      hash: block.hash,
      gasLimit: `0x${block.gasLimit.toString(16)}`,
    },
    balances: {
      anchored: `0x${balances.anchored.toString(16)}`,
      pending: `0x${balances.pending.toString(16)}`,
    },
    nonces: {
      anchored: `0x${nonces.anchored.toString(16)}`,
      pending: `0x${nonces.pending.toString(16)}`,
    },
    code: { sender: code.sender.raw, recipient: code.recipient.raw },
    gasEstimate: `0x${estimated.toString(16)}`,
    fee:
      fee.kind === "eip1559"
        ? {
            kind: "eip1559" as const,
            nextBaseFeePerGas: `0x${fee.nextBaseFeePerGas.toString(16)}`,
            maxPriorityFeePerGas: `0x${fee.maxPriorityFeePerGas.toString(16)}`,
            maxFeePerGas: `0x${fee.maxFeePerGas.toString(16)}`,
          }
        : {
            kind: "legacy" as const,
            gasPrice: `0x${fee.gasPrice.toString(16)}`,
          },
    observedAtMs: record.observedAtMs as number,
    expiresAtMs: record.expiresAtMs as number,
  }) as NativeTransferPreflightInput;
  return {
    source,
    additionalFee,
    feeEdit,
    draft,
    block,
    balances,
    nonces,
    code,
    gas,
    fee,
    maximumFee,
    maximumCost,
    unsignedTransaction,
  };
}

function fingerprint(
  prepared: CanonicalPreparation,
  simulation?: {
    blockNumber: bigint;
    blockHash: string;
    parentHash: string;
    gasUsed: bigint;
    callCount: 1;
    succeeded: true;
  },
  evaluatedAtMs?: number,
): string {
  const fee =
    prepared.fee.kind === "eip1559"
      ? [
          "eip1559",
          prepared.fee.nextBaseFeePerGas,
          prepared.fee.maxBaseFeePerGas,
          prepared.fee.maxPriorityFeePerGas,
          prepared.fee.maxFeePerGas,
        ]
      : ["legacy", prepared.fee.gasPrice];
  return keccak256(
    toUtf8Bytes(
      JSON.stringify([
        "wren-native-transfer-preflight-v1",
        prepared.draft.signer.id,
        prepared.draft.signer.type,
        prepared.draft.signer.address,
        prepared.draft.signer.vaultId,
        prepared.draft.signer.derivationPath,
        prepared.draft.chain.id,
        prepared.draft.chain.name,
        prepared.draft.chain.testnet,
        prepared.draft.chain.currency.symbol,
        ...(prepared.draft.chain.signingProfileHash
          ? ["signing-profile", prepared.draft.chain.signingProfileHash]
          : []),
        prepared.draft.chain.currency.decimals,
        prepared.draft.recipient.address,
        prepared.draft.recipient.contact?.contactId ?? null,
        prepared.draft.recipient.contact?.label ?? null,
        prepared.draft.recipient.contact?.contactUpdatedAt ?? null,
        prepared.draft.amount.baseUnits.toString(),
        prepared.source.configFingerprint,
        prepared.block.number.toString(),
        prepared.block.hash,
        prepared.block.gasLimit.toString(),
        prepared.balances.anchored.toString(),
        prepared.balances.pending.toString(),
        prepared.nonces.anchored.toString(),
        prepared.nonces.pending.toString(),
        prepared.code.sender.hash,
        prepared.code.sender.classification,
        prepared.code.recipient.hash,
        prepared.code.recipient.classification,
        prepared.gas.estimated.toString(),
        prepared.gas.limit.toString(),
        fee.map(String),
        prepared.maximumFee.toString(),
        prepared.maximumCost.toString(),
        prepared.unsignedTransaction.serialized,
        ...(prepared.additionalFee
          ? [
              prepared.additionalFee.kind,
              prepared.additionalFee.l1Fee.toString(),
              prepared.additionalFee.oracle,
              prepared.additionalFee.unsignedTransaction,
              ...operatorFeeFingerprint(prepared.additionalFee),
            ]
          : ["none", "0"]),
        ...(prepared.feeEdit
          ? ["fee-policy", "user-override", prepared.feeEdit.fingerprint]
          : []),
        prepared.source.observedAtMs,
        prepared.source.expiresAtMs,
        simulation
          ? [
              simulation.blockNumber.toString(),
              simulation.blockHash,
              simulation.parentHash,
              simulation.gasUsed.toString(),
              simulation.callCount,
              simulation.succeeded,
              evaluatedAtMs,
            ]
          : null,
      ]),
    ),
  );
}

/** Build the exact capped unsigned transaction used for `eth_simulateV1`; it cannot authorize sending. */
export function prepareNativeTransferPreflight(
  input: unknown,
): NativeTransferPreflightPreparation {
  const prepared = canonicalPreparation(input);
  const simulationCall =
    prepared.unsignedTransaction.type === "eip1559"
      ? {
          type: "0x2" as const,
          nonce: `0x${prepared.unsignedTransaction.nonce.toString(16)}`,
          from: prepared.draft.signer.address,
          to: prepared.draft.recipient.address,
          gas: `0x${prepared.unsignedTransaction.gasLimit.toString(16)}`,
          value: `0x${prepared.unsignedTransaction.value.toString(16)}`,
          input: "0x" as const,
          maxFeePerGas: `0x${prepared.unsignedTransaction.maxFeePerGas.toString(16)}`,
          maxPriorityFeePerGas: `0x${prepared.unsignedTransaction.maxPriorityFeePerGas.toString(16)}`,
          accessList: [] as const,
        }
      : {
          type: "0x0" as const,
          nonce: `0x${prepared.unsignedTransaction.nonce.toString(16)}`,
          from: prepared.draft.signer.address,
          to: prepared.draft.recipient.address,
          gas: `0x${prepared.unsignedTransaction.gasLimit.toString(16)}`,
          value: `0x${prepared.unsignedTransaction.value.toString(16)}`,
          input: "0x" as const,
          gasPrice: `0x${prepared.unsignedTransaction.gasPrice.toString(16)}`,
        };
  const output = {
    phase: "simulation-request-prepared" as const,
    source: prepared.source,
    simulationCall,
    unsignedTransaction: prepared.unsignedTransaction,
    fingerprint: fingerprint(prepared),
  };
  return freezeDeep(output);
}

function matchesExpectedRecord(
  value: unknown,
  expected: Record<string, unknown>,
): boolean {
  try {
    const record = exactRecord(
      value,
      Object.keys(expected),
      NATIVE_TRANSFER_PREFLIGHT_VALIDATION.PreparedInvalid,
    );
    return Object.entries(expected).every(([key, expectedValue]) => {
      const received = record[key];
      if (Array.isArray(expectedValue)) {
        return (
          Array.isArray(received) &&
          received.length === 0 &&
          expectedValue.length === 0
        );
      }
      return received === expectedValue;
    });
  } catch {
    return false;
  }
}

function simulationProof(value: unknown, prepared: CanonicalPreparation) {
  const record = exactRecord(
    value,
    [
      "blockNumber",
      "blockHash",
      "parentHash",
      "gasUsed",
      "callCount",
      "succeeded",
    ],
    NATIVE_TRANSFER_PREFLIGHT_VALIDATION.SimulationInvalid,
  );
  const proof = Object.freeze({
    blockNumber: uint64(
      record.blockNumber,
      NATIVE_TRANSFER_PREFLIGHT_VALIDATION.SimulationInvalid,
    ),
    blockHash: canonicalHash(
      record.blockHash,
      NATIVE_TRANSFER_PREFLIGHT_VALIDATION.SimulationInvalid,
    ),
    parentHash: canonicalHash(
      record.parentHash,
      NATIVE_TRANSFER_PREFLIGHT_VALIDATION.SimulationInvalid,
    ),
    gasUsed: uint64(
      record.gasUsed,
      NATIVE_TRANSFER_PREFLIGHT_VALIDATION.SimulationInvalid,
    ),
    callCount: record.callCount,
    succeeded: record.succeeded,
  });
  if (
    prepared.block.number === MAX_UINT64 ||
    proof.blockNumber !== prepared.block.number + 1n ||
    proof.parentHash !== prepared.block.hash ||
    proof.gasUsed === 0n ||
    proof.gasUsed > prepared.gas.limit ||
    proof.callCount !== 1 ||
    proof.succeeded !== true
  )
    fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.SimulationInvalid);
  return proof as Readonly<{
    blockNumber: bigint;
    blockHash: string;
    parentHash: string;
    gasUsed: bigint;
    callCount: 1;
    succeeded: true;
  }>;
}

/** Revalidate prepared evidence and bind a successful, anchor-matching simulation proof. */
export function createNativeTransferPreflight(
  input: unknown,
): NativeTransferPreflight {
  const record = exactRecord(
    input,
    ["prepared", "simulation", "evaluatedAtMs"],
    NATIVE_TRANSFER_PREFLIGHT_VALIDATION.InvalidShape,
  );
  const preparedRecord = exactRecord(
    record.prepared,
    ["phase", "source", "simulationCall", "unsignedTransaction", "fingerprint"],
    NATIVE_TRANSFER_PREFLIGHT_VALIDATION.PreparedInvalid,
  );
  if (preparedRecord.phase !== "simulation-request-prepared")
    fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.PreparedInvalid);
  const prepared = canonicalPreparation(preparedRecord.source);
  const expected = prepareNativeTransferPreflight(preparedRecord.source);
  if (
    preparedRecord.fingerprint !== expected.fingerprint ||
    !matchesExpectedRecord(
      preparedRecord.simulationCall,
      expected.simulationCall as Record<string, unknown>,
    ) ||
    !matchesExpectedRecord(
      preparedRecord.unsignedTransaction,
      expected.unsignedTransaction as Record<string, unknown>,
    )
  )
    fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.PreparedInvalid);
  const simulation = simulationProof(record.simulation, prepared);
  if (
    !Number.isSafeInteger(record.evaluatedAtMs) ||
    (record.evaluatedAtMs as number) < prepared.source.observedAtMs ||
    (record.evaluatedAtMs as number) >= prepared.source.expiresAtMs ||
    (record.evaluatedAtMs as number) > MAX_DATE_MILLISECONDS
  ) {
    fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.ExpiryInvalid);
  }
  const evaluatedAtMs = record.evaluatedAtMs as number;
  const risks: NativeTransferPreflightRisk[] = [];
  if (prepared.draft.amount.baseUnits === 0n) risks.push("zero-value");
  if (prepared.draft.signer.address === prepared.draft.recipient.address)
    risks.push("self-transfer");
  if (prepared.draft.recipient.contact) risks.push("local-contact-unverified");
  if (prepared.draft.chain.testnet) risks.push("testnet");
  if (prepared.code.recipient.classification === "contract")
    risks.push("recipient-contract");
  if (prepared.code.recipient.classification === "eip-7702-delegation")
    risks.push("recipient-eip-7702-delegation");
  return freezeDeep({
    phase: "priced-preflight-evidence" as const,
    confirmable: false as const,
    signer: prepared.draft.signer,
    chain: prepared.draft.chain,
    recipient: prepared.draft.recipient,
    amount: prepared.draft.amount,
    evidence: {
      configFingerprint: prepared.source.configFingerprint,
      additionalFeeSemantics: prepared.additionalFee?.kind ?? ("none" as const),
      ...(prepared.additionalFee
        ? { additionalFee: prepared.additionalFee }
        : {}),
      ...(prepared.feeEdit ? { feeEdit: prepared.feeEdit } : {}),
      block: prepared.block,
      balances: prepared.balances,
      nonces: prepared.nonces,
      code: {
        sender: {
          hash: prepared.code.sender.hash,
          classification: prepared.code.sender.classification,
        },
        recipient: {
          hash: prepared.code.recipient.hash,
          classification: prepared.code.recipient.classification,
        },
      },
      simulation,
      observedAtMs: prepared.source.observedAtMs,
      evaluatedAtMs,
      expiresAtMs: prepared.source.expiresAtMs,
    },
    gas: prepared.gas,
    fee: prepared.fee,
    maximumFee: prepared.maximumFee,
    maximumCost: prepared.maximumCost,
    remainingBalance:
      (prepared.balances.anchored < prepared.balances.pending
        ? prepared.balances.anchored
        : prepared.balances.pending) - prepared.maximumCost,
    unsignedTransaction: prepared.unsignedTransaction,
    risks,
    fingerprint: fingerprint(prepared, simulation, evaluatedAtMs),
  });
}

function finalDataValue(
  input: unknown,
  key: string,
  code: NativeTransferPreflightErrorCode,
): unknown {
  try {
    const descriptor =
      input && typeof input === "object"
        ? Object.getOwnPropertyDescriptor(input, key)
        : undefined;
    if (!descriptor?.enumerable || !("value" in descriptor)) fail(code);
    return descriptor.value;
  } catch (error) {
    if (error instanceof NativeTransferPreflightError) throw error;
    fail(code);
  }
}

function finalUint64(
  value: unknown,
  code: NativeTransferPreflightErrorCode,
): bigint {
  const parsed = bigintUint256(value, code);
  if (parsed > MAX_UINT64) fail(code);
  return parsed;
}

function finalRisks(value: unknown): readonly NativeTransferPreflightRisk[] {
  if (
    !Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Array.prototype
  ) {
    fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.InvalidShape);
  }
  const allowed: readonly NativeTransferPreflightRisk[] = [
    "zero-value",
    "self-transfer",
    "local-contact-unverified",
    "testnet",
    "recipient-contract",
    "recipient-eip-7702-delegation",
  ];
  try {
    const keys = Reflect.ownKeys(value);
    const lengthDescriptor = Object.getOwnPropertyDescriptor(value, "length");
    if (
      !lengthDescriptor ||
      lengthDescriptor.enumerable ||
      !("value" in lengthDescriptor) ||
      !Number.isSafeInteger(lengthDescriptor.value) ||
      lengthDescriptor.value < 0
    ) {
      fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.InvalidShape);
    }
    const length = lengthDescriptor.value as number;
    if (
      keys.length !== length + 1 ||
      !keys.includes("length") ||
      Array.from({ length }, (_, index) => String(index)).some(
        (key) => !keys.includes(key),
      )
    ) {
      fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.InvalidShape);
    }
    const risks = Array.from({ length }, (_, index) => {
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
      if (!descriptor?.enumerable || !("value" in descriptor)) {
        fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.InvalidShape);
      }
      return descriptor.value;
    });
    if (
      risks.some(
        (risk, index) =>
          !allowed.includes(risk as NativeTransferPreflightRisk) ||
          risks.indexOf(risk) !== index,
      )
    ) {
      fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.InvalidShape);
    }
    return Object.freeze(risks as NativeTransferPreflightRisk[]);
  } catch (error) {
    if (error instanceof NativeTransferPreflightError) throw error;
    fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.InvalidShape);
  }
}

/**
 * Reparse final priced evidence without relying on its TypeScript type. The
 * returned snapshot is rebuilt from captured data properties, all derived
 * fields and profile bounds are rechecked, and its fingerprint is recomputed.
 */
export function revalidateNativeTransferPreflight(
  input: unknown,
): NativeTransferPreflight {
  const record = exactRecord(
    input,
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
    NATIVE_TRANSFER_PREFLIGHT_VALIDATION.InvalidShape,
  );
  if (
    record.phase !== "priced-preflight-evidence" ||
    record.confirmable !== false
  ) {
    fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.InvalidShape);
  }

  const signerRecord = exactRecord(
    record.signer,
    ["id", "type", "address", "vaultId", "derivationPath"],
    NATIVE_TRANSFER_PREFLIGHT_VALIDATION.DraftInvalid,
  );
  const chainRecord = exactRecord(
    record.chain,
    signingChainKeys(record.chain),
    NATIVE_TRANSFER_PREFLIGHT_VALIDATION.DraftInvalid,
  );
  const currencyRecord = exactRecord(
    chainRecord.currency,
    ["symbol", "decimals"],
    NATIVE_TRANSFER_PREFLIGHT_VALIDATION.DraftInvalid,
  );
  const recipientHasContact =
    !!record.recipient &&
    typeof record.recipient === "object" &&
    Object.hasOwn(record.recipient, "contact");
  const recipientRecord = exactRecord(
    record.recipient,
    recipientHasContact ? ["address", "contact"] : ["address"],
    NATIVE_TRANSFER_PREFLIGHT_VALIDATION.DraftInvalid,
  );
  let contactRecord: Record<string, unknown> | undefined;
  if (recipientHasContact) {
    contactRecord = exactRecord(
      recipientRecord.contact,
      ["kind", "contactId", "label", "address", "contactUpdatedAt", "trust"],
      NATIVE_TRANSFER_PREFLIGHT_VALIDATION.DraftInvalid,
    );
  }
  const amountRecord = exactRecord(
    record.amount,
    ["baseUnits"],
    NATIVE_TRANSFER_PREFLIGHT_VALIDATION.DraftInvalid,
  );
  const amountBaseUnits = bigintUint256(
    amountRecord.baseUnits,
    NATIVE_TRANSFER_PREFLIGHT_VALIDATION.DraftInvalid,
  );
  if (
    !Number.isInteger(currencyRecord.decimals) ||
    (currencyRecord.decimals as number) < 0 ||
    (currencyRecord.decimals as number) > 255
  ) {
    fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.DraftInvalid);
  }
  const draft = canonicalAuthority({
    signer: { ...signerRecord },
    chain: {
      id: chainRecord.id,
      name: chainRecord.name,
      testnet: chainRecord.testnet,
      ...(Object.hasOwn(chainRecord, "signingProfileHash")
        ? { signingProfileHash: chainRecord.signingProfileHash }
        : {}),
      currency: { ...currencyRecord },
    },
    recipient: contactRecord
      ? {
          address: recipientRecord.address,
          contact: { ...contactRecord },
        }
      : { address: recipientRecord.address },
    amount: {
      decimal: formatBaseUnits(
        amountBaseUnits,
        currencyRecord.decimals as number,
      ),
      baseUnits: amountBaseUnits,
    },
  });

  let hasFeeEdit = false;
  let hasAdditionalFee = false;
  try {
    hasFeeEdit =
      record.evidence !== null &&
      typeof record.evidence === "object" &&
      !Array.isArray(record.evidence) &&
      Object.hasOwn(record.evidence, "feeEdit");
    hasAdditionalFee =
      record.evidence !== null &&
      typeof record.evidence === "object" &&
      !Array.isArray(record.evidence) &&
      Object.hasOwn(record.evidence, "additionalFee");
  } catch {
    fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.InvalidShape);
  }
  const evidenceRecord = exactRecord(
    record.evidence,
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
    NATIVE_TRANSFER_PREFLIGHT_VALIDATION.InvalidShape,
  );
  const configFingerprint = canonicalHash(
    evidenceRecord.configFingerprint,
    NATIVE_TRANSFER_PREFLIGHT_VALIDATION.ConfigFingerprintInvalid,
  );
  const additionalFee = canonicalAdditionalFee(
    hasAdditionalFee ? evidenceRecord.additionalFee : undefined,
    evidenceRecord.additionalFeeSemantics,
    draft.chain.id,
  );
  const feeEdit = canonicalFeeEdit(
    hasFeeEdit ? "user-override" : undefined,
    hasFeeEdit ? evidenceRecord.feeEdit : undefined,
    draft,
    configFingerprint,
  );
  if (
    !Number.isSafeInteger(evidenceRecord.observedAtMs) ||
    !Number.isSafeInteger(evidenceRecord.evaluatedAtMs) ||
    !Number.isSafeInteger(evidenceRecord.expiresAtMs) ||
    (evidenceRecord.observedAtMs as number) < 0 ||
    (evidenceRecord.evaluatedAtMs as number) <
      (evidenceRecord.observedAtMs as number) ||
    (evidenceRecord.expiresAtMs as number) <=
      (evidenceRecord.evaluatedAtMs as number) ||
    (evidenceRecord.expiresAtMs as number) >
      (evidenceRecord.observedAtMs as number) + MAX_EXPIRY_MS ||
    (evidenceRecord.expiresAtMs as number) > MAX_DATE_MILLISECONDS
  ) {
    fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.ExpiryInvalid);
  }
  const observedAtMs = evidenceRecord.observedAtMs as number;
  const evaluatedAtMs = evidenceRecord.evaluatedAtMs as number;
  const expiresAtMs = evidenceRecord.expiresAtMs as number;

  const blockRecord = exactRecord(
    evidenceRecord.block,
    ["number", "hash", "gasLimit"],
    NATIVE_TRANSFER_PREFLIGHT_VALIDATION.BlockInvalid,
  );
  const block = Object.freeze({
    number: finalUint64(
      blockRecord.number,
      NATIVE_TRANSFER_PREFLIGHT_VALIDATION.BlockInvalid,
    ),
    hash: canonicalHash(
      blockRecord.hash,
      NATIVE_TRANSFER_PREFLIGHT_VALIDATION.BlockInvalid,
    ),
    gasLimit: finalUint64(
      blockRecord.gasLimit,
      NATIVE_TRANSFER_PREFLIGHT_VALIDATION.BlockInvalid,
    ),
  });
  if (block.gasLimit === 0n) {
    fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.BlockInvalid);
  }
  const balancesRecord = exactRecord(
    evidenceRecord.balances,
    ["anchored", "pending"],
    NATIVE_TRANSFER_PREFLIGHT_VALIDATION.BalanceInvalid,
  );
  const balances = Object.freeze({
    anchored: bigintUint256(
      balancesRecord.anchored,
      NATIVE_TRANSFER_PREFLIGHT_VALIDATION.BalanceInvalid,
    ),
    pending: bigintUint256(
      balancesRecord.pending,
      NATIVE_TRANSFER_PREFLIGHT_VALIDATION.BalanceInvalid,
    ),
  });
  const noncesRecord = exactRecord(
    evidenceRecord.nonces,
    ["anchored", "pending"],
    NATIVE_TRANSFER_PREFLIGHT_VALIDATION.NonceInvalid,
  );
  const nonces = Object.freeze({
    anchored: finalUint64(
      noncesRecord.anchored,
      NATIVE_TRANSFER_PREFLIGHT_VALIDATION.NonceInvalid,
    ),
    pending: finalUint64(
      noncesRecord.pending,
      NATIVE_TRANSFER_PREFLIGHT_VALIDATION.NonceInvalid,
    ),
  });
  if (nonces.anchored !== nonces.pending) {
    fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.PendingNonceMismatch);
  }

  const codeRecord = exactRecord(
    evidenceRecord.code,
    ["sender", "recipient"],
    NATIVE_TRANSFER_PREFLIGHT_VALIDATION.CodeInvalid,
  );
  const canonicalCodeEntry = (value: unknown) => {
    const entry = exactRecord(
      value,
      ["hash", "classification"],
      NATIVE_TRANSFER_PREFLIGHT_VALIDATION.CodeInvalid,
    );
    const hash = canonicalHash(
      entry.hash,
      NATIVE_TRANSFER_PREFLIGHT_VALIDATION.CodeInvalid,
    );
    if (
      entry.classification !== "no-code" &&
      entry.classification !== "contract" &&
      entry.classification !== "eip-7702-delegation"
    ) {
      fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.CodeInvalid);
    }
    if ((entry.classification === "no-code") !== (hash === keccak256("0x"))) {
      fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.CodeInvalid);
    }
    return Object.freeze({
      raw: "0x",
      hash,
      classification: entry.classification,
    });
  };
  const senderCode = canonicalCodeEntry(codeRecord.sender);
  const recipientCode = canonicalCodeEntry(codeRecord.recipient);
  if (senderCode.classification !== "no-code") {
    fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.SenderCodePresent);
  }
  const code = Object.freeze({ sender: senderCode, recipient: recipientCode });

  const gasRecord = exactRecord(
    record.gas,
    ["estimated", "limit"],
    NATIVE_TRANSFER_PREFLIGHT_VALIDATION.GasInvalid,
  );
  const estimated = finalUint64(
    gasRecord.estimated,
    NATIVE_TRANSFER_PREFLIGHT_VALIDATION.GasInvalid,
  );
  const receivedLimit = finalUint64(
    gasRecord.limit,
    NATIVE_TRANSFER_PREFLIGHT_VALIDATION.GasInvalid,
  );
  const cap = block.gasLimit < MAX_GAS_LIMIT ? block.gasLimit : MAX_GAS_LIMIT;
  const padded = (estimated * 3n + 1n) / 2n;
  const limit = padded > cap ? cap : padded;
  if (
    estimated === 0n ||
    estimated > cap ||
    limit === 0n ||
    receivedLimit !== limit
  ) {
    fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.GasInvalid);
  }
  const gas = Object.freeze({ estimated, limit });

  const feeKind = finalDataValue(
    record.fee,
    "kind",
    NATIVE_TRANSFER_PREFLIGHT_VALIDATION.FeeInvalid,
  );
  const feeRecord = exactRecord(
    record.fee,
    feeKind === "eip1559"
      ? [
          "kind",
          "nextBaseFeePerGas",
          "maxBaseFeePerGas",
          "maxPriorityFeePerGas",
          "maxFeePerGas",
        ]
      : ["kind", "gasPrice"],
    NATIVE_TRANSFER_PREFLIGHT_VALIDATION.FeeInvalid,
  );
  if (feeRecord.kind !== feeKind) {
    fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.FeeInvalid);
  }
  let fee: NativeTransferPreflight["fee"];
  if (feeKind === "eip1559") {
    const nextBaseFeePerGas = bigintUint256(
      feeRecord.nextBaseFeePerGas,
      NATIVE_TRANSFER_PREFLIGHT_VALIDATION.FeeInvalid,
    );
    const maxPriorityFeePerGas = bigintUint256(
      feeRecord.maxPriorityFeePerGas,
      NATIVE_TRANSFER_PREFLIGHT_VALIDATION.FeeInvalid,
    );
    const maxFeePerGas = bigintUint256(
      feeRecord.maxFeePerGas,
      NATIVE_TRANSFER_PREFLIGHT_VALIDATION.FeeInvalid,
    );
    const canonical = canonicalFee(
      {
        kind: "eip1559",
        nextBaseFeePerGas: `0x${nextBaseFeePerGas.toString(16)}`,
        maxPriorityFeePerGas: `0x${maxPriorityFeePerGas.toString(16)}`,
        maxFeePerGas: `0x${maxFeePerGas.toString(16)}`,
      },
      feeEdit,
      draft.chain.id,
    );
    if (
      canonical.kind !== "eip1559" ||
      feeRecord.maxBaseFeePerGas !== canonical.maxBaseFeePerGas
    ) {
      fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.FeeInvalid);
    }
    fee = canonical;
  } else if (feeKind === "legacy") {
    const gasPrice = bigintUint256(
      feeRecord.gasPrice,
      NATIVE_TRANSFER_PREFLIGHT_VALIDATION.FeeInvalid,
    );
    fee = canonicalFee(
      {
        kind: "legacy",
        gasPrice: `0x${gasPrice.toString(16)}`,
      },
      feeEdit,
      draft.chain.id,
    );
  } else {
    fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.FeeInvalid);
  }
  const maximumFee = multiply(
    gas.limit,
    fee.kind === "eip1559" ? fee.maxFeePerGas : fee.gasPrice,
    NATIVE_TRANSFER_PREFLIGHT_VALIDATION.FeeInvalid,
  );
  const maximumCost = add(
    add(
      draft.amount.baseUnits,
      maximumFee,
      NATIVE_TRANSFER_PREFLIGHT_VALIDATION.InsufficientBalance,
    ),
    opStackFeeTotal(additionalFee),
    NATIVE_TRANSFER_PREFLIGHT_VALIDATION.InsufficientBalance,
  );
  const minimumBalance =
    balances.anchored < balances.pending ? balances.anchored : balances.pending;
  if (
    maximumCost > minimumBalance ||
    record.maximumFee !== maximumFee ||
    record.maximumCost !== maximumCost ||
    record.remainingBalance !== minimumBalance - maximumCost
  ) {
    fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.InsufficientBalance);
  }

  const transactionType = finalDataValue(
    record.unsignedTransaction,
    "type",
    NATIVE_TRANSFER_PREFLIGHT_VALIDATION.SerializationInvalid,
  );
  const unsignedRecord = exactRecord(
    record.unsignedTransaction,
    transactionType === "eip1559"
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
    NATIVE_TRANSFER_PREFLIGHT_VALIDATION.SerializationInvalid,
  );
  if (unsignedRecord.type !== transactionType) {
    fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.SerializationInvalid);
  }
  const chainNumericId = BigInt(draft.chain.id.slice("eip155:".length));
  const transactionBase =
    fee.kind === "eip1559"
      ? {
          type: "eip1559" as const,
          chainId: chainNumericId,
          nonce: nonces.pending,
          to: draft.recipient.address,
          value: draft.amount.baseUnits,
          gasLimit: gas.limit,
          maxFeePerGas: fee.maxFeePerGas,
          maxPriorityFeePerGas: fee.maxPriorityFeePerGas,
          data: "0x" as const,
        }
      : {
          type: "legacy" as const,
          chainId: chainNumericId,
          nonce: nonces.pending,
          to: draft.recipient.address,
          value: draft.amount.baseUnits,
          gasLimit: gas.limit,
          gasPrice: fee.gasPrice,
          data: "0x" as const,
        };
  const unsignedTransaction = Object.freeze({
    ...transactionBase,
    serialized: serializeUnsigned(transactionBase),
  }) as NativeUnsignedTransaction;
  if (
    transactionType !== fee.kind ||
    !matchesExpectedRecord(
      unsignedRecord,
      unsignedTransaction as Record<string, unknown>,
    )
  ) {
    fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.SerializationInvalid);
  }
  if (
    additionalFee &&
    additionalFee.unsignedTransaction !== unsignedTransaction.serialized
  ) {
    fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.AdditionalFeeUnsupported);
  }
  if (
    feeEdit &&
    (unsignedTransaction.type !== "eip1559" ||
      feeEdit.edited.chainId !== draft.chain.id ||
      feeEdit.edited.nonce !== nonces.pending ||
      feeEdit.edited.to !== draft.recipient.address ||
      feeEdit.edited.value !== draft.amount.baseUnits ||
      feeEdit.edited.data !== "0x" ||
      feeEdit.edited.gasLimit !== gas.limit ||
      feeEdit.edited.unsignedSerialized !== unsignedTransaction.serialized)
  ) {
    fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.SerializationInvalid);
  }

  const simulationRecord = exactRecord(
    evidenceRecord.simulation,
    [
      "blockNumber",
      "blockHash",
      "parentHash",
      "gasUsed",
      "callCount",
      "succeeded",
    ],
    NATIVE_TRANSFER_PREFLIGHT_VALIDATION.SimulationInvalid,
  );
  const simulation = Object.freeze({
    blockNumber: finalUint64(
      simulationRecord.blockNumber,
      NATIVE_TRANSFER_PREFLIGHT_VALIDATION.SimulationInvalid,
    ),
    blockHash: canonicalHash(
      simulationRecord.blockHash,
      NATIVE_TRANSFER_PREFLIGHT_VALIDATION.SimulationInvalid,
    ),
    parentHash: canonicalHash(
      simulationRecord.parentHash,
      NATIVE_TRANSFER_PREFLIGHT_VALIDATION.SimulationInvalid,
    ),
    gasUsed: finalUint64(
      simulationRecord.gasUsed,
      NATIVE_TRANSFER_PREFLIGHT_VALIDATION.SimulationInvalid,
    ),
    callCount: simulationRecord.callCount,
    succeeded: simulationRecord.succeeded,
  });
  if (
    block.number === MAX_UINT64 ||
    simulation.blockNumber !== block.number + 1n ||
    simulation.parentHash !== block.hash ||
    simulation.gasUsed === 0n ||
    simulation.gasUsed > gas.limit ||
    simulation.callCount !== 1 ||
    simulation.succeeded !== true
  ) {
    fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.SimulationInvalid);
  }
  const canonicalSimulation = simulation as Readonly<{
    blockNumber: bigint;
    blockHash: string;
    parentHash: string;
    gasUsed: bigint;
    callCount: 1;
    succeeded: true;
  }>;

  const expectedRisks: NativeTransferPreflightRisk[] = [];
  if (draft.amount.baseUnits === 0n) expectedRisks.push("zero-value");
  if (draft.signer.address === draft.recipient.address)
    expectedRisks.push("self-transfer");
  if (draft.recipient.contact) expectedRisks.push("local-contact-unverified");
  if (draft.chain.testnet) expectedRisks.push("testnet");
  if (code.recipient.classification === "contract")
    expectedRisks.push("recipient-contract");
  if (code.recipient.classification === "eip-7702-delegation") {
    expectedRisks.push("recipient-eip-7702-delegation");
  }
  const receivedRisks = finalRisks(record.risks);
  if (
    receivedRisks.length !== expectedRisks.length ||
    receivedRisks.some((risk, index) => risk !== expectedRisks[index])
  ) {
    fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.InvalidShape);
  }

  const source = freezeDeep({
    signer: draft.signer,
    chain: draft.chain,
    recipient: draft.recipient,
    amount: {
      decimal: formatBaseUnits(
        draft.amount.baseUnits,
        draft.chain.currency.decimals,
      ),
      baseUnits: draft.amount.baseUnits,
    },
    configFingerprint,
    additionalFeeSemantics: additionalFee?.kind ?? ("none" as const),
    ...(additionalFee
      ? {
          additionalFee: {
            kind: additionalFee.kind,
            ...encodeOpStackFeeAmounts(
              additionalFee,
              (value) => `0x${value.toString(16)}`,
            ),
            oracle: additionalFee.oracle,
            unsignedTransaction: additionalFee.unsignedTransaction,
          },
        }
      : {}),
    ...(feeEdit ? { feePolicy: "user-override" as const, feeEdit } : {}),
    anchoredBlock: {
      number: `0x${block.number.toString(16)}`,
      hash: block.hash,
      gasLimit: `0x${block.gasLimit.toString(16)}`,
    },
    balances: {
      anchored: `0x${balances.anchored.toString(16)}`,
      pending: `0x${balances.pending.toString(16)}`,
    },
    nonces: {
      anchored: `0x${nonces.anchored.toString(16)}`,
      pending: `0x${nonces.pending.toString(16)}`,
    },
    code: { sender: "0x", recipient: "0x" },
    gasEstimate: `0x${gas.estimated.toString(16)}`,
    fee:
      fee.kind === "eip1559"
        ? {
            kind: "eip1559" as const,
            nextBaseFeePerGas: `0x${fee.nextBaseFeePerGas.toString(16)}`,
            maxPriorityFeePerGas: `0x${fee.maxPriorityFeePerGas.toString(16)}`,
            maxFeePerGas: `0x${fee.maxFeePerGas.toString(16)}`,
          }
        : {
            kind: "legacy" as const,
            gasPrice: `0x${fee.gasPrice.toString(16)}`,
          },
    observedAtMs,
    expiresAtMs,
  }) as NativeTransferPreflightInput;
  const prepared: CanonicalPreparation = {
    source,
    additionalFee,
    feeEdit,
    draft,
    block,
    balances,
    nonces,
    code,
    gas,
    fee,
    maximumFee,
    maximumCost,
    unsignedTransaction,
  };
  const expectedFingerprint = fingerprint(
    prepared,
    canonicalSimulation,
    evaluatedAtMs,
  );
  if (record.fingerprint !== expectedFingerprint) {
    fail(NATIVE_TRANSFER_PREFLIGHT_VALIDATION.PreparedInvalid);
  }

  return freezeDeep({
    phase: "priced-preflight-evidence" as const,
    confirmable: false as const,
    signer: draft.signer,
    chain: draft.chain,
    recipient: draft.recipient,
    amount: draft.amount,
    evidence: {
      configFingerprint,
      additionalFeeSemantics: additionalFee?.kind ?? ("none" as const),
      ...(additionalFee ? { additionalFee } : {}),
      ...(feeEdit ? { feeEdit } : {}),
      block,
      balances,
      nonces,
      code: {
        sender: {
          hash: code.sender.hash,
          classification: code.sender.classification,
        },
        recipient: {
          hash: code.recipient.hash,
          classification: code.recipient.classification,
        },
      },
      simulation: canonicalSimulation,
      observedAtMs,
      evaluatedAtMs,
      expiresAtMs,
    },
    gas,
    fee,
    maximumFee,
    maximumCost,
    remainingBalance: minimumBalance - maximumCost,
    unsignedTransaction,
    risks: expectedRisks,
    fingerprint: expectedFingerprint,
  });
}
