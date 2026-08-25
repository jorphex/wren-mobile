import type { SQLiteDatabase } from "expo-sqlite";
import { Interface, Transaction } from "ethers";

import { computeRpcConfigFingerprint } from "../adapters/rpc/router";
import { readEvmChainRegistryInTransaction } from "../adapters/sqlite/chains";
import { readAccountRegistryInTransaction } from "../adapters/sqlite/accountRegistry";
import type { SecretAccount } from "../domain/account";
import type { EvmChainConfig } from "../domain/chain";
import {
  BASE_GAS_PRICE_ORACLE,
  CONTRACT_CALL_PREFLIGHT_VALIDATION,
  ContractCallPreflightError,
  createContractCallPreflight,
  prepareContractCallPreflight,
  type ContractCallPreflight,
  type ContractCallSimulationProof,
} from "../domain/contractCallPreflight";
import {
  revalidateEip1559FeeEditPreparation,
  type Eip1559FeeEditPreparation,
} from "../domain/eip1559FeeEdit";
import { decodeErc20TransferCalldata } from "../domain/erc20TransferPreflight";
import {
  deriveEip1559FeeInput,
  parseCanonicalEthereumQuantity,
} from "../domain/nativeTransferPreflight";
import {
  createWalletCallIntent,
  WalletCallIntentError,
  type WalletCallIntent,
} from "../domain/walletCallIntent";
import type { RpcPort, RpcReadSession } from "../ports/rpc";

const PREFLIGHT_RPC_METHODS = Object.freeze([
  "eth_getBlockByNumber",
  "eth_getBalance",
  "eth_getTransactionCount",
  "eth_getCode",
  "eth_feeHistory",
  "eth_estimateGas",
  "eth_simulateV1",
  "eth_chainId",
]);
const ADDITIONAL_FEE_PREFLIGHT_RPC_METHODS = Object.freeze([
  ...PREFLIGHT_RPC_METHODS,
  "eth_call",
]);
const FIXED_EARN_CHAIN_IDS = new Set([
  "eip155:1",
  "eip155:8453",
  "eip155:747474",
]);
const MAX_CONTRACT_CALL_GAS_LIMIT = 12_500_000n;
const BASE_L1_FEE_RESULT = /^0x[0-9a-f]{64}$/;
const FIXED_EARN_REQUEST_IDENTITY = /^earn:earnwf:[0-9a-f]{32}:[0-9]+$/;
const BASE_L1_FEE_ORACLE_INTERFACE = new Interface([
  "function getL1Fee(bytes transaction) view returns (uint256)",
]);
const OPTIONS_KEYS = new Set(["signal", "nowMs"]);
const HASH = /^0x[0-9a-f]{64}$/;
const DATA = /^0x(?:[0-9a-f]{2})*$/;
const MAX_CODE_BYTES = 24_576;
const MAX_RETURN_DATA_BYTES = 8 * 1_024;
const MAX_SIMULATION_LOGS = 256;
const PREFLIGHT_LIFETIME_MS = 60_000;
const MAX_DATE_MILLISECONDS = 8_640_000_000_000_000;
const abortSignalAbortedGetter = Object.getOwnPropertyDescriptor(
  AbortSignal.prototype,
  "aborted",
)?.get;
const eventTargetAddEventListener = EventTarget.prototype.addEventListener;
const eventTargetRemoveEventListener =
  EventTarget.prototype.removeEventListener;

export type ContractCallPreflightAuthorityErrorCode =
  | "invalid-request"
  | "invalid-clock"
  | "expired"
  | "cancelled"
  | "signer-unavailable"
  | "network-changed"
  | "unsupported-fee-semantics"
  | "target-not-contract"
  | "anchor-changed"
  | "rpc-failed";

export interface ContractCallPreflightOptions {
  readonly signal?: AbortSignal;
  readonly nowMs?: () => number;
}

export class ContractCallPreflightAuthorityError extends Error {
  constructor(readonly code: ContractCallPreflightAuthorityErrorCode) {
    super(`Contract call preflight failed: ${code}`);
    this.name = "ContractCallPreflightAuthorityError";
  }
}

const issuedErrors = new WeakSet<object>();

interface CapturedOptions {
  readonly signal?: AbortSignal;
  readonly nowMs: () => number;
}

