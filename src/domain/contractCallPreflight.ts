import type { Eip155ChainId } from "./chain";
import {
  chainSigningProfile,
  matchesSigningFeeModel,
  signingChainMetadata,
  signingChainKeys,
  usesOpStackFees,
} from "./chainSigningProfiles";
import { getAddress, keccak256, toUtf8Bytes, Transaction } from "ethers";

import { createSecretAccount } from "./account";
import {
  GENERIC_CONTRACT_CALL_PROFILE,
  MAX_CONTRACT_CALL_DATA_BYTES,
  MAX_CONTRACT_CALL_TRANSACTION_BYTES,
  WALLETCONNECT_TRANSACTION_IDENTITY,
} from "./contractCallLimits";
import { tokenAuthorizationRisk } from "./tokenAuthorization";
import {
  classifyEvmCode,
  type EvmCodeClassification,
} from "./nativeTransferPreflight";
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

export const CONTRACT_CALL_PREFLIGHT_PROFILE = GENERIC_CONTRACT_CALL_PROFILE;
/** @deprecated Import OP_STACK_GAS_PRICE_ORACLE from opStackFee instead. */
export const BASE_GAS_PRICE_ORACLE = OP_STACK_GAS_PRICE_ORACLE;
export { MAX_CONTRACT_CALL_DATA_BYTES } from "./contractCallLimits";
export const MAX_CONTRACT_CALL_GAS_LIMIT = 12_500_000n;
export const MAX_CONTRACT_CALL_UNSIGNED_BYTES =
  MAX_CONTRACT_CALL_TRANSACTION_BYTES;
export const MAX_CONTRACT_CALL_PREFLIGHT_TTL_MS = 60_000;
export const CONTRACT_CALL_PREPARATION_FINGERPRINT_DOMAIN =
  "wren.contract-call-preflight.preparation.framed.v1";
export const CONTRACT_CALL_EVIDENCE_FINGERPRINT_DOMAIN =
  "wren.contract-call-preflight.evidence.framed.v1";

const MAX_UINT256 = (1n << 256n) - 1n;
const MAX_UINT64 = (1n << 64n) - 1n;
const MAX_DATE_MS = 8_640_000_000_000_000;
const MAX_FEE_PER_GAS = 9_999_000_000_000n;
const MAX_SAFE_NONCE = BigInt(Number.MAX_SAFE_INTEGER);
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
const HASH = /^0x[0-9a-f]{64}$/;
const QUANTITY = /^0x(?:0|[1-9a-f][0-9a-f]*)$/;
const DATA = /^0x(?:[0-9a-f]{2})*$/;
const IDENTITY = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/;

export type ContractCallPreflightChainId = Eip155ChainId;
export type ContractCallAdditionalFeeEvidence =
  Readonly<{ kind: "none"; l1Fee: bigint }> | OpStackL1FeeEvidence;

export const CONTRACT_CALL_PREFLIGHT_VALIDATION = Object.freeze({
  InvalidShape: "invalid-shape",
  IntentInvalid: "intent-invalid",
  SignerInvalid: "signer-invalid",
  UnsupportedChain: "unsupported-chain",
  ChainMismatch: "chain-mismatch",
  ConfigFingerprintInvalid: "config-fingerprint-invalid",
  AdditionalFeeUnsupported: "additional-fee-unsupported",
  CallInvalid: "call-invalid",
  SenderCodePresent: "sender-code-present",
  TargetCodeMissing: "target-code-missing",
  BlockInvalid: "block-invalid",
  BalanceInvalid: "balance-invalid",
  NonceInvalid: "nonce-invalid",
  PendingNonceMismatch: "pending-nonce-mismatch",
  GasInvalid: "gas-invalid",
  FeeInvalid: "fee-invalid",
  InsufficientBalance: "insufficient-balance",
  ExpiryInvalid: "expiry-invalid",
  PreparedInvalid: "prepared-invalid",
  SimulationInvalid: "simulation-invalid",
  SerializationInvalid: "serialization-invalid",
} as const);

export type ContractCallPreflightErrorCode =
  (typeof CONTRACT_CALL_PREFLIGHT_VALIDATION)[keyof typeof CONTRACT_CALL_PREFLIGHT_VALIDATION];

export class ContractCallPreflightError extends Error {
  constructor(readonly code: ContractCallPreflightErrorCode) {
    super(code);
    this.name = "ContractCallPreflightError";
  }
}

export interface ContractCallPreflightInput {
  readonly intent: Readonly<{
    identity: string;
    fingerprint: string;
    expiresAtMs: number;
    account: string;
    chainId: ContractCallPreflightChainId;
    call: Readonly<{ to: string | null; value: bigint; data: `0x${string}` }>;
  }>;
  readonly signer: Readonly<{
    id: string;
    type: "seed" | "private-key";
    address: string;
    vaultId: string;
    derivationPath: string | null;
  }>;
  readonly chain: Readonly<{
    id: ContractCallPreflightChainId;
    name: string;
    testnet: boolean;
    signingProfileHash?: string;
    currency: Readonly<{ symbol: string; decimals: 18 }>;
  }>;
  readonly call: ContractCallPreflightInput["intent"]["call"];
  readonly configFingerprint: string;
  readonly additionalFeeSemantics: "none" | "op-stack-l1-fee";
  /** Omitted for automatic fee policy so its legacy evidence stays exact. */
  readonly feePolicy?: "user-override";
  /** Immutable user-fee preparation, consumed only by its matching profile. */
  readonly feeEdit?: Eip1559FeeEditPreparation;
  /** Present only for the separate, fixed-Earn rail. */
  readonly additionalFee?: Readonly<{
    kind: "none" | "op-stack-l1-fee";
    l1Fee: unknown;
    operatorFee?: unknown;
    oracle?: unknown;
    unsignedTransaction?: unknown;
  }>;
  readonly anchoredBlock: Readonly<{
    number: unknown;
    hash: unknown;
    gasLimit: unknown;
  }>;
  readonly balances: Readonly<{ anchored: unknown; pending: unknown }>;
  readonly nonces: Readonly<{ anchored: unknown; pending: unknown }>;
  readonly code: Readonly<{ sender: unknown; target: unknown }>;
  readonly gasEstimate: unknown;
  readonly requestedGasLimit?: bigint;
  readonly fee: Readonly<{
    kind: "eip1559";
    nextBaseFeePerGas: unknown;
    maxPriorityFeePerGas: unknown;
    maxFeePerGas: unknown;
  }>;
  readonly observedAtMs: number;
  readonly expiresAtMs: number;
}

export interface ContractCallSimulationProof {
  readonly blockNumber: unknown;
  readonly blockHash: unknown;
  readonly parentHash: unknown;
  readonly gasUsed: unknown;
  readonly callCount: unknown;
  readonly succeeded: unknown;
}

export interface ContractCallUnsignedTransaction {
  readonly type: "eip1559";
  readonly chainId: bigint;
  readonly nonce: bigint;
  readonly to: string | null;
  readonly value: bigint;
  readonly gasLimit: bigint;
  readonly maxFeePerGas: bigint;
  readonly maxPriorityFeePerGas: bigint;
  readonly data: `0x${string}`;
  readonly accessList: readonly [];
  readonly serialized: `0x${string}`;
}

export interface ContractCallPreflightPreparation {
  readonly phase: "contract-call-simulation-prepared";
  readonly source: ContractCallPreflightInput;
  readonly simulationCall: Readonly<{
    type: "0x2";
    nonce: string;
    from: string;
    to?: string;
    gas: string;
    value: string;
    input: `0x${string}`;
    maxFeePerGas: string;
    maxPriorityFeePerGas: string;
    accessList: readonly [];
  }>;
  readonly unsignedTransaction: ContractCallUnsignedTransaction;
  readonly fingerprint: `0x${string}`;
}

export type ContractCallPreflightRisk =
  | "opaque-contract-call"
  | "native-value"
  | "empty-calldata"
  | "testnet"
  | "target-eip-7702-delegation"
  | "maximum-token-approval"
  | "token-operator-approval";

export type ContractCallExecutionEvidence<Quantity = bigint> =
  | Readonly<{
      blockNumber: Quantity;
      blockHash: `0x${string}`;
      parentHash: `0x${string}`;
      gasUsed: Quantity;
      callCount: 1;
      succeeded: true;
    }>
  | Readonly<{ method: "eth_call"; returnDataHash: `0x${string}` }>;

