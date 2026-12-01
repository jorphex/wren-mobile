import {
  chainSigningProfile,
  signingChainMetadata,
  signingChainKeys,
  usesOpStackFees,
} from "./chainSigningProfiles";
import { getAddress, keccak256, Transaction } from "ethers";

import { createSecretAccount } from "./account";
import {
  BASE_GAS_PRICE_ORACLE,
  CONTRACT_CALL_PREFLIGHT_PROFILE,
  createContractCallPreflight,
  MAX_CONTRACT_CALL_DATA_BYTES,
  MAX_CONTRACT_CALL_GAS_LIMIT,
  MAX_CONTRACT_CALL_PREFLIGHT_TTL_MS,
  MAX_CONTRACT_CALL_UNSIGNED_BYTES,
  prepareContractCallPreflight,
  revalidateContractCallPreflight,
  type ContractCallExecutionEvidence,
  type ContractCallPreflightChainId,
  type ContractCallPreflight,
} from "./contractCallPreflight";
import { encodeOpStackFeeAmounts, hasOperatorFee } from "./opStackFee";
import type { Eip1559FeeEditPreparation } from "./eip1559FeeEdit";

export const MAX_CONTRACT_CALL_CODE_BYTES = 24_576;

const OPERATION_ID = /^txop:[0-9a-f]{32}$/;
const HASH = /^0x[0-9a-f]{64}$/;
const DATA = /^0x(?:[0-9a-f]{2})*$/;
const DECIMAL = /^(?:0|[1-9][0-9]*)$/;
const IDENTITY = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/;
const MAX_UINT256 = (1n << 256n) - 1n;
const MAX_UINT64 = (1n << 64n) - 1n;
const MAX_SAFE_NONCE = BigInt(Number.MAX_SAFE_INTEGER);
const MAX_DATE_MS = 8_640_000_000_000_000;
const MAX_FEE_PER_GAS = 9_999_000_000_000n;
const SECP256K1_HALF_ORDER =
  0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0n;
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

export const CONTRACT_CALL_EXECUTION_VALIDATION = Object.freeze({
  InvalidPreflight: "invalid-preflight",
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

export type ContractCallExecutionErrorCode =
  (typeof CONTRACT_CALL_EXECUTION_VALIDATION)[keyof typeof CONTRACT_CALL_EXECUTION_VALIDATION];

export class ContractCallExecutionError extends Error {
  constructor(readonly code: ContractCallExecutionErrorCode) {
    super(code);
    this.name = "ContractCallExecutionError";
  }
}

export interface ContractCallSigningRequest {
  readonly kind: "contractCall";
  readonly phase: "contract-call-signing-request";
  readonly profile: typeof CONTRACT_CALL_PREFLIGHT_PROFILE;
  readonly confirmable: false;
  readonly operationId: `txop:${string}`;
  readonly intent: Readonly<{
    identity: string;
    fingerprint: `0x${string}`;
    expiresAtMs: number;
    account: string;
    chainId: ContractCallPreflightChainId;
    call: Readonly<{ to: string | null; value: string; data: `0x${string}` }>;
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
  readonly transaction: Readonly<{
    type: "eip1559";
    chainId: string;
    nonce: string;
    to: string | null;
    value: string;
    gasLimit: string;
    maxFeePerGas: string;
    maxPriorityFeePerGas: string;
    data: `0x${string}`;
    accessList: readonly [];
    unsignedSerialized: `0x02${string}`;
  }>;
  readonly reviewEvidence: Readonly<{
    anchor: Readonly<{ number: string; hash: `0x${string}`; gasLimit: string }>;
    balances: Readonly<{ anchored: string; pending: string }>;
    nonces: Readonly<{ anchored: string; pending: string }>;
    gasEstimated: string;
    requestedGasLimit?: string;
    nextBaseFeePerGas: string;
    code: Readonly<{ sender: "0x"; target: `0x${string}` }>;
    simulation: ContractCallExecutionEvidence<string>;
    /** Omitted for ordinary generic contract calls. */
    additionalFee?: Readonly<
      | { kind: "none"; l1Fee: "0" }
      | {
          kind: "op-stack-l1-fee";
          l1Fee: string;
          operatorFee?: string;
          oracle: typeof BASE_GAS_PRICE_ORACLE;
          unsignedTransaction: `0x02${string}`;
        }
    >;
    /** Exact user-fee preparation; omitted from automatic-fee requests. */
    feeEdit?: Eip1559FeeEditPreparation;
  }>;
  readonly preflightFingerprint: `0x${string}`;
  readonly configFingerprint: `0x${string}`;
  readonly observedAtMs: number;
  readonly evaluatedAtMs: number;
  readonly evidenceExpiresAtMs: number;
  readonly createdAtMs: number;
}

export type ContractCallSigningAuthorization =
  | Readonly<{
      outcome: "signed";
      phase: "signed-contract-call-evidence";
      profile: typeof CONTRACT_CALL_PREFLIGHT_PROFILE;
      broadcastable: false;
      operationId: `txop:${string}`;
      identity: `txop:${string}`;
      rawTransaction: `0x02${string}`;
      transactionHash: `0x${string}`;
      preflightFingerprint: `0x${string}`;
      intentFingerprint: `0x${string}`;
      evidenceExpiresAtMs: number;
    }>
  | Readonly<{
      outcome: "rejected" | "expired" | "interrupted";
      identity: `txop:${string}`;
    }>;

type ExactRecord = Record<string, unknown>;

function fail(code: ContractCallExecutionErrorCode): never {
  throw new ContractCallExecutionError(code);
}

function exactRecord(
  candidate: unknown,
  keys: readonly string[],
  code: ContractCallExecutionErrorCode,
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
    const output = Object.create(null) as ExactRecord;
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(candidate, key);
      if (!descriptor?.enumerable || !("value" in descriptor)) fail(code);
      output[key] = descriptor.value;
    }
    return output;
  } catch {
    fail(code);
  }
}

function ownDataValue(
  candidate: unknown,
  key: string,
  code: ContractCallExecutionErrorCode,
): unknown {
  try {
    const descriptor =
      candidate && typeof candidate === "object"
        ? Object.getOwnPropertyDescriptor(candidate, key)
        : undefined;
    if (!descriptor?.enumerable || !("value" in descriptor)) fail(code);
    return descriptor.value;
  } catch {
    fail(code);
  }
}

function emptyArray(candidate: unknown): readonly [] {
  try {
    if (
      !Array.isArray(candidate) ||
      Object.getPrototypeOf(candidate) !== Array.prototype
    )
      fail(CONTRACT_CALL_EXECUTION_VALIDATION.InvalidRequest);
    const length = Object.getOwnPropertyDescriptor(candidate, "length");
    if (
      !length ||
      length.enumerable ||
      !("value" in length) ||
      length.value !== 0
    )
      fail(CONTRACT_CALL_EXECUTION_VALIDATION.InvalidRequest);
    const keys = Reflect.ownKeys(candidate);
    if (keys.length !== 1 || keys[0] !== "length")
      fail(CONTRACT_CALL_EXECUTION_VALIDATION.InvalidRequest);
    return Object.freeze([]) as readonly [];
  } catch {
    fail(CONTRACT_CALL_EXECUTION_VALIDATION.InvalidRequest);
  }
}

function freezeDeep<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>))
      freezeDeep(child);
  }
  return value;
}