interface AnchoredBlock {
  readonly number: string;
  readonly hash: string;
  readonly gasLimit: string;
  readonly baseFeePerGas: string;
}

interface AuthoritySnapshot {
  readonly signer: SecretAccount;
  readonly chain: EvmChainConfig;
}

function fail(code: ContractCallPreflightAuthorityErrorCode): never {
  const error = new ContractCallPreflightAuthorityError(code);
  issuedErrors.add(error);
  throw error;
}

function isIssuedError(
  error: unknown,
): error is ContractCallPreflightAuthorityError {
  return typeof error === "object" && error !== null && issuedErrors.has(error);
}

function abortState(signal: AbortSignal): boolean {
  try {
    if (!abortSignalAbortedGetter) fail("invalid-request");
    const value = Reflect.apply(abortSignalAbortedGetter, signal, []);
    if (typeof value !== "boolean") fail("invalid-request");
    return value;
  } catch (error) {
    if (isIssuedError(error)) throw error;
    fail("invalid-request");
  }
}

function bindAbortListener(signal: AbortSignal, listener: () => void): void {
  try {
    Reflect.apply(eventTargetAddEventListener, signal, [
      "abort",
      listener,
      { once: true },
    ]);
  } catch {
    fail("invalid-request");
  }
}

function unbindAbortListener(signal: AbortSignal, listener: () => void): void {
  try {
    Reflect.apply(eventTargetRemoveEventListener, signal, ["abort", listener]);
  } catch {
    // Listener cleanup cannot change public evidence or skip session close.
  }
}

function captureOptions(candidate: unknown): CapturedOptions {
  try {
    if (
      !candidate ||
      typeof candidate !== "object" ||
      Array.isArray(candidate)
    ) {
      fail("invalid-request");
    }
    const prototype = Object.getPrototypeOf(candidate);
    const keys = Reflect.ownKeys(candidate);
    if (
      (prototype !== Object.prototype && prototype !== null) ||
      keys.length > OPTIONS_KEYS.size ||
      keys.some((key) => typeof key !== "string" || !OPTIONS_KEYS.has(key))
    ) {
      fail("invalid-request");
    }
    const captured = Object.create(null) as Record<string, unknown>;
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(candidate, key);
      if (!descriptor?.enumerable || !("value" in descriptor)) {
        fail("invalid-request");
      }
      captured[key as string] = descriptor.value;
    }
    if (Object.hasOwn(captured, "signal")) {
      if (typeof captured.signal !== "object" || captured.signal === null) {
        fail("invalid-request");
      }
      abortState(captured.signal as AbortSignal);
    }
    if (
      Object.hasOwn(captured, "nowMs") &&
      typeof captured.nowMs !== "function"
    ) {
      fail("invalid-request");
    }
    return Object.freeze({
      ...(Object.hasOwn(captured, "signal")
        ? { signal: captured.signal as AbortSignal }
        : {}),
      nowMs: Object.hasOwn(captured, "nowMs")
        ? (captured.nowMs as () => number)
        : Date.now,
    });
  } catch {
    fail("invalid-request");
  }
}

function captureRecord(
  candidate: unknown,
  maximumKeys = 128,
): Record<string, unknown> {
  try {
    if (
      !candidate ||
      typeof candidate !== "object" ||
      Array.isArray(candidate)
    ) {
      throw new Error("record");
    }
    const prototype = Object.getPrototypeOf(candidate);
    const keys = Reflect.ownKeys(candidate);
    if (
      (prototype !== Object.prototype && prototype !== null) ||
      keys.length > maximumKeys ||
      keys.some((key) => typeof key !== "string")
    ) {
      throw new Error("record");
    }
    const captured = Object.create(null) as Record<string, unknown>;
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(candidate, key);
      if (!descriptor?.enumerable || !("value" in descriptor)) {
        throw new Error("record");
      }
      captured[key as string] = descriptor.value;
    }
    return captured;
  } catch {
    throw new Error("Invalid RPC result");
  }
}