export interface ContractCallPreflight {
  readonly phase: "contract-call-preflight-evidence";
  readonly profile: typeof CONTRACT_CALL_PREFLIGHT_PROFILE;
  readonly confirmable: false;
  readonly intent: Readonly<{
    identity: string;
    fingerprint: string;
    expiresAtMs: number;
    account: string;
    chainId: ContractCallPreflightChainId;
    call: ContractCallPreflightInput["intent"]["call"];
  }>;
  readonly signer: ContractCallPreflightInput["signer"];
  readonly chain: ContractCallPreflightInput["chain"];
  readonly call: ContractCallPreflightInput["call"];
  readonly evidence: Readonly<{
    configFingerprint: string;
    additionalFeeSemantics: "none" | "op-stack-l1-fee";
    /** Omitted for ordinary generic contract calls. */
    additionalFee?: ContractCallAdditionalFeeEvidence;
    /** Present only when a user-selected fee pair was independently re-reviewed. */
    feeEdit?: Eip1559FeeEditPreparation;
    requestedGasLimit?: bigint;
    block: Readonly<{ number: bigint; hash: string; gasLimit: bigint }>;
    balances: Readonly<{ anchored: bigint; pending: bigint }>;
    nonces: Readonly<{ anchored: bigint; pending: bigint }>;
    code: Readonly<{
      sender: Readonly<{ hash: string; classification: EvmCodeClassification }>;
      target: Readonly<{
        code: `0x${string}`;
        hash: string;
        classification: EvmCodeClassification;
      }>;
    }>;
    simulation: ContractCallExecutionEvidence;
    observedAtMs: number;
    evaluatedAtMs: number;
    expiresAtMs: number;
  }>;
  readonly gas: Readonly<{ estimated: bigint; limit: bigint }>;
  readonly fee: Readonly<{
    kind: "eip1559";
    nextBaseFeePerGas: bigint;
    maxBaseFeePerGas: bigint;
    maxPriorityFeePerGas: bigint;
    maxFeePerGas: bigint;
  }>;
  readonly maximumFee: bigint;
  readonly maximumCost: bigint;
  readonly remainingBalance: bigint;
  readonly unsignedTransaction: ContractCallUnsignedTransaction;
  readonly risks: readonly ContractCallPreflightRisk[];
  readonly fingerprint: `0x${string}`;
}

type ExactRecord = Record<string, unknown>;
type Canonical = {
  source: ContractCallPreflightInput;
  additionalFee: ContractCallAdditionalFeeEvidence | null;
  feeEdit: Eip1559FeeEditPreparation | null;
  intent: ContractCallPreflight["intent"];
  signer: ContractCallPreflight["signer"];
  chain: ContractCallPreflight["chain"];
  call: ContractCallPreflight["call"];
  block: ContractCallPreflight["evidence"]["block"];
  balances: ContractCallPreflight["evidence"]["balances"];
  nonces: ContractCallPreflight["evidence"]["nonces"];
  code: {
    sender: {
      raw: string;
      hash: string;
      classification: EvmCodeClassification;
    };
    target: {
      raw: string;
      hash: string;
      classification: EvmCodeClassification;
    };
  };
  gas: ContractCallPreflight["gas"];
  fee: ContractCallPreflight["fee"];
  maximumFee: bigint;
  maximumCost: bigint;
  remainingBalance: bigint;
  unsignedTransaction: ContractCallUnsignedTransaction;
};

function fail(code: ContractCallPreflightErrorCode): never {
  throw new ContractCallPreflightError(code);
}

export function deriveContractCallGasLimit(
  estimated: bigint,
  blockGasLimit: bigint,
  requested?: bigint,
): bigint {
  const cap =
    blockGasLimit < MAX_CONTRACT_CALL_GAS_LIMIT
      ? blockGasLimit
      : MAX_CONTRACT_CALL_GAS_LIMIT;
  if (estimated <= 0n || estimated > cap)
    fail(CONTRACT_CALL_PREFLIGHT_VALIDATION.GasInvalid);
  const padded = (estimated * 3n + 1n) / 2n;
  const automaticLimit = padded > cap ? cap : padded;
  if (requested === undefined) return automaticLimit;
  if (requested <= 0n || requested > MAX_CONTRACT_CALL_GAS_LIMIT)
    fail(CONTRACT_CALL_PREFLIGHT_VALIDATION.GasInvalid);
  return requested >= estimated && requested <= automaticLimit
    ? requested
    : automaticLimit;
}

function exactRecord(
  candidate: unknown,
  keys: readonly string[],
  code: ContractCallPreflightErrorCode,
): ExactRecord {
  try {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate))
      fail(code);
    const prototype = Object.getPrototypeOf(candidate);
    const ownKeys = Reflect.ownKeys(candidate);
    if (
      (prototype !== Object.prototype && prototype !== null) ||
      ownKeys.length !== keys.length ||
      ownKeys.some((key) => typeof key !== "string" || !keys.includes(key))
    )
      fail(code);
    const snapshot = Object.create(null) as ExactRecord;
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(candidate, key);
      if (!descriptor?.enumerable || !("value" in descriptor)) fail(code);
      snapshot[key] = descriptor.value;
    }
    return snapshot;
  } catch {
    fail(code);
  }
}

function emptyArray(candidate: unknown, code: ContractCallPreflightErrorCode) {
  try {
    if (
      !Array.isArray(candidate) ||
      Object.getPrototypeOf(candidate) !== Array.prototype
    )
      fail(code);
    const length = Object.getOwnPropertyDescriptor(candidate, "length");
    if (
      !length ||
      length.enumerable ||
      !("value" in length) ||
      length.value !== 0
    )
      fail(code);
    const keys = Reflect.ownKeys(candidate);
    if (keys.length !== 1 || keys[0] !== "length") fail(code);
    return Object.freeze([]) as readonly [];
  } catch {
    fail(code);
  }
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>))
      deepFreeze(child);
  }
  return value;
}

function hash(
  value: unknown,
  code: ContractCallPreflightErrorCode,
): `0x${string}` {
  if (typeof value !== "string" || value.length !== 66 || !HASH.test(value))
    fail(code);
  return value as `0x${string}`;
}

function quantity(
  value: unknown,
  code: ContractCallPreflightErrorCode,
): bigint {
  if (typeof value !== "string" || value.length > 66 || !QUANTITY.test(value))
    fail(code);
  try {
    const result = BigInt(value);
    if (result > MAX_UINT256) fail(code);
    return result;
  } catch {
    fail(code);
  }
}

function uint64(value: unknown, code: ContractCallPreflightErrorCode): bigint {
  const result = quantity(value, code);
  if (result > MAX_UINT64) fail(code);
  return result;
}

function finalUint64(value: unknown, code: ContractCallPreflightErrorCode) {
  if (typeof value !== "bigint" || value < 0n || value > MAX_UINT64) fail(code);
  return value;
}

function uint256Bigint(value: unknown, code: ContractCallPreflightErrorCode) {
  if (typeof value !== "bigint" || value < 0n || value > MAX_UINT256)
    fail(code);
  return value;
}

function checkedAdd(
  a: bigint,
  b: bigint,
  code: ContractCallPreflightErrorCode,
) {
  const result = a + b;
  if (result > MAX_UINT256) fail(code);
  return result;
}

function checkedMultiply(
  a: bigint,
  b: bigint,
  code: ContractCallPreflightErrorCode,
) {
  const result = a * b;
  if (result > MAX_UINT256) fail(code);
  return result;
}

function canonicalAddress(
  value: unknown,
  code: ContractCallPreflightErrorCode,
) {
  if (
    typeof value !== "string" ||
    value.length !== 42 ||
    !/^0x[0-9a-fA-F]{40}$/.test(value)
  )
    fail(code);
  try {
    const canonical = getAddress(value);
    if (canonical !== value || canonical === ZERO_ADDRESS) fail(code);
    return canonical;
  } catch {
    fail(code);
  }
}

function data(
  value: unknown,
  cap: number,
  code: ContractCallPreflightErrorCode,
) {
  if (
    typeof value !== "string" ||
    value.length > 2 + cap * 2 ||
    !DATA.test(value)
  )
    fail(code);
  return value as `0x${string}`;
}

function canonicalChain(value: unknown): ContractCallPreflight["chain"] {
  const record = exactRecord(
    value,
    signingChainKeys(value),
    CONTRACT_CALL_PREFLIGHT_VALIDATION.UnsupportedChain,
  );
  const currency = exactRecord(
    record.currency,
    ["symbol", "decimals"],
    CONTRACT_CALL_PREFLIGHT_VALIDATION.UnsupportedChain,
  );
  const chain = signingChainMetadata(
    record.id,
    record.name,
    record.testnet,
    currency.symbol,
    currency.decimals,
    undefined,
    record.signingProfileHash,
  );
  return chain ?? fail(CONTRACT_CALL_PREFLIGHT_VALIDATION.ChainMismatch);
}