function hash(candidate: unknown): `0x${string}` {
  if (
    typeof candidate !== "string" ||
    candidate.length !== 66 ||
    !HASH.test(candidate)
  )
    fail(CONTRACT_CALL_EXECUTION_VALIDATION.InvalidRequest);
  return candidate as `0x${string}`;
}

function time(candidate: unknown): number {
  if (
    !Number.isSafeInteger(candidate) ||
    (candidate as number) < 0 ||
    (candidate as number) > MAX_DATE_MS
  )
    fail(CONTRACT_CALL_EXECUTION_VALIDATION.InvalidRequest);
  return candidate as number;
}

function decimal(
  candidate: unknown,
  maximumDigits: number,
  maximum: bigint,
): { readonly text: string; readonly value: bigint } {
  if (
    typeof candidate !== "string" ||
    candidate.length < 1 ||
    candidate.length > maximumDigits ||
    !DECIMAL.test(candidate)
  )
    fail(CONTRACT_CALL_EXECUTION_VALIDATION.InvalidRequest);
  try {
    const value = BigInt(candidate);
    if (value > maximum)
      fail(CONTRACT_CALL_EXECUTION_VALIDATION.InvalidRequest);
    return Object.freeze({ text: candidate, value });
  } catch (error) {
    if (error instanceof ContractCallExecutionError) throw error;
    fail(CONTRACT_CALL_EXECUTION_VALIDATION.InvalidRequest);
  }
}

function simulationEvidence(
  input: unknown,
): ContractCallExecutionEvidence<string> {
  const invalid = CONTRACT_CALL_EXECUTION_VALIDATION.InvalidRequest;
  if (
    input !== null &&
    typeof input === "object" &&
    Object.hasOwn(input, "method")
  ) {
    const proof = exactRecord(input, ["method", "returnDataHash"], invalid);
    if (proof.method !== "eth_call") fail(invalid);
    return { method: "eth_call", returnDataHash: hash(proof.returnDataHash) };
  }
  const proof = exactRecord(
    input,
    [
      "blockNumber",
      "blockHash",
      "parentHash",
      "gasUsed",
      "callCount",
      "succeeded",
    ],
    invalid,
  );
  if (proof.callCount !== 1 || proof.succeeded !== true) fail(invalid);
  return {
    blockNumber: decimal(proof.blockNumber, 20, MAX_UINT64).text,
    blockHash: hash(proof.blockHash),
    parentHash: hash(proof.parentHash),
    gasUsed: decimal(proof.gasUsed, 20, MAX_UINT64).text,
    callCount: 1,
    succeeded: true,
  };
}

function data(
  candidate: unknown,
  maximumBytes: number,
  allowEmpty: boolean,
): `0x${string}` {
  if (
    typeof candidate !== "string" ||
    candidate.length > maximumBytes * 2 + 2 ||
    !DATA.test(candidate) ||
    (!allowEmpty && candidate === "0x")
  )
    fail(CONTRACT_CALL_EXECUTION_VALIDATION.InvalidRequest);
  return candidate as `0x${string}`;
}