function captureArray(
  candidate: unknown,
  expectedLength: number | undefined,
  maximumLength: number,
): readonly unknown[] {
  try {
    if (
      !Array.isArray(candidate) ||
      Object.getPrototypeOf(candidate) !== Array.prototype
    ) {
      throw new Error("array");
    }
    const lengthDescriptor = Object.getOwnPropertyDescriptor(
      candidate,
      "length",
    );
    if (
      !lengthDescriptor ||
      lengthDescriptor.enumerable ||
      !("value" in lengthDescriptor) ||
      !Number.isSafeInteger(lengthDescriptor.value) ||
      lengthDescriptor.value < 0 ||
      lengthDescriptor.value > maximumLength ||
      (expectedLength !== undefined &&
        lengthDescriptor.value !== expectedLength)
    ) {
      throw new Error("array");
    }
    const length = lengthDescriptor.value as number;
    const keys = Reflect.ownKeys(candidate);
    if (
      keys.length !== length + 1 ||
      keys.some(
        (key) =>
          key !== "length" &&
          (typeof key !== "string" ||
            !/^(?:0|[1-9][0-9]*)$/.test(key) ||
            Number(key) >= length),
      )
    ) {
      throw new Error("array");
    }
    const captured: unknown[] = [];
    for (let index = 0; index < length; index += 1) {
      const descriptor = Object.getOwnPropertyDescriptor(
        candidate,
        String(index),
      );
      if (!descriptor?.enumerable || !("value" in descriptor)) {
        throw new Error("array");
      }
      captured.push(descriptor.value);
    }
    return Object.freeze(captured);
  } catch {
    throw new Error("Invalid RPC result");
  }
}

function readTime(nowMs: () => number): number {
  let value: number;
  try {
    value = nowMs();
  } catch {
    fail("invalid-clock");
  }
  if (
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value > MAX_DATE_MILLISECONDS
  ) {
    fail("invalid-clock");
  }
  return value;
}

function assertNotCancelled(signal: AbortSignal | undefined): void {
  if (signal && abortState(signal)) fail("cancelled");
}

function readLiveTime(
  nowMs: () => number,
  minimum: number,
  intentExpiresAtMs: number,
): number {
  const value = readTime(nowMs);
  if (value < minimum) fail("invalid-clock");
  if (value >= intentExpiresAtMs) fail("expired");
  return value;
}

function canonicalQuantity(candidate: unknown): string {
  const value = parseCanonicalEthereumQuantity(candidate);
  return `0x${value.toString(16)}`;
}

function parseData(candidate: unknown, maximumBytes: number): string {
  if (
    typeof candidate !== "string" ||
    candidate.length > maximumBytes * 2 + 2 ||
    !DATA.test(candidate)
  ) {
    throw new Error("Invalid RPC data");
  }
  return candidate;
}

function parseBlock(candidate: unknown): AnchoredBlock {
  const record = captureRecord(candidate);
  if (
    typeof record.hash !== "string" ||
    record.hash.length !== 66 ||
    !HASH.test(record.hash)
  ) {
    throw new Error("Invalid block");
  }
  return Object.freeze({
    number: canonicalQuantity(record.number),
    hash: record.hash,
    gasLimit: canonicalQuantity(record.gasLimit),
    baseFeePerGas: canonicalQuantity(record.baseFeePerGas),
  });
}

function parseSimulation(candidate: unknown): ContractCallSimulationProof {
  const blocks = captureArray(candidate, 1, 1);
  const block = captureRecord(blocks[0]);
  if (
    typeof block.hash !== "string" ||
    block.hash.length !== 66 ||
    !HASH.test(block.hash) ||
    typeof block.parentHash !== "string" ||
    block.parentHash.length !== 66 ||
    !HASH.test(block.parentHash)
  ) {
    throw new Error("Invalid simulation block");
  }
  const calls = captureArray(block.calls, 1, 1);
  const call = captureRecord(calls[0]);
  const logs = captureArray(call.logs, undefined, MAX_SIMULATION_LOGS);
  void logs;
  parseData(call.returnData, MAX_RETURN_DATA_BYTES);
  if (call.status !== "0x1") throw new Error("Simulation reverted");
  return Object.freeze({
    blockNumber: canonicalQuantity(block.number),
    blockHash: block.hash,
    parentHash: block.parentHash,
    gasUsed: canonicalQuantity(call.gasUsed),
    callCount: 1,
    succeeded: true,
  });
}