function canonicalFee(
  value: unknown,
  feeEdit: Eip1559FeeEditPreparation | null,
  chainId: Eip155ChainId,
): ContractCallPreflight["fee"] {
  const record = exactRecord(
    value,
    ["kind", "nextBaseFeePerGas", "maxPriorityFeePerGas", "maxFeePerGas"],
    CONTRACT_CALL_PREFLIGHT_VALIDATION.FeeInvalid,
  );
  if (record.kind !== "eip1559")
    fail(CONTRACT_CALL_PREFLIGHT_VALIDATION.FeeInvalid);
  const nextBaseFeePerGas = quantity(
    record.nextBaseFeePerGas,
    CONTRACT_CALL_PREFLIGHT_VALIDATION.FeeInvalid,
  );
  const maxPriorityFeePerGas = quantity(
    record.maxPriorityFeePerGas,
    CONTRACT_CALL_PREFLIGHT_VALIDATION.FeeInvalid,
  );
  const receivedMaxFee = quantity(
    record.maxFeePerGas,
    CONTRACT_CALL_PREFLIGHT_VALIDATION.FeeInvalid,
  );
  if (
    !matchesSigningFeeModel(chainId, maxPriorityFeePerGas, nextBaseFeePerGas) ||
    nextBaseFeePerGas > MAX_FEE_PER_GAS ||
    maxPriorityFeePerGas > MAX_FEE_PER_GAS ||
    receivedMaxFee < maxPriorityFeePerGas
  )
    fail(CONTRACT_CALL_PREFLIGHT_VALIDATION.FeeInvalid);
  const automaticMaxBaseFeePerGas =
    (checkedMultiply(
      nextBaseFeePerGas,
      81n,
      CONTRACT_CALL_PREFLIGHT_VALIDATION.FeeInvalid,
    ) +
      63n) /
    64n;
  const maxBaseFeePerGas = feeEdit
    ? receivedMaxFee - maxPriorityFeePerGas
    : automaticMaxBaseFeePerGas;
  const maxFeePerGas = feeEdit
    ? receivedMaxFee
    : checkedAdd(
        automaticMaxBaseFeePerGas,
        maxPriorityFeePerGas,
        CONTRACT_CALL_PREFLIGHT_VALIDATION.FeeInvalid,
      );
  if (
    maxFeePerGas > MAX_FEE_PER_GAS ||
    (!feeEdit && receivedMaxFee !== maxFeePerGas) ||
    (feeEdit &&
      (feeEdit.fees.maxFeePerGas !== receivedMaxFee ||
        feeEdit.fees.maxPriorityFeePerGas !== maxPriorityFeePerGas))
  )
    fail(CONTRACT_CALL_PREFLIGHT_VALIDATION.FeeInvalid);
  return Object.freeze({
    kind: "eip1559",
    nextBaseFeePerGas,
    maxBaseFeePerGas,
    maxPriorityFeePerGas,
    maxFeePerGas,
  });
}

function canonicalAdditionalFee(
  candidate: unknown,
  semantics: unknown,
  chain: ContractCallPreflight["chain"],
): ContractCallAdditionalFeeEvidence | null {
  if (candidate === undefined) {
    if (
      (semantics !== undefined && semantics !== "none") ||
      usesOpStackFees(chain.id)
    )
      fail(CONTRACT_CALL_PREFLIGHT_VALIDATION.AdditionalFeeUnsupported);
    return null;
  }
  if (semantics !== "none" && semantics !== "op-stack-l1-fee") {
    fail(CONTRACT_CALL_PREFLIGHT_VALIDATION.AdditionalFeeUnsupported);
  }
  const candidateKind =
    candidate && typeof candidate === "object"
      ? Object.getOwnPropertyDescriptor(candidate, "kind")?.value
      : undefined;
  const kind = exactRecord(
    candidate,
    candidateKind === "none"
      ? ["kind", "l1Fee"]
      : [
          "kind",
          "l1Fee",
          "oracle",
          "unsignedTransaction",
          ...(hasOperatorFee(candidate) ? ["operatorFee"] : []),
        ],
    CONTRACT_CALL_PREFLIGHT_VALIDATION.AdditionalFeeUnsupported,
  );
  if (kind.kind === "none") {
    if (
      semantics !== "none" ||
      usesOpStackFees(chain.id) ||
      quantity(
        kind.l1Fee,
        CONTRACT_CALL_PREFLIGHT_VALIDATION.AdditionalFeeUnsupported,
      ) !== 0n
    ) {
      fail(CONTRACT_CALL_PREFLIGHT_VALIDATION.AdditionalFeeUnsupported);
    }
    return Object.freeze({ kind: "none", l1Fee: 0n });
  }
  if (
    kind.kind !== "op-stack-l1-fee" ||
    semantics !== "op-stack-l1-fee" ||
    !usesOpStackFees(chain.id) ||
    kind.oracle !== BASE_GAS_PRICE_ORACLE
  ) {
    fail(CONTRACT_CALL_PREFLIGHT_VALIDATION.AdditionalFeeUnsupported);
  }
  const unsignedTransaction = data(
    kind.unsignedTransaction,
    MAX_CONTRACT_CALL_UNSIGNED_BYTES,
    CONTRACT_CALL_PREFLIGHT_VALIDATION.AdditionalFeeUnsupported,
  );
  if (!unsignedTransaction.startsWith("0x02")) {
    fail(CONTRACT_CALL_PREFLIGHT_VALIDATION.AdditionalFeeUnsupported);
  }
  return Object.freeze({
    kind: "op-stack-l1-fee",
    l1Fee: quantity(
      kind.l1Fee,
      CONTRACT_CALL_PREFLIGHT_VALIDATION.AdditionalFeeUnsupported,
    ),
    ...(hasOperatorFee(kind)
      ? {
          operatorFee: quantity(
            kind.operatorFee,
            CONTRACT_CALL_PREFLIGHT_VALIDATION.AdditionalFeeUnsupported,
          ),
        }
      : {}),
    oracle: BASE_GAS_PRICE_ORACLE,
    unsignedTransaction: unsignedTransaction as `0x02${string}`,
  });
}

function canonicalFeeEdit(
  policy: unknown,
  candidate: unknown,
  signer: ContractCallPreflight["signer"],
  chain: ContractCallPreflight["chain"],
  configFingerprint: string,
): Eip1559FeeEditPreparation | null {
  if (candidate === undefined && policy === undefined) return null;
  if (policy !== "user-override" || candidate === undefined) {
    fail(CONTRACT_CALL_PREFLIGHT_VALIDATION.FeeInvalid);
  }
  let preparation: Eip1559FeeEditPreparation;
  try {
    preparation = revalidateEip1559FeeEditPreparation(candidate);
  } catch {
    fail(CONTRACT_CALL_PREFLIGHT_VALIDATION.FeeInvalid);
  }
  if (
    (preparation.source.profile !== CONTRACT_CALL_PREFLIGHT_PROFILE &&
      preparation.source.profile !== "erc20-transfer-type2-v1") ||
    preparation.source.chainId !== chain.id ||
    preparation.source.configFingerprint !== configFingerprint ||
    preparation.source.signerId !== signer.id ||
    preparation.source.signerAddress !== signer.address
  ) {
    fail(CONTRACT_CALL_PREFLIGHT_VALIDATION.FeeInvalid);
  }
  return preparation;
}

function serialize(
  transaction: Omit<ContractCallUnsignedTransaction, "serialized">,
): `0x${string}` {
  if (transaction.nonce > MAX_SAFE_NONCE)
    fail(CONTRACT_CALL_PREFLIGHT_VALIDATION.SerializationInvalid);
  try {
    const serialized = Transaction.from({
      type: 2,
      chainId: transaction.chainId,
      nonce: Number(transaction.nonce),
      to: transaction.to,
      value: transaction.value,
      gasLimit: transaction.gasLimit,
      maxFeePerGas: transaction.maxFeePerGas,
      maxPriorityFeePerGas: transaction.maxPriorityFeePerGas,
      data: transaction.data,
      accessList: [],
    }).unsignedSerialized as `0x${string}`;
    if (
      !DATA.test(serialized) ||
      (serialized.length - 2) / 2 > MAX_CONTRACT_CALL_UNSIGNED_BYTES
    )
      fail(CONTRACT_CALL_PREFLIGHT_VALIDATION.SerializationInvalid);
    return serialized;
  } catch {
    fail(CONTRACT_CALL_PREFLIGHT_VALIDATION.SerializationInvalid);
  }
}