function address(candidate: unknown): string {
  if (
    typeof candidate !== "string" ||
    candidate.length !== 42 ||
    !/^0x[0-9a-fA-F]{40}$/.test(candidate)
  )
    fail(CONTRACT_CALL_EXECUTION_VALIDATION.InvalidRequest);
  try {
    const canonical = getAddress(candidate);
    if (canonical !== candidate || canonical === ZERO_ADDRESS)
      fail(CONTRACT_CALL_EXECUTION_VALIDATION.InvalidRequest);
    return canonical;
  } catch (error) {
    if (error instanceof ContractCallExecutionError) throw error;
    fail(CONTRACT_CALL_EXECUTION_VALIDATION.InvalidRequest);
  }
}

function canonicalChain(
  candidate: unknown,
): ContractCallSigningRequest["chain"] {
  const record = exactRecord(
    candidate,
    signingChainKeys(candidate),
    CONTRACT_CALL_EXECUTION_VALIDATION.InvalidRequest,
  );
  const currency = exactRecord(
    record.currency,
    ["symbol", "decimals"],
    CONTRACT_CALL_EXECUTION_VALIDATION.InvalidRequest,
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
  return chain ?? fail(CONTRACT_CALL_EXECUTION_VALIDATION.InvalidRequest);
}

type CanonicalReviewAdditionalFee =
  | Readonly<{ kind: "none"; l1Fee: bigint }>
  | Readonly<{
      kind: "op-stack-l1-fee";
      l1Fee: bigint;
      operatorFee?: bigint;
      oracle: typeof BASE_GAS_PRICE_ORACLE;
      unsignedTransaction: `0x02${string}`;
    }>;

function canonicalReviewAdditionalFee(
  candidate: unknown,
  chainId: ContractCallPreflightChainId,
  unsignedTransaction: `0x02${string}`,
): CanonicalReviewAdditionalFee | null {
  if (candidate === undefined) {
    if (
      usesOpStackFees(chainId) ||
      (!chainSigningProfile(chainId, "contract-call") &&
        !chainSigningProfile(chainId, "erc20-transfer"))
    )
      fail(CONTRACT_CALL_EXECUTION_VALIDATION.InvalidRequest);
    return null;
  }
  let kind: unknown;
  try {
    kind =
      candidate && typeof candidate === "object"
        ? Object.getOwnPropertyDescriptor(candidate, "kind")?.value
        : undefined;
  } catch {
    fail(CONTRACT_CALL_EXECUTION_VALIDATION.InvalidRequest);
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
    CONTRACT_CALL_EXECUTION_VALIDATION.InvalidRequest,
  );
  if (record.kind === "none") {
    const l1Fee = decimal(record.l1Fee, 78, MAX_UINT256);
    if (l1Fee.value !== 0n || usesOpStackFees(chainId))
      fail(CONTRACT_CALL_EXECUTION_VALIDATION.InvalidRequest);
    return Object.freeze({ kind: "none", l1Fee: 0n });
  }
  if (
    record.kind !== "op-stack-l1-fee" ||
    !usesOpStackFees(chainId) ||
    record.oracle !== BASE_GAS_PRICE_ORACLE
  ) {
    fail(CONTRACT_CALL_EXECUTION_VALIDATION.InvalidRequest);
  }
  const l1Fee = decimal(record.l1Fee, 78, MAX_UINT256);
  const serialized = data(
    record.unsignedTransaction,
    MAX_CONTRACT_CALL_UNSIGNED_BYTES,
    false,
  );
  if (!serialized.startsWith("0x02") || serialized !== unsignedTransaction)
    fail(CONTRACT_CALL_EXECUTION_VALIDATION.InvalidRequest);
  return Object.freeze({
    kind: "op-stack-l1-fee",
    l1Fee: l1Fee.value,
    ...(hasOperatorFee(record)
      ? { operatorFee: decimal(record.operatorFee, 78, MAX_UINT256).value }
      : {}),
    oracle: BASE_GAS_PRICE_ORACLE,
    unsignedTransaction: serialized as `0x02${string}`,
  });
}

function canonicalRequest(candidate: unknown): ContractCallSigningRequest {
  const root = exactRecord(
    candidate,
    [
      "kind",
      "phase",
      "profile",
      "confirmable",
      "operationId",
      "intent",
      "signer",
      "chain",
      "transaction",
      "reviewEvidence",
      "preflightFingerprint",
      "configFingerprint",
      "observedAtMs",
      "evaluatedAtMs",
      "evidenceExpiresAtMs",
      "createdAtMs",
    ],
    CONTRACT_CALL_EXECUTION_VALIDATION.InvalidRequest,
  );
  if (
    root.kind !== "contractCall" ||
    root.phase !== "contract-call-signing-request" ||
    root.profile !== CONTRACT_CALL_PREFLIGHT_PROFILE ||
    root.confirmable !== false ||
    typeof root.operationId !== "string" ||
    root.operationId.length !== 37 ||
    !OPERATION_ID.test(root.operationId)
  )
    fail(CONTRACT_CALL_EXECUTION_VALIDATION.InvalidRequest);

  const intent = exactRecord(
    root.intent,
    ["identity", "fingerprint", "expiresAtMs", "account", "chainId", "call"],
    CONTRACT_CALL_EXECUTION_VALIDATION.InvalidRequest,
  );
  const intentCall = exactRecord(
    intent.call,
    ["to", "value", "data"],
    CONTRACT_CALL_EXECUTION_VALIDATION.InvalidRequest,
  );
  if (
    typeof intent.identity !== "string" ||
    intent.identity.length > 256 ||
    !IDENTITY.test(intent.identity)
  )
    fail(CONTRACT_CALL_EXECUTION_VALIDATION.InvalidRequest);
  const intentFingerprint = hash(intent.fingerprint);
  const intentExpiresAtMs = time(intent.expiresAtMs);
  const intentAccount = address(intent.account);
  const intentChain = chainSigningProfile(intent.chainId);
  if (!intentChain) fail(CONTRACT_CALL_EXECUTION_VALIDATION.InvalidRequest);
  const intentTo = intentCall.to === null ? null : address(intentCall.to);
  const intentValue = decimal(intentCall.value, 78, MAX_UINT256);
  const intentData = data(intentCall.data, MAX_CONTRACT_CALL_DATA_BYTES, true);

  const signerRecord = exactRecord(
    root.signer,
    ["id", "type", "address", "vaultId", "derivationPath"],
    CONTRACT_CALL_EXECUTION_VALIDATION.InvalidRequest,
  );
  if (
    typeof signerRecord.id !== "string" ||
    (signerRecord.type !== "seed" && signerRecord.type !== "private-key") ||
    typeof signerRecord.address !== "string" ||
    typeof signerRecord.vaultId !== "string" ||
    (signerRecord.derivationPath !== null &&
      typeof signerRecord.derivationPath !== "string")
  )
    fail(CONTRACT_CALL_EXECUTION_VALIDATION.InvalidRequest);
  if (
    signerRecord.id.length !== 81 ||
    signerRecord.address.length !== 42 ||
    signerRecord.vaultId.length !== 32 ||
    (typeof signerRecord.derivationPath === "string" &&
      signerRecord.derivationPath.length > 128)
  )
    fail(CONTRACT_CALL_EXECUTION_VALIDATION.InvalidRequest);
  let signer: ReturnType<typeof createSecretAccount>;
  try {
    signer = createSecretAccount({
      type: signerRecord.type as "seed" | "private-key",
      address: signerRecord.address as string,
      vaultId: signerRecord.vaultId as string,
      derivationPath: signerRecord.derivationPath as string | null,
    });
  } catch {
    fail(CONTRACT_CALL_EXECUTION_VALIDATION.InvalidRequest);
  }
  if (signerRecord.id !== signer.id || signerRecord.address !== signer.address)
    fail(CONTRACT_CALL_EXECUTION_VALIDATION.InvalidRequest);
  const chain = canonicalChain(root.chain);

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
    CONTRACT_CALL_EXECUTION_VALIDATION.InvalidRequest,
  );
  if (transaction.type !== "eip1559")
    fail(CONTRACT_CALL_EXECUTION_VALIDATION.InvalidRequest);
  const transactionChainId = decimal(transaction.chainId, 78, MAX_UINT256);
  const nonce = decimal(transaction.nonce, 16, MAX_SAFE_NONCE);
  const to = transaction.to === null ? null : address(transaction.to);
  const value = decimal(transaction.value, 78, MAX_UINT256);
  const gasLimit = decimal(
    transaction.gasLimit,
    8,
    MAX_CONTRACT_CALL_GAS_LIMIT,
  );
  const maxFeePerGas = decimal(transaction.maxFeePerGas, 78, MAX_FEE_PER_GAS);
  const maxPriorityFeePerGas = decimal(
    transaction.maxPriorityFeePerGas,
    78,
    MAX_FEE_PER_GAS,
  );
  const callData = data(transaction.data, MAX_CONTRACT_CALL_DATA_BYTES, true);
  const accessList = emptyArray(transaction.accessList);
  const unsignedSerialized = data(
    transaction.unsignedSerialized,
    MAX_CONTRACT_CALL_UNSIGNED_BYTES,
    false,
  );
  if (!unsignedSerialized.startsWith("0x02"))
    fail(CONTRACT_CALL_EXECUTION_VALIDATION.InvalidRequest);

  let hasAdditionalFee = false;
  let hasFeeEdit = false;
  let hasRequestedGasLimit = false;
  try {
    hasAdditionalFee =
      root.reviewEvidence !== null &&
      typeof root.reviewEvidence === "object" &&
      !Array.isArray(root.reviewEvidence) &&
      Object.hasOwn(root.reviewEvidence, "additionalFee");
    hasFeeEdit =
      root.reviewEvidence !== null &&
      typeof root.reviewEvidence === "object" &&
      !Array.isArray(root.reviewEvidence) &&
      Object.hasOwn(root.reviewEvidence, "feeEdit");
    hasRequestedGasLimit =
      root.reviewEvidence !== null &&
      typeof root.reviewEvidence === "object" &&
      !Array.isArray(root.reviewEvidence) &&
      Object.hasOwn(root.reviewEvidence, "requestedGasLimit");
  } catch {
    fail(CONTRACT_CALL_EXECUTION_VALIDATION.InvalidRequest);
  }

  const evidence = exactRecord(
    root.reviewEvidence,
    [
      "anchor",
      "balances",
      "nonces",
      "gasEstimated",
      ...(hasRequestedGasLimit ? ["requestedGasLimit"] : []),
      "nextBaseFeePerGas",
      "code",
      "simulation",
      ...(hasAdditionalFee ? ["additionalFee"] : []),
      ...(hasFeeEdit ? ["feeEdit"] : []),
    ],
    CONTRACT_CALL_EXECUTION_VALIDATION.InvalidRequest,
  );
  const additionalFee = canonicalReviewAdditionalFee(
    hasAdditionalFee ? evidence.additionalFee : undefined,
    chain.id,
    unsignedSerialized as `0x02${string}`,
  );
  const anchor = exactRecord(
    evidence.anchor,
    ["number", "hash", "gasLimit"],
    CONTRACT_CALL_EXECUTION_VALIDATION.InvalidRequest,
  );
  const balances = exactRecord(
    evidence.balances,
    ["anchored", "pending"],
    CONTRACT_CALL_EXECUTION_VALIDATION.InvalidRequest,
  );
  const nonces = exactRecord(
    evidence.nonces,
    ["anchored", "pending"],
    CONTRACT_CALL_EXECUTION_VALIDATION.InvalidRequest,
  );
  const code = exactRecord(
    evidence.code,
    ["sender", "target"],
    CONTRACT_CALL_EXECUTION_VALIDATION.InvalidRequest,
  );
  const simulation = simulationEvidence(evidence.simulation);
  const anchorNumber = decimal(anchor.number, 20, MAX_UINT64);
  const anchorHash = hash(anchor.hash);
  const anchorGasLimit = decimal(anchor.gasLimit, 20, MAX_UINT64);
  const anchoredBalance = decimal(balances.anchored, 78, MAX_UINT256);
  const pendingBalance = decimal(balances.pending, 78, MAX_UINT256);
  const anchoredNonce = decimal(nonces.anchored, 20, MAX_UINT64);
  const pendingNonce = decimal(nonces.pending, 20, MAX_UINT64);
  const gasEstimated = decimal(evidence.gasEstimated, 20, MAX_UINT64);
  const requestedGasLimit = hasRequestedGasLimit
    ? decimal(evidence.requestedGasLimit, 8, MAX_CONTRACT_CALL_GAS_LIMIT)
    : undefined;
  const nextBaseFeePerGas = decimal(
    evidence.nextBaseFeePerGas,
    78,
    MAX_UINT256,
  );
  if (code.sender !== "0x")
    fail(CONTRACT_CALL_EXECUTION_VALIDATION.InvalidRequest);
  const targetCode = data(
    code.target,
    MAX_CONTRACT_CALL_CODE_BYTES,
    to === null,
  );
  const preflightFingerprint = hash(root.preflightFingerprint);
  const configFingerprint = hash(root.configFingerprint);
  const observedAtMs = time(root.observedAtMs);
  const evaluatedAtMs = time(root.evaluatedAtMs);
  const evidenceExpiresAtMs = time(root.evidenceExpiresAtMs);
  const createdAtMs = time(root.createdAtMs);
  if (
    observedAtMs > evaluatedAtMs ||
    evaluatedAtMs > createdAtMs ||
    createdAtMs >= evidenceExpiresAtMs ||
    evidenceExpiresAtMs > intentExpiresAtMs ||
    evidenceExpiresAtMs - observedAtMs > MAX_CONTRACT_CALL_PREFLIGHT_TTL_MS
  )
    fail(CONTRACT_CALL_EXECUTION_VALIDATION.InvalidRequest);

  let rebuilt: ContractCallPreflight;
  try {
    const prepared = prepareContractCallPreflight({
      intent: {
        identity: intent.identity,
        fingerprint: intentFingerprint,
        expiresAtMs: intentExpiresAtMs,
        account: intentAccount,
        chainId: intentChain.id,
        call: { to: intentTo, value: intentValue.value, data: intentData },
      },
      signer: {
        id: signer.id,
        type: signer.type,
        address: signer.address,
        vaultId: signer.vaultId,
        derivationPath: signer.derivationPath,
      },
      chain,
      call: { to, value: value.value, data: callData },
      configFingerprint,
      additionalFeeSemantics: additionalFee?.kind ?? "none",
      ...(additionalFee
        ? {
            additionalFee:
              additionalFee.kind === "none"
                ? { kind: "none", l1Fee: "0x0" }
                : {
                    kind: "op-stack-l1-fee",
                    ...encodeOpStackFeeAmounts(
                      additionalFee,
                      (value) => `0x${value.toString(16)}`,
                    ),
                    oracle: additionalFee.oracle,
                    unsignedTransaction: additionalFee.unsignedTransaction,
                  },
          }
        : {}),
      ...(hasFeeEdit
        ? { feePolicy: "user-override" as const, feeEdit: evidence.feeEdit }
        : {}),
      anchoredBlock: {
        number: `0x${anchorNumber.value.toString(16)}`,
        hash: anchorHash,
        gasLimit: `0x${anchorGasLimit.value.toString(16)}`,
      },
      balances: {
        anchored: `0x${anchoredBalance.value.toString(16)}`,
        pending: `0x${pendingBalance.value.toString(16)}`,
      },
      nonces: {
        anchored: `0x${anchoredNonce.value.toString(16)}`,
        pending: `0x${pendingNonce.value.toString(16)}`,
      },
      code: { sender: "0x", target: targetCode },
      gasEstimate: `0x${gasEstimated.value.toString(16)}`,
      ...(requestedGasLimit && { requestedGasLimit: requestedGasLimit.value }),
      fee: {
        kind: "eip1559",
        nextBaseFeePerGas: `0x${nextBaseFeePerGas.value.toString(16)}`,
        maxPriorityFeePerGas: `0x${maxPriorityFeePerGas.value.toString(16)}`,
        maxFeePerGas: `0x${maxFeePerGas.value.toString(16)}`,
      },
      observedAtMs,
      expiresAtMs: evidenceExpiresAtMs,
    });
    rebuilt = createContractCallPreflight({
      prepared,
      simulation:
        "method" in simulation
          ? simulation
          : {
              ...simulation,
              blockNumber: `0x${BigInt(simulation.blockNumber).toString(16)}`,
              gasUsed: `0x${BigInt(simulation.gasUsed).toString(16)}`,
            },
      evaluatedAtMs,
    });
  } catch {
    fail(CONTRACT_CALL_EXECUTION_VALIDATION.InvalidRequest);
  }

  if (
    rebuilt.fingerprint !== preflightFingerprint ||
    rebuilt.intent.account !== intentAccount ||
    rebuilt.intent.chainId !== intent.chainId ||
    rebuilt.signer.id !== signer.id ||
    rebuilt.chain.id !== chain.id ||
    rebuilt.unsignedTransaction.chainId.toString() !==
      transactionChainId.text ||
    rebuilt.unsignedTransaction.nonce.toString() !== nonce.text ||
    rebuilt.unsignedTransaction.to !== to ||
    rebuilt.unsignedTransaction.value.toString() !== value.text ||
    rebuilt.unsignedTransaction.gasLimit.toString() !== gasLimit.text ||
    rebuilt.unsignedTransaction.maxFeePerGas.toString() !== maxFeePerGas.text ||
    rebuilt.unsignedTransaction.maxPriorityFeePerGas.toString() !==
      maxPriorityFeePerGas.text ||
    rebuilt.unsignedTransaction.data !== callData ||
    rebuilt.unsignedTransaction.serialized !== unsignedSerialized
  )
    fail(CONTRACT_CALL_EXECUTION_VALIDATION.InvalidRequest);

  return freezeDeep({
    kind: "contractCall" as const,
    phase: "contract-call-signing-request" as const,
    profile: CONTRACT_CALL_PREFLIGHT_PROFILE,
    confirmable: false as const,
    operationId: root.operationId as `txop:${string}`,
    intent: {
      identity: intent.identity,
      fingerprint: intentFingerprint,
      expiresAtMs: intentExpiresAtMs,
      account: intentAccount,
      chainId: intentChain.id,
      call: { to: intentTo, value: intentValue.text, data: intentData },
    },
    signer: {
      id: signer.id,
      type: signer.type,
      address: signer.address,
      vaultId: signer.vaultId,
      derivationPath: signer.derivationPath,
    },
    chain,
    transaction: {
      type: "eip1559" as const,
      chainId: transactionChainId.text,
      nonce: nonce.text,
      to,
      value: value.text,
      gasLimit: gasLimit.text,
      maxFeePerGas: maxFeePerGas.text,
      maxPriorityFeePerGas: maxPriorityFeePerGas.text,
      data: callData,
      accessList,
      unsignedSerialized: unsignedSerialized as `0x02${string}`,
    },
    reviewEvidence: {
      anchor: {
        number: anchorNumber.text,
        hash: anchorHash,
        gasLimit: anchorGasLimit.text,
      },
      balances: {
        anchored: anchoredBalance.text,
        pending: pendingBalance.text,
      },
      nonces: { anchored: anchoredNonce.text, pending: pendingNonce.text },
      gasEstimated: gasEstimated.text,
      ...(requestedGasLimit && { requestedGasLimit: requestedGasLimit.text }),
      nextBaseFeePerGas: nextBaseFeePerGas.text,
      code: { sender: "0x" as const, target: targetCode },
      simulation,
      ...(additionalFee
        ? {
            additionalFee:
              additionalFee.kind === "none"
                ? { kind: "none" as const, l1Fee: "0" as const }
                : {
                    kind: "op-stack-l1-fee" as const,
                    ...encodeOpStackFeeAmounts(additionalFee, (value) =>
                      value.toString(),
                    ),
                    oracle: additionalFee.oracle,
                    unsignedTransaction: additionalFee.unsignedTransaction,
                  },
          }
        : {}),
      ...(hasFeeEdit
        ? { feeEdit: evidence.feeEdit as Eip1559FeeEditPreparation }
        : {}),
    },
    preflightFingerprint,
    configFingerprint,
    observedAtMs,
    evaluatedAtMs,
    evidenceExpiresAtMs,
    createdAtMs,
  });
}