function sameSigner(left: SecretAccount, right: SecretAccount): boolean {
  return (
    left.id === right.id &&
    left.type === right.type &&
    left.address === right.address &&
    left.vaultId === right.vaultId &&
    left.derivationPath === right.derivationPath
  );
}

function sameChain(left: EvmChainConfig, right: EvmChainConfig): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function configFingerprint(chain: EvmChainConfig): string {
  return computeRpcConfigFingerprint({
    chainId: chain.id,
    endpoints: chain.rpcEndpoints,
  });
}

function assertSupportedChain(chain: EvmChainConfig, fixedEarn = false): void {
  if (
    chain.id !== "eip155:1" &&
    chain.id !== "eip155:11155111" &&
    chain.id !== "eip155:8453" &&
    (!fixedEarn || !FIXED_EARN_CHAIN_IDS.has(chain.id))
  ) {
    fail("unsupported-fee-semantics");
  }
}

function assertRpcProvenance(rpc: RpcPort, chain: EvmChainConfig): void {
  try {
    if (
      rpc.getChainId() !== chain.id ||
      rpc.getConfigFingerprint() !== configFingerprint(chain)
    ) {
      fail("network-changed");
    }
  } catch (error) {
    if (isIssuedError(error)) throw error;
    fail("network-changed");
  }
}

async function readAuthority(
  database: SQLiteDatabase,
  rpc: RpcPort,
  intent: WalletCallIntent,
  expected: AuthoritySnapshot | undefined,
  signal: AbortSignal | undefined,
  fixedEarn = false,
): Promise<AuthoritySnapshot> {
  let snapshot: AuthoritySnapshot | undefined;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const accountRegistry = await readAccountRegistryInTransaction(transaction);
    const selected = accountRegistry.selected;
    const signer =
      selected?.type !== "watch" && selected?.address === intent.account
        ? selected
        : undefined;
    assertNotCancelled(signal);
    const registry = await readEvmChainRegistryInTransaction(transaction);
    assertNotCancelled(signal);
    if (!signer) fail("signer-unavailable");
    if (registry.selected.id !== intent.chainId) fail("network-changed");
    snapshot = Object.freeze({ signer, chain: registry.selected });
  });
  assertNotCancelled(signal);
  if (!snapshot) fail("invalid-request");
  assertSupportedChain(snapshot.chain, fixedEarn);
  assertRpcProvenance(rpc, snapshot.chain);
  if (expected) {
    if (!sameSigner(expected.signer, snapshot.signer))
      fail("signer-unavailable");
    if (!sameChain(expected.chain, snapshot.chain)) fail("network-changed");
  }
  assertNotCancelled(signal);
  return snapshot;
}

function safeClose(session: RpcReadSession | undefined): void {
  try {
    session?.close();
  } catch {
    // Cleanup cannot change the returned public evidence.
  }
}

function safeCancel(rpc: RpcPort): void {
  try {
    rpc.cancelPending();
  } catch {
    // Cleanup cannot change the returned public evidence.
  }
}

async function request(
  session: RpcReadSession,
  method: string,
  params: readonly unknown[],
  signal: AbortSignal | undefined,
): Promise<unknown> {
  const value = await session.request(method, params);
  assertNotCancelled(signal);
  return value;
}

function prepare(input: unknown) {
  try {
    return prepareContractCallPreflight(input);
  } catch (error) {
    if (
      error instanceof ContractCallPreflightError &&
      error.code === CONTRACT_CALL_PREFLIGHT_VALIDATION.ExpiryInvalid
    ) {
      fail("expired");
    }
    throw error;
  }
}

function finalize(input: unknown): ContractCallPreflight {
  try {
    return createContractCallPreflight(input);
  } catch (error) {
    if (
      error instanceof ContractCallPreflightError &&
      error.code === CONTRACT_CALL_PREFLIGHT_VALIDATION.ExpiryInvalid
    ) {
      fail("expired");
    }
    throw error;
  }
}

type FixedEarnAdditionalFee =
  | Readonly<{
      semantics: "none";
      evidence: Readonly<{ kind: "none"; l1Fee: "0x0" }>;
    }>
  | Readonly<{
      semantics: "op-stack-l1-fee";
      evidence: Readonly<{
        kind: "op-stack-l1-fee";
        l1Fee: `0x${string}`;
        oracle: typeof BASE_GAS_PRICE_ORACLE;
        unsignedTransaction: `0x02${string}`;
      }>;
    }>;