function canonicalPreparation(input: unknown): Canonical {
  let hasAdditionalFee = false;
  let hasAdditionalFeeSemantics = false;
  let hasFeePolicy = false;
  let hasFeeEdit = false;
  let hasRequestedGasLimit = false;
  try {
    hasAdditionalFee =
      input !== null &&
      typeof input === "object" &&
      !Array.isArray(input) &&
      Object.hasOwn(input, "additionalFee");
    hasAdditionalFeeSemantics =
      input !== null &&
      typeof input === "object" &&
      !Array.isArray(input) &&
      Object.hasOwn(input, "additionalFeeSemantics");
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
    hasRequestedGasLimit =
      input !== null &&
      typeof input === "object" &&
      !Array.isArray(input) &&
      Object.hasOwn(input, "requestedGasLimit");
  } catch {
    fail(CONTRACT_CALL_PREFLIGHT_VALIDATION.InvalidShape);
  }
  const root = exactRecord(
    input,
    [
      "intent",
      "signer",
      "chain",
      "call",
      "configFingerprint",
      ...(hasAdditionalFeeSemantics ? ["additionalFeeSemantics"] : []),
      ...(hasAdditionalFee ? ["additionalFee"] : []),
      ...(hasFeePolicy ? ["feePolicy"] : []),
      ...(hasFeeEdit ? ["feeEdit"] : []),
      "anchoredBlock",
      "balances",
      "nonces",
      "code",
      "gasEstimate",
      ...(hasRequestedGasLimit ? ["requestedGasLimit"] : []),
      "fee",
      "observedAtMs",
      "expiresAtMs",
    ],
    CONTRACT_CALL_PREFLIGHT_VALIDATION.InvalidShape,
  );
  const intentRecord = exactRecord(
    root.intent,
    ["identity", "fingerprint", "expiresAtMs", "account", "chainId", "call"],
    CONTRACT_CALL_PREFLIGHT_VALIDATION.IntentInvalid,
  );
  const intentCallRecord = exactRecord(
    intentRecord.call,
    ["to", "value", "data"],
    CONTRACT_CALL_PREFLIGHT_VALIDATION.IntentInvalid,
  );
  if (
    typeof intentRecord.identity !== "string" ||
    intentRecord.identity.length > 256 ||
    !IDENTITY.test(intentRecord.identity) ||
    !Number.isSafeInteger(intentRecord.expiresAtMs) ||
    (intentRecord.expiresAtMs as number) < 0 ||
    (intentRecord.expiresAtMs as number) > MAX_DATE_MS
  )
    fail(CONTRACT_CALL_PREFLIGHT_VALIDATION.IntentInvalid);
  const signerRecord = exactRecord(
    root.signer,
    ["id", "type", "address", "vaultId", "derivationPath"],
    CONTRACT_CALL_PREFLIGHT_VALIDATION.SignerInvalid,
  );
  if (
    (signerRecord.type !== "seed" && signerRecord.type !== "private-key") ||
    typeof signerRecord.id !== "string" ||
    typeof signerRecord.address !== "string" ||
    typeof signerRecord.vaultId !== "string" ||
    (typeof signerRecord.derivationPath !== "string" &&
      signerRecord.derivationPath !== null)
  )
    fail(CONTRACT_CALL_PREFLIGHT_VALIDATION.SignerInvalid);
  if (
    signerRecord.id.length !== 81 ||
    signerRecord.address.length !== 42 ||
    signerRecord.vaultId.length !== 32 ||
    (typeof signerRecord.derivationPath === "string" &&
      signerRecord.derivationPath.length > 128)
  )
    fail(CONTRACT_CALL_PREFLIGHT_VALIDATION.SignerInvalid);
  let signer: ContractCallPreflight["signer"];
  try {
    const created = createSecretAccount({
      type: signerRecord.type as "seed" | "private-key",
      address: signerRecord.address as string,
      vaultId: signerRecord.vaultId as string,
      derivationPath: signerRecord.derivationPath as string | null,
    });
    if (
      created.id !== signerRecord.id ||
      created.address !== signerRecord.address
    )
      fail(CONTRACT_CALL_PREFLIGHT_VALIDATION.SignerInvalid);
    signer = Object.freeze({
      id: created.id,
      type: created.type,
      address: created.address,
      vaultId: created.vaultId,
      derivationPath: created.derivationPath,
    });
  } catch {
    fail(CONTRACT_CALL_PREFLIGHT_VALIDATION.SignerInvalid);
  }

  const chain = canonicalChain(root.chain);
  // Base requires exact OP Stack fee evidence on every rail. Katana remains
  // reachable only through the fixed-Earn rail with its explicit fee policy.
  if (
    (usesOpStackFees(chain.id) ||
      (!chainSigningProfile(chain.id, "contract-call") &&
        !chainSigningProfile(chain.id, "erc20-transfer"))) &&
    !hasAdditionalFee
  ) {
    fail(CONTRACT_CALL_PREFLIGHT_VALIDATION.UnsupportedChain);
  }
  const callRecord = exactRecord(
    root.call,
    ["to", "value", "data"],
    CONTRACT_CALL_PREFLIGHT_VALIDATION.CallInvalid,
  );
  const call = Object.freeze({
    to:
      callRecord.to === null
        ? null
        : canonicalAddress(
            callRecord.to,
            CONTRACT_CALL_PREFLIGHT_VALIDATION.CallInvalid,
          ),
    value: uint256Bigint(
      callRecord.value,
      CONTRACT_CALL_PREFLIGHT_VALIDATION.CallInvalid,
    ),
    data: data(
      callRecord.data,
      MAX_CONTRACT_CALL_DATA_BYTES,
      CONTRACT_CALL_PREFLIGHT_VALIDATION.CallInvalid,
    ),
  });
  const intentCall = Object.freeze({
    to:
      intentCallRecord.to === null
        ? null
        : canonicalAddress(
            intentCallRecord.to,
            CONTRACT_CALL_PREFLIGHT_VALIDATION.IntentInvalid,
          ),
    value: uint256Bigint(
      intentCallRecord.value,
      CONTRACT_CALL_PREFLIGHT_VALIDATION.IntentInvalid,
    ),
    data: data(
      intentCallRecord.data,
      MAX_CONTRACT_CALL_DATA_BYTES,
      CONTRACT_CALL_PREFLIGHT_VALIDATION.IntentInvalid,
    ),
  });
  const intentAccount = canonicalAddress(
    intentRecord.account,
    CONTRACT_CALL_PREFLIGHT_VALIDATION.IntentInvalid,
  );
  if (
    intentAccount !== signer.address ||
    intentRecord.chainId !== chain.id ||
    intentCall.to !== call.to ||
    intentCall.value !== call.value ||
    intentCall.data !== call.data ||
    (call.to === null &&
      (call.data === "0x" ||
        !WALLETCONNECT_TRANSACTION_IDENTITY.test(intentRecord.identity)))
  )
    fail(CONTRACT_CALL_PREFLIGHT_VALIDATION.IntentInvalid);
  const intent = deepFreeze({
    identity: intentRecord.identity,
    fingerprint: hash(
      intentRecord.fingerprint,
      CONTRACT_CALL_PREFLIGHT_VALIDATION.IntentInvalid,
    ),
    expiresAtMs: intentRecord.expiresAtMs as number,
    account: intentAccount,
    chainId: chain.id,
    call: intentCall,
  });
  const configFingerprint = hash(
    root.configFingerprint,
    CONTRACT_CALL_PREFLIGHT_VALIDATION.ConfigFingerprintInvalid,
  );
  const additionalFeeSemantics =
    root.additionalFeeSemantics === undefined
      ? "none"
      : root.additionalFeeSemantics;
  const additionalFee = canonicalAdditionalFee(
    hasAdditionalFee ? root.additionalFee : undefined,
    additionalFeeSemantics,
    chain,
  );
  const feeEdit = canonicalFeeEdit(
    hasFeePolicy ? root.feePolicy : undefined,
    hasFeeEdit ? root.feeEdit : undefined,
    signer,
    chain,
    configFingerprint,
  );

  const blockRecord = exactRecord(
    root.anchoredBlock,
    ["number", "hash", "gasLimit"],
    CONTRACT_CALL_PREFLIGHT_VALIDATION.BlockInvalid,
  );
  const block = Object.freeze({
    number: uint64(
      blockRecord.number,
      CONTRACT_CALL_PREFLIGHT_VALIDATION.BlockInvalid,
    ),
    hash: hash(
      blockRecord.hash,
      CONTRACT_CALL_PREFLIGHT_VALIDATION.BlockInvalid,
    ),
    gasLimit: uint64(
      blockRecord.gasLimit,
      CONTRACT_CALL_PREFLIGHT_VALIDATION.BlockInvalid,
    ),
  });
  if (block.gasLimit === 0n)
    fail(CONTRACT_CALL_PREFLIGHT_VALIDATION.BlockInvalid);
  const balanceRecord = exactRecord(
    root.balances,
    ["anchored", "pending"],
    CONTRACT_CALL_PREFLIGHT_VALIDATION.BalanceInvalid,
  );
  const balances = Object.freeze({
    anchored: quantity(
      balanceRecord.anchored,
      CONTRACT_CALL_PREFLIGHT_VALIDATION.BalanceInvalid,
    ),
    pending: quantity(
      balanceRecord.pending,
      CONTRACT_CALL_PREFLIGHT_VALIDATION.BalanceInvalid,
    ),
  });
  const nonceRecord = exactRecord(
    root.nonces,
    ["anchored", "pending"],
    CONTRACT_CALL_PREFLIGHT_VALIDATION.NonceInvalid,
  );
  const nonces = Object.freeze({
    anchored: uint64(
      nonceRecord.anchored,
      CONTRACT_CALL_PREFLIGHT_VALIDATION.NonceInvalid,
    ),
    pending: uint64(
      nonceRecord.pending,
      CONTRACT_CALL_PREFLIGHT_VALIDATION.NonceInvalid,
    ),
  });
  if (nonces.anchored !== nonces.pending)
    fail(CONTRACT_CALL_PREFLIGHT_VALIDATION.PendingNonceMismatch);

  const codeRecord = exactRecord(
    root.code,
    ["sender", "target"],
    CONTRACT_CALL_PREFLIGHT_VALIDATION.CallInvalid,
  );
  const codeEntry = (raw: unknown, which: "sender" | "target") => {
    try {
      const classification = classifyEvmCode(raw);
      return Object.freeze({
        raw: raw as string,
        hash: keccak256(raw as string),
        classification,
      });
    } catch {
      fail(
        which === "sender"
          ? CONTRACT_CALL_PREFLIGHT_VALIDATION.SenderCodePresent
          : CONTRACT_CALL_PREFLIGHT_VALIDATION.TargetCodeMissing,
      );
    }
  };
  const code = Object.freeze({
    sender: codeEntry(codeRecord.sender, "sender"),
    target: codeEntry(codeRecord.target, "target"),
  });
  if (code.sender.classification !== "no-code")
    fail(CONTRACT_CALL_PREFLIGHT_VALIDATION.SenderCodePresent);
  if ((code.target.classification === "no-code") !== (call.to === null))
    fail(CONTRACT_CALL_PREFLIGHT_VALIDATION.TargetCodeMissing);

  const estimated = uint64(
    root.gasEstimate,
    CONTRACT_CALL_PREFLIGHT_VALIDATION.GasInvalid,
  );
  let requestedGasLimit: bigint | undefined;
  if (hasRequestedGasLimit) {
    if (
      typeof root.requestedGasLimit !== "bigint" ||
      !WALLETCONNECT_TRANSACTION_IDENTITY.test(intent.identity) ||
      call.data === "0x"
    )
      fail(CONTRACT_CALL_PREFLIGHT_VALIDATION.GasInvalid);
    requestedGasLimit = root.requestedGasLimit;
  }
  const limit = deriveContractCallGasLimit(
    estimated,
    block.gasLimit,
    requestedGasLimit,
  );
  const gas = Object.freeze({ estimated, limit });
  const fee = canonicalFee(root.fee, feeEdit, chain.id);
  const maximumFee = checkedMultiply(
    limit,
    fee.maxFeePerGas,
    CONTRACT_CALL_PREFLIGHT_VALIDATION.FeeInvalid,
  );
  const maximumCost = checkedAdd(
    checkedAdd(
      call.value,
      maximumFee,
      CONTRACT_CALL_PREFLIGHT_VALIDATION.InsufficientBalance,
    ),
    opStackFeeTotal(additionalFee),
    CONTRACT_CALL_PREFLIGHT_VALIDATION.InsufficientBalance,
  );
  const minimumBalance =
    balances.anchored < balances.pending ? balances.anchored : balances.pending;
  if (maximumCost > minimumBalance)
    fail(CONTRACT_CALL_PREFLIGHT_VALIDATION.InsufficientBalance);
  const base = {
    type: "eip1559" as const,
    chainId: BigInt(chain.id.slice(7)),
    nonce: nonces.pending,
    to: call.to,
    value: call.value,
    gasLimit: limit,
    maxFeePerGas: fee.maxFeePerGas,
    maxPriorityFeePerGas: fee.maxPriorityFeePerGas,
    data: call.data,
    accessList: Object.freeze([]) as readonly [],
  };
  const unsignedTransaction = Object.freeze({
    ...base,
    serialized: serialize(base),
  });
  if (
    feeEdit &&
    (feeEdit.edited.chainId !== chain.id ||
      feeEdit.edited.nonce !== nonces.pending ||
      feeEdit.edited.to !== call.to ||
      feeEdit.edited.value !== call.value ||
      feeEdit.edited.data !== call.data ||
      feeEdit.edited.gasLimit !== limit ||
      feeEdit.edited.unsignedSerialized !== unsignedTransaction.serialized)
  ) {
    fail(CONTRACT_CALL_PREFLIGHT_VALIDATION.FeeInvalid);
  }
  if (
    additionalFee?.kind === "op-stack-l1-fee" &&
    additionalFee.unsignedTransaction !== unsignedTransaction.serialized
  ) {
    fail(CONTRACT_CALL_PREFLIGHT_VALIDATION.AdditionalFeeUnsupported);
  }

  if (
    !Number.isSafeInteger(root.observedAtMs) ||
    !Number.isSafeInteger(root.expiresAtMs) ||
    (root.observedAtMs as number) < 0 ||
    (root.expiresAtMs as number) <= (root.observedAtMs as number) ||
    (root.expiresAtMs as number) >
      (root.observedAtMs as number) + MAX_CONTRACT_CALL_PREFLIGHT_TTL_MS ||
    (root.expiresAtMs as number) > intent.expiresAtMs ||
    (root.expiresAtMs as number) > MAX_DATE_MS
  )
    fail(CONTRACT_CALL_PREFLIGHT_VALIDATION.ExpiryInvalid);
  const source = deepFreeze({
    intent,
    signer,
    chain,
    call,
    configFingerprint,
    ...(feeEdit ? { feePolicy: "user-override" as const, feeEdit } : {}),
    additionalFeeSemantics: additionalFeeSemantics as
      "none" | "op-stack-l1-fee",
    ...(additionalFee
      ? {
          additionalFee:
            additionalFee.kind === "none"
              ? { kind: "none" as const, l1Fee: "0x0" }
              : {
                  kind: "op-stack-l1-fee" as const,
                  ...encodeOpStackFeeAmounts(
                    additionalFee,
                    (value) => `0x${value.toString(16)}`,
                  ),
                  oracle: additionalFee.oracle,
                  unsignedTransaction: additionalFee.unsignedTransaction,
                },
        }
      : {}),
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
    code: { sender: code.sender.raw, target: code.target.raw },
    gasEstimate: `0x${estimated.toString(16)}`,
    ...(requestedGasLimit !== undefined && { requestedGasLimit }),
    fee: {
      kind: "eip1559" as const,
      nextBaseFeePerGas: `0x${fee.nextBaseFeePerGas.toString(16)}`,
      maxPriorityFeePerGas: `0x${fee.maxPriorityFeePerGas.toString(16)}`,
      maxFeePerGas: `0x${fee.maxFeePerGas.toString(16)}`,
    },
    observedAtMs: root.observedAtMs as number,
    expiresAtMs: root.expiresAtMs as number,
  }) as ContractCallPreflightInput;
  return {
    source,
    additionalFee,
    feeEdit,
    intent,
    signer,
    chain,
    call,
    block,
    balances,
    nonces,
    code,
    gas,
    fee,
    maximumFee,
    maximumCost,
    remainingBalance: minimumBalance - maximumCost,
    unsignedTransaction,
  };
}