export function createContractCallSigningRequest(
  preflightCandidate: unknown,
  operationId: string,
  createdAtMs: number,
): ContractCallSigningRequest {
  if (
    typeof operationId !== "string" ||
    operationId.length !== 37 ||
    !OPERATION_ID.test(operationId)
  )
    fail(CONTRACT_CALL_EXECUTION_VALIDATION.InvalidOperationId);
  if (
    !Number.isSafeInteger(createdAtMs) ||
    createdAtMs < 0 ||
    createdAtMs > MAX_DATE_MS
  )
    fail(CONTRACT_CALL_EXECUTION_VALIDATION.InvalidCurrentTime);
  let preflight: ContractCallPreflight;
  try {
    preflight = revalidateContractCallPreflight(preflightCandidate);
  } catch {
    fail(CONTRACT_CALL_EXECUTION_VALIDATION.InvalidPreflight);
  }
  if (createdAtMs < preflight.evidence.evaluatedAtMs)
    fail(CONTRACT_CALL_EXECUTION_VALIDATION.InvalidCurrentTime);
  if (createdAtMs >= preflight.evidence.expiresAtMs)
    fail(CONTRACT_CALL_EXECUTION_VALIDATION.ExpiredEvidence);

  const simulation = preflight.evidence.simulation;
  return canonicalRequest({
    kind: "contractCall",
    phase: "contract-call-signing-request",
    profile: CONTRACT_CALL_PREFLIGHT_PROFILE,
    confirmable: false,
    operationId,
    intent: {
      identity: preflight.intent.identity,
      fingerprint: preflight.intent.fingerprint,
      expiresAtMs: preflight.intent.expiresAtMs,
      account: preflight.intent.account,
      chainId: preflight.intent.chainId,
      call: {
        to: preflight.intent.call.to,
        value: preflight.intent.call.value.toString(),
        data: preflight.intent.call.data,
      },
    },
    signer: preflight.signer,
    chain: preflight.chain,
    transaction: {
      type: "eip1559",
      chainId: preflight.unsignedTransaction.chainId.toString(),
      nonce: preflight.unsignedTransaction.nonce.toString(),
      to: preflight.unsignedTransaction.to,
      value: preflight.unsignedTransaction.value.toString(),
      gasLimit: preflight.unsignedTransaction.gasLimit.toString(),
      maxFeePerGas: preflight.unsignedTransaction.maxFeePerGas.toString(),
      maxPriorityFeePerGas:
        preflight.unsignedTransaction.maxPriorityFeePerGas.toString(),
      data: preflight.unsignedTransaction.data,
      accessList: Object.freeze([]),
      unsignedSerialized: preflight.unsignedTransaction.serialized,
    },
    reviewEvidence: {
      anchor: {
        number: preflight.evidence.block.number.toString(),
        hash: preflight.evidence.block.hash,
        gasLimit: preflight.evidence.block.gasLimit.toString(),
      },
      balances: {
        anchored: preflight.evidence.balances.anchored.toString(),
        pending: preflight.evidence.balances.pending.toString(),
      },
      nonces: {
        anchored: preflight.evidence.nonces.anchored.toString(),
        pending: preflight.evidence.nonces.pending.toString(),
      },
      gasEstimated: preflight.gas.estimated.toString(),
      ...(preflight.evidence.requestedGasLimit !== undefined && {
        requestedGasLimit: preflight.evidence.requestedGasLimit.toString(),
      }),
      nextBaseFeePerGas: preflight.fee.nextBaseFeePerGas.toString(),
      code: { sender: "0x", target: preflight.evidence.code.target.code },
      simulation:
        "method" in simulation
          ? simulation
          : {
              ...simulation,
              blockNumber: simulation.blockNumber.toString(),
              gasUsed: simulation.gasUsed.toString(),
            },
      ...(preflight.evidence.additionalFee
        ? {
            additionalFee:
              preflight.evidence.additionalFee.kind === "none"
                ? { kind: "none" as const, l1Fee: "0" as const }
                : {
                    kind: "op-stack-l1-fee" as const,
                    ...encodeOpStackFeeAmounts(
                      preflight.evidence.additionalFee,
                      (value) => value.toString(),
                    ),
                    oracle: preflight.evidence.additionalFee.oracle,
                    unsignedTransaction:
                      preflight.evidence.additionalFee.unsignedTransaction,
                  },
          }
        : {}),
      ...(preflight.evidence.feeEdit
        ? { feeEdit: preflight.evidence.feeEdit }
        : {}),
    },
    preflightFingerprint: preflight.fingerprint,
    configFingerprint: preflight.evidence.configFingerprint,
    observedAtMs: preflight.evidence.observedAtMs,
    evaluatedAtMs: preflight.evidence.evaluatedAtMs,
    evidenceExpiresAtMs: preflight.evidence.expiresAtMs,
    createdAtMs,
  });
}