function exactFixedEarnUnsignedTransaction(
  authority: AuthoritySnapshot,
  intent: WalletCallIntent,
  anchor: AnchoredBlock,
  anchoredNonce: string,
  gasEstimate: string,
  fee: ReturnType<typeof deriveEip1559FeeInput>,
): `0x02${string}` {
  const call = intent.calls[0];
  if (!call) fail("rpc-failed");
  const estimated = BigInt(gasEstimate);
  const cap =
    BigInt(anchor.gasLimit) < MAX_CONTRACT_CALL_GAS_LIMIT
      ? BigInt(anchor.gasLimit)
      : MAX_CONTRACT_CALL_GAS_LIMIT;
  const multiplied = (estimated * 3n + 1n) / 2n;
  const gasLimit = multiplied > cap ? cap : multiplied;
  try {
    const unsigned = Transaction.from({
      type: 2,
      chainId: BigInt(authority.chain.id.slice("eip155:".length)),
      nonce: Number(BigInt(anchoredNonce)),
      to: call.to,
      value: BigInt(call.value),
      gasLimit,
      maxFeePerGas: BigInt(fee.maxFeePerGas),
      maxPriorityFeePerGas: BigInt(fee.maxPriorityFeePerGas),
      data: call.data,
      accessList: [],
    }).unsignedSerialized;
    if (!/^0x02[0-9a-f]+$/.test(unsigned)) throw new Error("unsigned");
    return unsigned as `0x02${string}`;
  } catch {
    fail("rpc-failed");
  }
}

async function opStackAdditionalFee(
  session: RpcReadSession,
  authority: AuthoritySnapshot,
  intent: WalletCallIntent,
  anchor: AnchoredBlock,
  anchoredNonce: string,
  gasEstimate: string,
  fee: ReturnType<typeof deriveEip1559FeeInput>,
  signal: AbortSignal | undefined,
): Promise<FixedEarnAdditionalFee> {
  if (authority.chain.id !== "eip155:8453") {
    return Object.freeze({
      semantics: "none" as const,
      evidence: Object.freeze({ kind: "none" as const, l1Fee: "0x0" as const }),
    });
  }
  const unsignedTransaction = exactFixedEarnUnsignedTransaction(
    authority,
    intent,
    anchor,
    anchoredNonce,
    gasEstimate,
    fee,
  );
  const data = BASE_L1_FEE_ORACLE_INTERFACE.encodeFunctionData("getL1Fee", [
    unsignedTransaction,
  ]);
  const result = await request(
    session,
    "eth_call",
    [
      Object.freeze({ to: BASE_GAS_PRICE_ORACLE, data }),
      Object.freeze({
        blockHash: anchor.hash,
        requireCanonical: true as const,
      }),
    ],
    signal,
  );
  if (typeof result !== "string" || !BASE_L1_FEE_RESULT.test(result)) {
    fail("rpc-failed");
  }
  await requireAnchor(session, anchor, signal);
  return Object.freeze({
    semantics: "op-stack-l1-fee" as const,
    evidence: Object.freeze({
      kind: "op-stack-l1-fee" as const,
      l1Fee: `0x${BigInt(result).toString(16)}` as `0x${string}`,
      oracle: BASE_GAS_PRICE_ORACLE,
      unsignedTransaction,
    }),
  });
}

/**
 * Builds one short-lived, nonconfirmable contract-call preflight. It owns no
 * native signing, persistence, submission, WalletConnect transport, or UI
 * authority; production callers must compose each of those boundaries separately.
 */