/**
 * Cross-platform fingerprint framing.
 *
 * Every field is its canonical UTF-8 spelling, prefixed by one unsigned
 * 32-bit big-endian byte length. Field order is fixed by the callers below.
 * The first field is a versioned domain string. This avoids JSON/property
 * order and ABI-library differences while remaining straightforward for the
 * native platforms to reproduce exactly before any signing gate is enabled.
 */
function framedFingerprint(fields: readonly string[]): `0x${string}` {
  const encoded = fields.map((field) => toUtf8Bytes(field));
  const length = encoded.reduce((total, field) => total + 4 + field.length, 0);
  const framed = new Uint8Array(length);
  const view = new DataView(framed.buffer);
  let offset = 0;
  for (const field of encoded) {
    view.setUint32(offset, field.length, false);
    offset += 4;
    framed.set(field, offset);
    offset += field.length;
  }
  return keccak256(framed) as `0x${string}`;
}

function preparationFingerprint(value: Canonical): `0x${string}` {
  return framedFingerprint([
    CONTRACT_CALL_PREPARATION_FINGERPRINT_DOMAIN,
    value.intent.identity,
    value.intent.fingerprint,
    value.intent.expiresAtMs.toString(),
    value.intent.account,
    value.intent.chainId.slice(7),
    value.intent.call.to ?? "",
    value.intent.call.value.toString(),
    value.intent.call.data,
    value.signer.id,
    value.signer.type,
    value.signer.address,
    value.signer.vaultId,
    value.signer.derivationPath === null ? "1" : "0",
    value.signer.derivationPath ?? "",
    value.chain.id.slice(7),
    value.chain.name,
    value.chain.testnet ? "1" : "0",
    value.chain.currency.symbol,
    value.chain.currency.decimals.toString(),
    ...(value.chain.signingProfileHash
      ? ["signing-profile", value.chain.signingProfileHash]
      : []),
    value.call.to ?? "",
    value.call.value.toString(),
    value.call.data,
    value.source.configFingerprint,
    value.block.number.toString(),
    value.block.hash,
    value.block.gasLimit.toString(),
    value.balances.anchored.toString(),
    value.balances.pending.toString(),
    value.nonces.anchored.toString(),
    value.nonces.pending.toString(),
    value.code.sender.hash,
    value.code.sender.classification,
    value.code.target.hash,
    value.code.target.classification,
    value.gas.estimated.toString(),
    value.gas.limit.toString(),
    value.fee.nextBaseFeePerGas.toString(),
    value.fee.maxBaseFeePerGas.toString(),
    value.fee.maxPriorityFeePerGas.toString(),
    value.fee.maxFeePerGas.toString(),
    value.maximumFee.toString(),
    value.maximumCost.toString(),
    value.unsignedTransaction.serialized,
    ...(value.additionalFee
      ? value.additionalFee.kind === "none"
        ? ["additional-fee", "none", "0"]
        : [
            "additional-fee",
            "op-stack-l1-fee",
            value.additionalFee.l1Fee.toString(),
            value.additionalFee.oracle,
            value.additionalFee.unsignedTransaction,
            ...operatorFeeFingerprint(value.additionalFee),
          ]
      : []),
    ...(value.feeEdit
      ? ["fee-policy", "user-override", value.feeEdit.fingerprint]
      : []),
    ...(value.source.requestedGasLimit === undefined
      ? []
      : ["requested-gas-limit", value.source.requestedGasLimit.toString()]),
    value.source.observedAtMs.toString(),
    value.source.expiresAtMs.toString(),
  ]);
}