function currentTime(nowMs: () => number): number {
  let value: number;
  try {
    value = nowMs();
  } catch {
    fail(CONTRACT_CALL_EXECUTION_VALIDATION.InvalidCurrentTime);
  }
  if (!Number.isSafeInteger(value) || value < 0 || value > MAX_DATE_MS)
    fail(CONTRACT_CALL_EXECUTION_VALIDATION.InvalidCurrentTime);
  return value;
}

export function verifyContractCallSigningResult(
  requestCandidate: unknown,
  resultCandidate: unknown,
  nowMs: () => number = Date.now,
): ContractCallSigningAuthorization {
  const outcome = ownDataValue(
    resultCandidate,
    "outcome",
    CONTRACT_CALL_EXECUTION_VALIDATION.InvalidResultShape,
  );
  const result = exactRecord(
    resultCandidate,
    outcome === "signed"
      ? ["outcome", "identity", "rawTransaction"]
      : ["outcome", "identity"],
    CONTRACT_CALL_EXECUTION_VALIDATION.InvalidResultShape,
  );
  if (
    result.outcome !== outcome ||
    (outcome !== "signed" &&
      outcome !== "rejected" &&
      outcome !== "expired" &&
      outcome !== "interrupted")
  )
    fail(CONTRACT_CALL_EXECUTION_VALIDATION.InvalidResultShape);
  const request = canonicalRequest(requestCandidate);
  if (result.identity !== request.operationId)
    fail(CONTRACT_CALL_EXECUTION_VALIDATION.IdentityMismatch);
  if (outcome !== "signed")
    return freezeDeep({ outcome, identity: request.operationId });
  if (currentTime(nowMs) >= request.evidenceExpiresAtMs)
    fail(CONTRACT_CALL_EXECUTION_VALIDATION.RequestExpired);

  const raw = result.rawTransaction;
  if (
    typeof raw !== "string" ||
    raw.length > MAX_CONTRACT_CALL_UNSIGNED_BYTES * 2 + 2 ||
    !/^0x02[0-9a-f]+$/.test(raw)
  )
    fail(CONTRACT_CALL_EXECUTION_VALIDATION.RawTransactionInvalid);
  let transaction: Transaction;
  try {
    transaction = Transaction.from(raw);
  } catch {
    fail(CONTRACT_CALL_EXECUTION_VALIDATION.RawTransactionInvalid);
  }
  const signature = transaction.signature;
  if (transaction.type !== 2 || signature === null)
    fail(CONTRACT_CALL_EXECUTION_VALIDATION.RawTransactionInvalid);
  const r = BigInt(signature.r);
  const s = BigInt(signature._s);
  if (r === 0n || s === 0n || s > SECP256K1_HALF_ORDER)
    fail(CONTRACT_CALL_EXECUTION_VALIDATION.SignatureInvalid);
  let serialized: string;
  try {
    serialized = transaction.serialized;
  } catch {
    fail(CONTRACT_CALL_EXECUTION_VALIDATION.RawTransactionInvalid);
  }
  if (serialized !== raw)
    fail(CONTRACT_CALL_EXECUTION_VALIDATION.RawTransactionInvalid);

  const expected = request.transaction;
  if (
    transaction.chainId.toString() !== expected.chainId ||
    transaction.nonce.toString() !== expected.nonce ||
    transaction.to !== expected.to ||
    transaction.value.toString() !== expected.value ||
    transaction.gasLimit.toString() !== expected.gasLimit ||
    transaction.maxFeePerGas?.toString() !== expected.maxFeePerGas ||
    transaction.maxPriorityFeePerGas?.toString() !==
      expected.maxPriorityFeePerGas ||
    transaction.data !== expected.data ||
    transaction.accessList === null ||
    transaction.accessList.length !== 0 ||
    transaction.unsignedSerialized !== expected.unsignedSerialized
  )
    fail(CONTRACT_CALL_EXECUTION_VALIDATION.TransactionMismatch);
  let recoveredSigner: string | null;
  let transactionHash: string | null;
  try {
    recoveredSigner = transaction.from;
    transactionHash = transaction.hash;
  } catch {
    fail(CONTRACT_CALL_EXECUTION_VALIDATION.SignatureInvalid);
  }
  if (recoveredSigner !== request.signer.address)
    fail(CONTRACT_CALL_EXECUTION_VALIDATION.SignerMismatch);
  const localHash = keccak256(raw);
  if (transactionHash !== localHash)
    fail(CONTRACT_CALL_EXECUTION_VALIDATION.RawTransactionInvalid);

  return freezeDeep({
    outcome: "signed" as const,
    phase: "signed-contract-call-evidence" as const,
    profile: CONTRACT_CALL_PREFLIGHT_PROFILE,
    broadcastable: false as const,
    operationId: request.operationId,
    identity: request.operationId,
    rawTransaction: raw as `0x02${string}`,
    transactionHash: localHash as `0x${string}`,
    preflightFingerprint: request.preflightFingerprint,
    intentFingerprint: request.intent.fingerprint,
    evidenceExpiresAtMs: request.evidenceExpiresAtMs,
  });
}