async function buildContractCallPreflightForRail(
  database: SQLiteDatabase,
  rpc: RpcPort,
  authorityCandidate: unknown,
  paramsCandidate: unknown,
  optionsCandidate: ContractCallPreflightOptions = {},
  fixedEarn = false,
  feeEditCandidate?: unknown,
  baseTransfer = false,
): Promise<ContractCallPreflight> {
  const options = captureOptions(optionsCandidate);
  const signal = options.signal;
  assertNotCancelled(signal);
  const initialNowMs = readTime(options.nowMs);
  let intent: WalletCallIntent;
  try {
    intent = createWalletCallIntent(
      authorityCandidate,
      paramsCandidate,
      Math.floor(initialNowMs / 1_000),
    );
    if (
      intent.calls.length !== 1 ||
      intent.ignoredCapabilities.length !== 0 ||
      intent.calls[0]?.ignoredCapabilities.length !== 0
    ) {
      fail("invalid-request");
    }
    if (fixedEarn && !FIXED_EARN_REQUEST_IDENTITY.test(intent.identity)) {
      fail("invalid-request");
    }
    if (baseTransfer) {
      if (
        intent.identity !== "erc20-transfer" ||
        intent.calls[0]?.value !== "0x0"
      ) {
        fail("invalid-request");
      }
      decodeErc20TransferCalldata(intent.calls[0].data);
    }
  } catch (error) {
    if (isIssuedError(error)) throw error;
    if (error instanceof WalletCallIntentError && error.code === "expired") {
      fail("expired");
    }
    if (
      error instanceof WalletCallIntentError &&
      error.code === "invalid-clock"
    ) {
      fail("invalid-clock");
    }
    fail("invalid-request");
  }
  assertNotCancelled(signal);
  const intentExpiresAtMs = intent.expiresAt * 1_000;
  if (initialNowMs >= intentExpiresAtMs) fail("expired");
  let feeEdit: Eip1559FeeEditPreparation | undefined;
  if (feeEditCandidate !== undefined) {
    try {
      feeEdit = revalidateEip1559FeeEditPreparation(feeEditCandidate);
    } catch {
      fail("invalid-request");
    }
    if (initialNowMs >= feeEdit.expiresAtMs) fail("expired");
  }

  let session: RpcReadSession | undefined;
  let acquiringSession = false;
  let listenerBound = false;
  const abortWork = () => {
    if (session) safeClose(session);
    else if (acquiringSession) safeCancel(rpc);
  };
  try {
    if (signal) {
      bindAbortListener(signal, abortWork);
      listenerBound = true;
    }
    assertNotCancelled(signal);
    const initialAuthority = await readAuthority(
      database,
      rpc,
      intent,
      undefined,
      signal,
      fixedEarn,
    );
    acquiringSession = true;
    try {
      session = await rpc.openReadSession(
        fixedEarn || initialAuthority.chain.id === "eip155:8453"
          ? ADDITIONAL_FEE_PREFLIGHT_RPC_METHODS
          : PREFLIGHT_RPC_METHODS,
      );
    } finally {
      acquiringSession = false;
    }
    assertNotCancelled(signal);

    const anchor = parseBlock(
      await request(session, "eth_getBlockByNumber", ["latest", false], signal),
    );
    const anchoredSelector = Object.freeze({
      blockHash: anchor.hash,
      requireCanonical: true as const,
    });
    const anchoredBalance = canonicalQuantity(
      await request(
        session,
        "eth_getBalance",
        [initialAuthority.signer.address, anchoredSelector],
        signal,
      ),
    );
    const anchoredNonce = canonicalQuantity(
      await request(
        session,
        "eth_getTransactionCount",
        [initialAuthority.signer.address, anchoredSelector],
        signal,
      ),
    );
    const senderCode = parseData(
      await request(
        session,
        "eth_getCode",
        [initialAuthority.signer.address, anchoredSelector],
        signal,
      ),
      MAX_CODE_BYTES,
    );
    const targetCode = parseData(
      await request(
        session,
        "eth_getCode",
        [intent.calls[0].to, anchoredSelector],
        signal,
      ),
      MAX_CODE_BYTES,
    );
    if (targetCode === "0x") fail("target-not-contract");
    const pendingBalance = canonicalQuantity(
      await request(
        session,
        "eth_getBalance",
        [initialAuthority.signer.address, "pending"],
        signal,
      ),
    );
    const pendingNonce = canonicalQuantity(
      await request(
        session,
        "eth_getTransactionCount",
        [initialAuthority.signer.address, "pending"],
        signal,
      ),
    );
    await requireAnchor(session, anchor, signal);
    const fee = deriveEip1559FeeInput(
      await request(
        session,
        "eth_feeHistory",
        ["0x14", anchor.number, [10, 60]],
        signal,
      ),
      anchor.number,
      anchor.baseFeePerGas,
    );
    const executionFee = feeEdit
      ? {
          ...fee,
          maxFeePerGas: `0x${feeEdit.fees.maxFeePerGas.toString(16)}`,
          maxPriorityFeePerGas: `0x${feeEdit.fees.maxPriorityFeePerGas.toString(16)}`,
        }
      : fee;
    const transaction = Object.freeze({
      from: initialAuthority.signer.address,
      to: intent.calls[0].to,
      value: intent.calls[0].value,
      nonce: anchoredNonce,
      input: intent.calls[0].data,
      type: "0x2",
      maxFeePerGas: executionFee.maxFeePerGas,
      maxPriorityFeePerGas: executionFee.maxPriorityFeePerGas,
      accessList: Object.freeze([]),
    });
    const gasEstimate = canonicalQuantity(
      await request(
        session,
        "eth_estimateGas",
        [transaction, anchor.number],
        signal,
      ),
    );
    await requireAnchor(session, anchor, signal);

    const preparationAuthority = await readAuthority(
      database,
      rpc,
      intent,
      initialAuthority,
      signal,
      fixedEarn,
    );
    const observedAtMs = readLiveTime(
      options.nowMs,
      initialNowMs,
      intentExpiresAtMs,
    );
    assertNotCancelled(signal);
    const expiresAtMs = Math.min(
      intentExpiresAtMs,
      observedAtMs + PREFLIGHT_LIFETIME_MS,
      feeEdit?.expiresAtMs ?? Number.MAX_SAFE_INTEGER,
    );
    if (expiresAtMs <= observedAtMs) fail("expired");
    const additionalFee =
      fixedEarn || preparationAuthority.chain.id === "eip155:8453"
        ? await opStackAdditionalFee(
            session,
            preparationAuthority,
            intent,
            anchor,
            anchoredNonce,
            gasEstimate,
            executionFee,
            signal,
          )
        : null;
    const prepared = prepare({
      intent: {
        identity: intent.identity,
        fingerprint: intent.fingerprint,
        expiresAtMs: intentExpiresAtMs,
        account: intent.account,
        chainId: intent.chainId,
        call: {
          to: intent.calls[0].to,
          value: BigInt(intent.calls[0].value),
          data: intent.calls[0].data,
        },
      },
      signer: {
        id: preparationAuthority.signer.id,
        type: preparationAuthority.signer.type,
        address: preparationAuthority.signer.address,
        vaultId: preparationAuthority.signer.vaultId,
        derivationPath: preparationAuthority.signer.derivationPath,
      },
      chain: {
        id: preparationAuthority.chain.id,
        name: preparationAuthority.chain.name,
        testnet: preparationAuthority.chain.testnet,
        currency: {
          symbol: preparationAuthority.chain.nativeCurrency.symbol,
          decimals: preparationAuthority.chain.nativeCurrency.decimals,
        },
      },
      call: {
        to: intent.calls[0].to,
        value: BigInt(intent.calls[0].value),
        data: intent.calls[0].data,
      },
      configFingerprint: configFingerprint(preparationAuthority.chain),
      additionalFeeSemantics: additionalFee?.semantics ?? "none",
      ...(additionalFee ? { additionalFee: additionalFee.evidence } : {}),
      anchoredBlock: {
        number: anchor.number,
        hash: anchor.hash,
        gasLimit: anchor.gasLimit,
      },
      balances: { anchored: anchoredBalance, pending: pendingBalance },
      nonces: { anchored: anchoredNonce, pending: pendingNonce },
      code: { sender: senderCode, target: targetCode },
      gasEstimate,
      fee: executionFee,
      ...(feeEdit ? { feePolicy: "user-override" as const, feeEdit } : {}),
      observedAtMs,
      expiresAtMs,
    });
    const simulation = parseSimulation(
      await request(
        session,
        "eth_simulateV1",
        [
          {
            blockStateCalls: [{ calls: [prepared.simulationCall] }],
            validation: true,
          },
          anchor.hash,
        ],
        signal,
      ),
    );
    await requireAnchor(session, anchor, signal);
    const finalChain = canonicalQuantity(
      await request(session, "eth_chainId", [], signal),
    );
    if (BigInt(finalChain) !== BigInt(intent.chainId.slice("eip155:".length))) {
      fail("network-changed");
    }
    const evaluatedAtMs = readLiveTime(
      options.nowMs,
      observedAtMs,
      expiresAtMs,
    );
    assertNotCancelled(signal);
    await readAuthority(
      database,
      rpc,
      intent,
      initialAuthority,
      signal,
      fixedEarn,
    );
    const result = finalize({
      prepared,
      simulation,
      evaluatedAtMs,
    });
    assertNotCancelled(signal);
    return result;
  } catch (error) {
    if (isIssuedError(error)) throw error;
    if (signal && abortState(signal)) fail("cancelled");
    return fail("rpc-failed");
  } finally {
    if (listenerBound) {
      unbindAbortListener(signal!, abortWork);
    }
    safeClose(session);
  }
}