function risks(value: Canonical): readonly ContractCallPreflightRisk[] {
  const output: ContractCallPreflightRisk[] = ["opaque-contract-call"];
  if (value.call.value > 0n) output.push("native-value");
  if (value.call.data === "0x") output.push("empty-calldata");
  if (value.chain.testnet) output.push("testnet");
  if (value.code.target.classification === "eip-7702-delegation")
    output.push("target-eip-7702-delegation");
  const authorizationRisk =
    value.call.to === null
      ? undefined
      : tokenAuthorizationRisk(value.call.data);
  if (authorizationRisk) output.push(authorizationRisk);
  return Object.freeze(output);
}

export function prepareContractCallPreflight(
  input: unknown,
): ContractCallPreflightPreparation {
  const value = canonicalPreparation(input);
  return deepFreeze({
    phase: "contract-call-simulation-prepared" as const,
    source: value.source,
    simulationCall: {
      type: "0x2" as const,
      nonce: `0x${value.nonces.pending.toString(16)}`,
      from: value.signer.address,
      ...(value.call.to === null ? {} : { to: value.call.to }),
      gas: `0x${value.gas.limit.toString(16)}`,
      value: `0x${value.call.value.toString(16)}`,
      input: value.call.data,
      maxFeePerGas: `0x${value.fee.maxFeePerGas.toString(16)}`,
      maxPriorityFeePerGas: `0x${value.fee.maxPriorityFeePerGas.toString(16)}`,
      accessList: [] as const,
    },
    unsignedTransaction: value.unsignedTransaction,
    fingerprint: preparationFingerprint(value),
  });
}

function exactPrepared(input: unknown): Canonical {
  const record = exactRecord(
    input,
    ["phase", "source", "simulationCall", "unsignedTransaction", "fingerprint"],
    CONTRACT_CALL_PREFLIGHT_VALIDATION.PreparedInvalid,
  );
  if (record.phase !== "contract-call-simulation-prepared")
    fail(CONTRACT_CALL_PREFLIGHT_VALIDATION.PreparedInvalid);
  const canonical = canonicalPreparation(record.source);
  const expected = prepareContractCallPreflight(canonical.source);
  if (
    hash(
      record.fingerprint,
      CONTRACT_CALL_PREFLIGHT_VALIDATION.PreparedInvalid,
    ) !== expected.fingerprint
  )
    fail(CONTRACT_CALL_PREFLIGHT_VALIDATION.PreparedInvalid);
  const call = exactRecord(
    record.simulationCall,
    [
      "type",
      "nonce",
      "from",
      ...(canonical.call.to === null ? [] : ["to"]),
      "gas",
      "value",
      "input",
      "maxFeePerGas",
      "maxPriorityFeePerGas",
      "accessList",
    ],
    CONTRACT_CALL_PREFLIGHT_VALIDATION.PreparedInvalid,
  );
  const expectedCall = expected.simulationCall;
  emptyArray(
    call.accessList,
    CONTRACT_CALL_PREFLIGHT_VALIDATION.PreparedInvalid,
  );
  for (const key of [
    "type",
    "nonce",
    "from",
    "to",
    "gas",
    "value",
    "input",
    "maxFeePerGas",
    "maxPriorityFeePerGas",
  ] as const)
    if (call[key] !== expectedCall[key])
      fail(CONTRACT_CALL_PREFLIGHT_VALIDATION.PreparedInvalid);
  const tx = exactRecord(
    record.unsignedTransaction,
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
      "serialized",
    ],
    CONTRACT_CALL_PREFLIGHT_VALIDATION.PreparedInvalid,
  );
  emptyArray(tx.accessList, CONTRACT_CALL_PREFLIGHT_VALIDATION.PreparedInvalid);
  data(
    tx.serialized,
    MAX_CONTRACT_CALL_UNSIGNED_BYTES,
    CONTRACT_CALL_PREFLIGHT_VALIDATION.PreparedInvalid,
  );
  for (const key of [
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
  ] as const)
    if (tx[key] !== expected.unsignedTransaction[key])
      fail(CONTRACT_CALL_PREFLIGHT_VALIDATION.PreparedInvalid);
  return canonical;
}

function simulationProof(
  input: unknown,
  value: Canonical,
  retained = false,
): ContractCallExecutionEvidence {
  const invalid = CONTRACT_CALL_PREFLIGHT_VALIDATION.SimulationInvalid;
  if (
    input !== null &&
    typeof input === "object" &&
    Object.hasOwn(input, "method")
  ) {
    const record = exactRecord(input, ["method", "returnDataHash"], invalid);
    if (
      record.method !== "eth_call" ||
      !WALLETCONNECT_TRANSACTION_IDENTITY.test(value.intent.identity) ||
      value.call.to === null ||
      value.call.data === "0x"
    )
      fail(invalid);
    return Object.freeze({
      method: "eth_call",
      returnDataHash: hash(record.returnDataHash, invalid),
    });
  }
  const readQuantity = retained ? finalUint64 : uint64;
  const record = exactRecord(
    input,
    [
      "blockNumber",
      "blockHash",
      "parentHash",
      "gasUsed",
      "callCount",
      "succeeded",
    ],
    CONTRACT_CALL_PREFLIGHT_VALIDATION.SimulationInvalid,
  );
  const result = Object.freeze({
    blockNumber: readQuantity(
      record.blockNumber,
      CONTRACT_CALL_PREFLIGHT_VALIDATION.SimulationInvalid,
    ),
    blockHash: hash(
      record.blockHash,
      CONTRACT_CALL_PREFLIGHT_VALIDATION.SimulationInvalid,
    ),
    parentHash: hash(
      record.parentHash,
      CONTRACT_CALL_PREFLIGHT_VALIDATION.SimulationInvalid,
    ),
    gasUsed: readQuantity(
      record.gasUsed,
      CONTRACT_CALL_PREFLIGHT_VALIDATION.SimulationInvalid,
    ),
    callCount: record.callCount,
    succeeded: record.succeeded,
  });
  if (
    value.block.number === MAX_UINT64 ||
    result.blockNumber !== value.block.number + 1n ||
    result.parentHash !== value.block.hash ||
    result.gasUsed === 0n ||
    result.gasUsed > value.gas.limit ||
    result.callCount !== 1 ||
    result.succeeded !== true
  )
    fail(CONTRACT_CALL_PREFLIGHT_VALIDATION.SimulationInvalid);
  return result as ContractCallPreflight["evidence"]["simulation"];
}