/** Generic contract calls use exact fee semantics on Mainnet, Sepolia, and Base. */
export function buildContractCallPreflight(
  database: SQLiteDatabase,
  rpc: RpcPort,
  authorityCandidate: unknown,
  paramsCandidate: unknown,
  optionsCandidate: ContractCallPreflightOptions = {},
): Promise<ContractCallPreflight> {
  return buildContractCallPreflightForRail(
    database,
    rpc,
    authorityCandidate,
    paramsCandidate,
    optionsCandidate,
  );
}

/**
 * Rebuilds a generic contract call with one already-prepared user fee pair.
 * The source-row revision fence belongs to the execution boundary; this
 * builder owns only fresh configured-RPC evidence and the exact new review.
 */
export function buildContractCallFeeEditPreflight(
  database: SQLiteDatabase,
  rpc: RpcPort,
  authorityCandidate: unknown,
  paramsCandidate: unknown,
  feeEditCandidate: unknown,
  optionsCandidate: ContractCallPreflightOptions = {},
): Promise<ContractCallPreflight> {
  return buildContractCallPreflightForRail(
    database,
    rpc,
    authorityCandidate,
    paramsCandidate,
    optionsCandidate,
    false,
    feeEditCandidate,
  );
}

/** Exact ERC-20 transfer rail; Base admission cannot reach generic dapp calls. */
export function buildErc20TransferContractCallPreflight(
  database: SQLiteDatabase,
  rpc: RpcPort,
  authorityCandidate: unknown,
  paramsCandidate: unknown,
  optionsCandidate: ContractCallPreflightOptions = {},
): Promise<ContractCallPreflight> {
  return buildContractCallPreflightForRail(
    database,
    rpc,
    authorityCandidate,
    paramsCandidate,
    optionsCandidate,
    false,
    undefined,
    true,
  );
}