function evidenceFingerprint(
  preparation: string,
  simulation: ContractCallPreflight["evidence"]["simulation"],
  evaluatedAtMs: number,
  orderedRisks: readonly ContractCallPreflightRisk[],
): `0x${string}` {
  return framedFingerprint([
    CONTRACT_CALL_EVIDENCE_FINGERPRINT_DOMAIN,
    preparation,
    ...("method" in simulation
      ? [simulation.method, simulation.returnDataHash]
      : [
          simulation.blockNumber.toString(),
          simulation.blockHash,
          simulation.parentHash,
          simulation.gasUsed.toString(),
          simulation.callCount.toString(),
          simulation.succeeded ? "1" : "0",
        ]),
    evaluatedAtMs.toString(),
    orderedRisks.length.toString(),
    ...orderedRisks,
  ]);
}

function buildFinal(
  value: Canonical,
  simulation: ContractCallPreflight["evidence"]["simulation"],
  evaluatedAtMs: number,
): ContractCallPreflight {
  const orderedRisks = risks(value);
  return deepFreeze({
    phase: "contract-call-preflight-evidence" as const,
    profile: CONTRACT_CALL_PREFLIGHT_PROFILE,
    confirmable: false as const,
    intent: value.intent,
    signer: value.signer,
    chain: value.chain,
    call: value.call,
    evidence: {
      configFingerprint: value.source.configFingerprint,
      additionalFeeSemantics: value.source.additionalFeeSemantics,
      ...(value.additionalFee ? { additionalFee: value.additionalFee } : {}),
      ...(value.feeEdit ? { feeEdit: value.feeEdit } : {}),
      ...(value.source.requestedGasLimit !== undefined && {
        requestedGasLimit: value.source.requestedGasLimit,
      }),
      block: value.block,
      balances: value.balances,
      nonces: value.nonces,
      code: {
        sender: {
          hash: value.code.sender.hash,
          classification: value.code.sender.classification,
        },
        target: {
          code: value.code.target.raw as `0x${string}`,
          hash: value.code.target.hash,
          classification: value.code.target.classification,
        },
      },
      simulation,
      observedAtMs: value.source.observedAtMs,
      evaluatedAtMs,
      expiresAtMs: value.source.expiresAtMs,
    },
    gas: value.gas,
    fee: value.fee,
    maximumFee: value.maximumFee,
    maximumCost: value.maximumCost,
    remainingBalance: value.remainingBalance,
    unsignedTransaction: value.unsignedTransaction,
    risks: orderedRisks,
    fingerprint: evidenceFingerprint(
      preparationFingerprint(value),
      simulation,
      evaluatedAtMs,
      orderedRisks,
    ),
  });
}

export function createContractCallPreflight(
  input: unknown,
): ContractCallPreflight {
  const record = exactRecord(
    input,
    ["prepared", "simulation", "evaluatedAtMs"],
    CONTRACT_CALL_PREFLIGHT_VALIDATION.InvalidShape,
  );
  const value = exactPrepared(record.prepared);
  if (
    !Number.isSafeInteger(record.evaluatedAtMs) ||
    (record.evaluatedAtMs as number) < value.source.observedAtMs ||
    (record.evaluatedAtMs as number) >= value.source.expiresAtMs ||
    (record.evaluatedAtMs as number) > MAX_DATE_MS
  )
    fail(CONTRACT_CALL_PREFLIGHT_VALIDATION.ExpiryInvalid);
  return buildFinal(
    value,
    simulationProof(record.simulation, value),
    record.evaluatedAtMs as number,
  );
}

function exactRisks(input: unknown): readonly ContractCallPreflightRisk[] {
  try {
    if (
      !Array.isArray(input) ||
      Object.getPrototypeOf(input) !== Array.prototype
    )
      fail(CONTRACT_CALL_PREFLIGHT_VALIDATION.InvalidShape);
    const length = Object.getOwnPropertyDescriptor(input, "length");
    if (
      !length ||
      !("value" in length) ||
      length.enumerable ||
      !Number.isSafeInteger(length.value) ||
      length.value < 0 ||
      length.value > 5
    )
      fail(CONTRACT_CALL_PREFLIGHT_VALIDATION.InvalidShape);
    const keys = Reflect.ownKeys(input);
    if (keys.length !== length.value + 1)
      fail(CONTRACT_CALL_PREFLIGHT_VALIDATION.InvalidShape);
    const output: ContractCallPreflightRisk[] = [];
    for (let index = 0; index < length.value; index += 1) {
      const descriptor = Object.getOwnPropertyDescriptor(input, String(index));
      if (!descriptor?.enumerable || !("value" in descriptor))
        fail(CONTRACT_CALL_PREFLIGHT_VALIDATION.InvalidShape);
      output.push(descriptor.value as ContractCallPreflightRisk);
    }
    return Object.freeze(output);
  } catch {
    fail(CONTRACT_CALL_PREFLIGHT_VALIDATION.InvalidShape);
  }
}

function additionalFeeSourceFromEvidence(candidate: unknown): unknown {
  let kind: unknown;
  try {
    kind =
      candidate && typeof candidate === "object"
        ? Object.getOwnPropertyDescriptor(candidate, "kind")?.value
        : undefined;
  } catch {
    fail(CONTRACT_CALL_PREFLIGHT_VALIDATION.InvalidShape);
  }
  const record = exactRecord(
    candidate,
    kind === "none"
      ? ["kind", "l1Fee"]
      : [
          "kind",
          "l1Fee",
          "oracle",
          "unsignedTransaction",
          ...(hasOperatorFee(candidate) ? ["operatorFee"] : []),
        ],
    CONTRACT_CALL_PREFLIGHT_VALIDATION.InvalidShape,
  );
  if (record.kind === "none" && record.l1Fee === 0n) {
    return { kind: "none", l1Fee: "0x0" };
  }
  if (
    record.kind === "op-stack-l1-fee" &&
    typeof record.l1Fee === "bigint" &&
    record.l1Fee >= 0n &&
    (!hasOperatorFee(record) ||
      (typeof record.operatorFee === "bigint" && record.operatorFee >= 0n))
  ) {
    return {
      kind: "op-stack-l1-fee",
      ...encodeOpStackFeeAmounts(
        {
          l1Fee: record.l1Fee,
          operatorFee: record.operatorFee as bigint | undefined,
        },
        (value) => `0x${value.toString(16)}`,
      ),
      oracle: record.oracle,
      unsignedTransaction: record.unsignedTransaction,
    };
  }
  fail(CONTRACT_CALL_PREFLIGHT_VALIDATION.InvalidShape);
}

/**
 * Strictly snapshot, recompute, and newly own final evidence. This is only a
 * structural/corruption boundary: it does not check current time, signer
 * admission, chain configuration, or grant signing authority. A signing
 * boundary must independently rerun every live authority check.
 */
export function revalidateContractCallPreflight(
  input: unknown,
): ContractCallPreflight {
  const root = exactRecord(
    input,
    [
      "phase",
      "profile",
      "confirmable",
      "intent",
      "signer",
      "chain",
      "call",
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
    CONTRACT_CALL_PREFLIGHT_VALIDATION.InvalidShape,
  );
  if (
    root.phase !== "contract-call-preflight-evidence" ||
    root.profile !== CONTRACT_CALL_PREFLIGHT_PROFILE ||
    root.confirmable !== false
  )
    fail(CONTRACT_CALL_PREFLIGHT_VALIDATION.InvalidShape);
  let hasAdditionalFee = false;
  let hasFeeEdit = false;
  let hasRequestedGasLimit = false;
  try {
    hasAdditionalFee =
      root.evidence !== null &&
      typeof root.evidence === "object" &&
      !Array.isArray(root.evidence) &&
      Object.hasOwn(root.evidence, "additionalFee");
    hasFeeEdit =
      root.evidence !== null &&
      typeof root.evidence === "object" &&
      !Array.isArray(root.evidence) &&
      Object.hasOwn(root.evidence, "feeEdit");
    hasRequestedGasLimit =
      root.evidence !== null &&
      typeof root.evidence === "object" &&
      !Array.isArray(root.evidence) &&
      Object.hasOwn(root.evidence, "requestedGasLimit");
  } catch {
    fail(CONTRACT_CALL_PREFLIGHT_VALIDATION.InvalidShape);
  }
  const evidence = exactRecord(
    root.evidence,
    [
      "configFingerprint",
      "additionalFeeSemantics",
      ...(hasAdditionalFee ? ["additionalFee"] : []),
      ...(hasFeeEdit ? ["feeEdit"] : []),
      ...(hasRequestedGasLimit ? ["requestedGasLimit"] : []),
      "block",
      "balances",
      "nonces",
      "code",
      "simulation",
      "observedAtMs",
      "evaluatedAtMs",
      "expiresAtMs",
    ],
    CONTRACT_CALL_PREFLIGHT_VALIDATION.InvalidShape,
  );
  const block = exactRecord(
    evidence.block,
    ["number", "hash", "gasLimit"],
    CONTRACT_CALL_PREFLIGHT_VALIDATION.BlockInvalid,
  );
  const balances = exactRecord(
    evidence.balances,
    ["anchored", "pending"],
    CONTRACT_CALL_PREFLIGHT_VALIDATION.BalanceInvalid,
  );
  const nonces = exactRecord(
    evidence.nonces,
    ["anchored", "pending"],
    CONTRACT_CALL_PREFLIGHT_VALIDATION.NonceInvalid,
  );
  const code = exactRecord(
    evidence.code,
    ["sender", "target"],
    CONTRACT_CALL_PREFLIGHT_VALIDATION.CallInvalid,
  );
  const senderCode = exactRecord(
    code.sender,
    ["hash", "classification"],
    CONTRACT_CALL_PREFLIGHT_VALIDATION.SenderCodePresent,
  );
  const targetCode = exactRecord(
    code.target,
    ["code", "hash", "classification"],
    CONTRACT_CALL_PREFLIGHT_VALIDATION.TargetCodeMissing,
  );
  const gas = exactRecord(
    root.gas,
    ["estimated", "limit"],
    CONTRACT_CALL_PREFLIGHT_VALIDATION.GasInvalid,
  );
  const fee = exactRecord(
    root.fee,
    [
      "kind",
      "nextBaseFeePerGas",
      "maxBaseFeePerGas",
      "maxPriorityFeePerGas",
      "maxFeePerGas",
    ],
    CONTRACT_CALL_PREFLIGHT_VALIDATION.FeeInvalid,
  );
  const intent = exactRecord(
    root.intent,
    ["identity", "fingerprint", "expiresAtMs", "account", "chainId", "call"],
    CONTRACT_CALL_PREFLIGHT_VALIDATION.IntentInvalid,
  );
  const intentCall = exactRecord(
    intent.call,
    ["to", "value", "data"],
    CONTRACT_CALL_PREFLIGHT_VALIDATION.IntentInvalid,
  );
  const signer = exactRecord(
    root.signer,
    ["id", "type", "address", "vaultId", "derivationPath"],
    CONTRACT_CALL_PREFLIGHT_VALIDATION.SignerInvalid,
  );
  const chain = exactRecord(
    root.chain,
    signingChainKeys(root.chain),
    CONTRACT_CALL_PREFLIGHT_VALIDATION.UnsupportedChain,
  );
  const currency = exactRecord(
    chain.currency,
    ["symbol", "decimals"],
    CONTRACT_CALL_PREFLIGHT_VALIDATION.UnsupportedChain,
  );
  const call = exactRecord(
    root.call,
    ["to", "value", "data"],
    CONTRACT_CALL_PREFLIGHT_VALIDATION.CallInvalid,
  );
  const source = {
    intent: {
      identity: intent.identity,
      fingerprint: intent.fingerprint,
      expiresAtMs: intent.expiresAtMs,
      account: intent.account,
      chainId: intent.chainId,
      call: { ...intentCall },
    },
    signer: { ...signer },
    chain: {
      id: chain.id,
      name: chain.name,
      testnet: chain.testnet,
      ...(Object.hasOwn(chain, "signingProfileHash")
        ? { signingProfileHash: chain.signingProfileHash }
        : {}),
      currency: { ...currency },
    },
    call: { ...call },
    configFingerprint: evidence.configFingerprint,
    additionalFeeSemantics: evidence.additionalFeeSemantics,
    ...(hasAdditionalFee
      ? {
          additionalFee: additionalFeeSourceFromEvidence(
            evidence.additionalFee,
          ),
        }
      : {}),
    ...(hasFeeEdit
      ? { feePolicy: "user-override" as const, feeEdit: evidence.feeEdit }
      : {}),
    anchoredBlock: {
      number: `0x${finalUint64(block.number, CONTRACT_CALL_PREFLIGHT_VALIDATION.BlockInvalid).toString(16)}`,
      hash: block.hash,
      gasLimit: `0x${finalUint64(block.gasLimit, CONTRACT_CALL_PREFLIGHT_VALIDATION.BlockInvalid).toString(16)}`,
    },
    balances: {
      anchored: `0x${uint256Bigint(balances.anchored, CONTRACT_CALL_PREFLIGHT_VALIDATION.BalanceInvalid).toString(16)}`,
      pending: `0x${uint256Bigint(balances.pending, CONTRACT_CALL_PREFLIGHT_VALIDATION.BalanceInvalid).toString(16)}`,
    },
    nonces: {
      anchored: `0x${finalUint64(nonces.anchored, CONTRACT_CALL_PREFLIGHT_VALIDATION.NonceInvalid).toString(16)}`,
      pending: `0x${finalUint64(nonces.pending, CONTRACT_CALL_PREFLIGHT_VALIDATION.NonceInvalid).toString(16)}`,
    },
    code: { sender: "0x", target: targetCode.code },
    gasEstimate: `0x${finalUint64(gas.estimated, CONTRACT_CALL_PREFLIGHT_VALIDATION.GasInvalid).toString(16)}`,
    ...(hasRequestedGasLimit && {
      requestedGasLimit: evidence.requestedGasLimit,
    }),
    fee: {
      kind: "eip1559",
      nextBaseFeePerGas: `0x${uint256Bigint(fee.nextBaseFeePerGas, CONTRACT_CALL_PREFLIGHT_VALIDATION.FeeInvalid).toString(16)}`,
      maxPriorityFeePerGas: `0x${uint256Bigint(fee.maxPriorityFeePerGas, CONTRACT_CALL_PREFLIGHT_VALIDATION.FeeInvalid).toString(16)}`,
      maxFeePerGas: `0x${uint256Bigint(fee.maxFeePerGas, CONTRACT_CALL_PREFLIGHT_VALIDATION.FeeInvalid).toString(16)}`,
    },
    observedAtMs: evidence.observedAtMs,
    expiresAtMs: evidence.expiresAtMs,
  };
  const value = canonicalPreparation(source);
  if (
    senderCode.hash !== value.code.sender.hash ||
    senderCode.classification !== "no-code"
  )
    fail(CONTRACT_CALL_PREFLIGHT_VALIDATION.SenderCodePresent);
  if (
    targetCode.hash !== value.code.target.hash ||
    targetCode.classification !== value.code.target.classification
  )
    fail(CONTRACT_CALL_PREFLIGHT_VALIDATION.TargetCodeMissing);
  if (
    gas.limit !== value.gas.limit ||
    fee.maxBaseFeePerGas !== value.fee.maxBaseFeePerGas ||
    root.maximumFee !== value.maximumFee ||
    root.maximumCost !== value.maximumCost ||
    root.remainingBalance !== value.remainingBalance
  )
    fail(CONTRACT_CALL_PREFLIGHT_VALIDATION.InvalidShape);
  const tx = exactRecord(
    root.unsignedTransaction,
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
      "serialized",
    ],
    CONTRACT_CALL_PREFLIGHT_VALIDATION.SerializationInvalid,
  );
  emptyArray(
    tx.accessList,
    CONTRACT_CALL_PREFLIGHT_VALIDATION.SerializationInvalid,
  );
  data(
    tx.serialized,
    MAX_CONTRACT_CALL_UNSIGNED_BYTES,
    CONTRACT_CALL_PREFLIGHT_VALIDATION.SerializationInvalid,
  );
  for (const key of [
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
  ] as const)
    if (tx[key] !== value.unsignedTransaction[key])
      fail(CONTRACT_CALL_PREFLIGHT_VALIDATION.SerializationInvalid);
  const simulation = simulationProof(evidence.simulation, value, true);
  if (
    !Number.isSafeInteger(evidence.evaluatedAtMs) ||
    (evidence.evaluatedAtMs as number) < value.source.observedAtMs ||
    (evidence.evaluatedAtMs as number) >= value.source.expiresAtMs
  )
    fail(CONTRACT_CALL_PREFLIGHT_VALIDATION.ExpiryInvalid);
  const expected = buildFinal(
    value,
    simulation,
    evidence.evaluatedAtMs as number,
  );
  const receivedRisks = exactRisks(root.risks);
  if (
    receivedRisks.length !== expected.risks.length ||
    receivedRisks.some((risk, index) => risk !== expected.risks[index]) ||
    hash(root.fingerprint, CONTRACT_CALL_PREFLIGHT_VALIDATION.InvalidShape) !==
      expected.fingerprint
  )
    fail(CONTRACT_CALL_PREFLIGHT_VALIDATION.InvalidShape);
  return expected;
}