export function buildErc20TransferContractCallFeeEditPreflight(
  database: SQLiteDatabase,
  rpc: RpcPort,
  authorityCandidate: unknown,
  paramsCandidate: unknown,
  feeEditCandidate: unknown,
  optionsCandidate: ContractCallPreflightOptions = {},
): Promise<ContractCallPreflight> {
  return buildContractCallPreflightForRail(
    database,
    rpc,
    authorityCandidate,
    paramsCandidate,
    optionsCandidate,
    false,
    feeEditCandidate,
    true,
  );
}

/**
 * Fixed Earn calls are admitted on the exact catalog route only. This is not
 * exported through a dapp-capable generic execution path.
 */
export function buildFixedEarnContractCallPreflight(
  database: SQLiteDatabase,
  rpc: RpcPort,
  authorityCandidate: unknown,
  paramsCandidate: unknown,
  optionsCandidate: ContractCallPreflightOptions = {},
): Promise<ContractCallPreflight> {
  return buildContractCallPreflightForRail(
    database,
    rpc,
    authorityCandidate,
    paramsCandidate,
    optionsCandidate,
    true,
  );
}

async function requireAnchor(
  session: RpcReadSession,
  anchor: AnchoredBlock,
  signal: AbortSignal | undefined,
): Promise<void> {
  const current = parseBlock(
    await request(
      session,
      "eth_getBlockByNumber",
      [anchor.number, false],
      signal,
    ),
  );
  if (current.number !== anchor.number || current.hash !== anchor.hash) {
    fail("anchor-changed");
  }
}
