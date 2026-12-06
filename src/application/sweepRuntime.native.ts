import type { SQLiteDatabase } from "expo-sqlite";
import { keccak256, Transaction } from "ethers";

import {
  computeRpcConfigFingerprint,
  RpcAdapterError,
  RpcRouter,
} from "../adapters/rpc/router";
import { createRawTransactionSubmissionAdapter } from "../adapters/rpc/rawTransactionSubmission";
import { readAccountRegistryInTransaction } from "../adapters/sqlite/accountRegistry";
import { readEvmChainRegistryInTransaction } from "../adapters/sqlite/chains";
import {
  readSweepOperation,
  type SweepOperationRecord,
} from "../adapters/sqlite/sweepOperations";
import {
  ERC20_TRANSFER_TRANSACTION_PROFILE,
  NATIVE_TRANSFER_TRANSACTION_PROFILE,
  discardUnsubmittedTransactionInTransaction,
  readTransactionOperation,
  transactionRpcReference,
  type BeginTransactionReviewInput,
} from "../adapters/sqlite/transactionOperations";
import type { SecretAccount } from "../domain/account";
import type { EvmChainConfig } from "../domain/chain";
import { deriveEip1559FeeInput } from "../domain/nativeTransferPreflight";
import {
  assertSweepEvidenceLive,
  createSweepEvidence,
  isSweepSupportedChain,
  MAX_SWEEP_CALLS,
  snapshotSweepEvidence,
  snapshotSweepSelection,
  SweepError,
  type SweepCall,
  type SweepEvidence,
  type SweepSelection,
  type SweepSelectionInput,
} from "../domain/sweep";
import type { ExactRawTransactionSubmissionPort } from "../ports/rawTransactionSubmission";
import type { RpcPort, RpcReadSession } from "../ports/rpc";
import type { NativeAuthorityCoordinator } from "./nativeAuthorityCoordinator";
import { readPersistedVaultReconciliationSnapshot } from "./nativeSecretAccountAdmission";
import {
  executeAdmittedSweepCall,
  submitAdmittedSweepCall,
  type SweepExecutionDependencies,
  type SweepExecutionResult,
  type SweepNativeCallPreflight,
  type SweepNativeContinuationPort,
  type SweepNativeCallReviewPort,
} from "./sweepExecution";
import { recoverAdmittedSweepOperations } from "./sweepRecovery";

const MAX_QUOTE_PASSES = 4;
const MAX_EVIDENCE_TTL_MS = 60_000;
const MAX_GAS_LIMIT = 12_500_000n;
const MAX_UINT256 = (1n << 256n) - 1n;
const MAX_CODE_BYTES = 24_576;
const MAX_SIMULATION_RETURN_BYTES = 8 * 1_024;
const MAX_BOUND_QUOTES = 16;
/** Leave headroom below RpcRouter's independent 16-call per-session cap. */
const MAX_CALLS_PER_PINNED_SESSION = 12;
const HASH = /^0x[0-9a-f]{64}$/u;
const QUANTITY = /^0x(?:0|[1-9a-f][0-9a-f]{0,63})$/u;
const DATA = /^0x(?:[0-9a-f]{2})*$/u;
const WORD = /^0x[0-9a-f]{64}$/u;
const METHODS = Object.freeze([
  "eth_chainId",
  "eth_getBlockByNumber",
  "eth_getBalance",
  "eth_getTransactionCount",
  "eth_getCode",
  "eth_call",
  "eth_feeHistory",
  "eth_estimateGas",
  "eth_simulateV1",
]);

export type SweepRuntimeErrorCode =
  | "unavailable"
  | "invalid-request"
  | "authority-changed"
  | "configured-rpc-invalid"
  | "changed"
  | "unaffordable"
  | "cancelled";

export class SweepRuntimeError extends Error {
  constructor(readonly code: SweepRuntimeErrorCode) {
    super(`Sweep runtime failed: ${code}`);
    this.name = "SweepRuntimeError";
  }
}

/**
 * Required purpose-built native dependency. Its presence does not admit a
 * product route: ordinary execution remains behind the literal-false gate in
 * sweepExecution.ts until the complete Sweep surface is product-qualified.
 */
export interface SweepRuntimeNativeReviewPort extends SweepNativeCallReviewPort {
  getSweepCapability(): Promise<
    Readonly<{
      readonly qualificationBuild: true;
      readonly canReviewSweep: true;
    }>
  >;
  cancelSweepReview(operationId: `txop:${string}` | null): void;
}

export interface SweepRuntimeDependencies {
  readonly database: SQLiteDatabase;
  readonly nativeAuthority: NativeAuthorityCoordinator;
  readonly nativeReview: SweepRuntimeNativeReviewPort;
  readonly nowMs?: () => number;
  readonly randomBytes?: (length: number) => Promise<Uint8Array>;
  readonly createRpc?: (chain: EvmChainConfig) => RpcPort;
  readonly createSubmission?: (
    chain: EvmChainConfig,
  ) => ExactRawTransactionSubmissionPort;
}

export interface SweepRuntimeQuote {
  readonly evidence: SweepEvidence;
  readonly configFingerprint: `0x${string}`;
  /** Configured-RPC decimal observations in evidence token order. */
  readonly tokenDecimals: readonly number[];
}

export interface SweepRuntime {
  quote(
    selection: SweepSelectionInput,
    options?: Readonly<{ signal?: AbortSignal; timeoutMs?: number }>,
  ): Promise<SweepRuntimeQuote>;
  executeCall(
    quote: SweepRuntimeQuote,
    sweepId: SweepOperationRecord["sweepId"],
    callIndex: number,
    options?: Readonly<{
      signal?: AbortSignal;
      timeoutMs?: number;
      onSubmitting?: () => void;
    }>,
  ): Promise<SweepExecutionResult>;
  canContinue(sweep: SweepOperationRecord): boolean;
  checkReceipt(
    sweepId: SweepOperationRecord["sweepId"],
    signal: AbortSignal,
  ): Promise<
    Readonly<{
      operation: SweepOperationRecord | null;
      nonceConsumedOperationId: `txop:${string}` | null;
    }>
  >;
  submitSignedCall(
    sweep: SweepOperationRecord,
    signal: AbortSignal,
  ): Promise<SweepExecutionResult>;
  discardSignedCall(
    sweep: SweepOperationRecord,
    signal: AbortSignal,
  ): Promise<void>;
  cancel(): void;
}

type SweepExecutionDependencyFactory = (
  quote: SweepRuntimeQuote,
  options: Readonly<{
    signal?: AbortSignal;
    timeoutMs?: number;
    onSubmitting?: () => void;
  }>,
) => SweepExecutionDependencies;

interface Authority {
  readonly account: SecretAccount;
  readonly chain: EvmChainConfig;
  readonly configFingerprint: `0x${string}`;
}

interface Anchor {
  readonly number: bigint;
  readonly hash: `0x${string}`;
  readonly gasLimit: bigint;
  readonly baseFeePerGas: bigint;
}

interface FeeMarket {
  readonly maxFeePerGas: bigint;
  readonly maxPriorityFeePerGas: bigint;
}

interface SimulationCall {
  readonly source: "eth-simulate-v1" | "eth-call-fallback";
  readonly blockNumber: bigint | null;
  readonly blockHash: `0x${string}` | null;
  readonly parentHash: `0x${string}` | null;
  readonly gasUsed: bigint | null;
  readonly succeeded: true;
  readonly returnData: `0x${string}`;
}

interface PreparedCall {
  readonly call: SweepCall;
  readonly nonce: bigint;
  readonly gasEstimate: bigint;
  readonly gasLimit: bigint;
  readonly executionMaximumFee: bigint;
  readonly l1Fee: 0n;
  readonly unsignedTransaction: `0x02${string}`;
  readonly rpcTransaction: Readonly<Record<string, unknown>>;
  readonly targetCodeHash: `0x${string}`;
  readonly token: SweepNativeCallPreflight["token"];
  readonly simulation: SimulationCall;
}

interface Observation {
  readonly evidence: SweepEvidence;
  readonly authority: Authority;
  readonly anchor: Anchor;
  readonly anchoredNativeBalance: bigint;
  readonly pendingNativeBalance: bigint;
  readonly senderCodeHash: `0x${string}`;
  readonly feeMarket: FeeMarket;
  readonly calls: readonly PreparedCall[];
}

interface QuoteBinding {
  readonly selection: SweepSelection;
  readonly evidence: SweepEvidence;
  readonly authority: Authority;
}

/** Public-process mirror of a native-owned, opaque Sweep continuation. */
interface NativeSweepContinuation {
  readonly sweepId: `sweep:${string}`;
  readonly evidenceFingerprint: `0x${string}`;
  readonly configFingerprint: `0x${string}`;
  readonly nextCallIndex: number;
  readonly expiresAtMs: number;
  readonly continuationSessionId: string;
}

const SWEEP_CONTINUATION_SESSION_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

function fail(code: SweepRuntimeErrorCode): never {
  throw new SweepRuntimeError(code);
}

function active(signal: AbortSignal | undefined): void {
  if (signal?.aborted) fail("cancelled");
}

async function awaitAbortable<T>(
  work: () => Promise<T>,
  signal: AbortSignal | undefined,
): Promise<T> {
  active(signal);
  const promise = Promise.resolve().then(work);
  void promise.catch(() => undefined);
  if (!signal) return promise;
  let rejectAbort: ((reason: unknown) => void) | undefined;
  const aborted = new Promise<never>((_resolve, reject) => {
    rejectAbort = reject;
  });
  const onAbort = () => rejectAbort?.(new SweepRuntimeError("cancelled"));
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    const value = await Promise.race([promise, aborted]);
    active(signal);
    return value;
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

function time(clock: () => number): number {
  let value: unknown;
  try {
    value = clock();
  } catch {
    fail("invalid-request");
  }
  if (!Number.isSafeInteger(value) || (value as number) <= 0)
    fail("invalid-request");
  return value as number;
}

function quantity(value: unknown): bigint {
  if (typeof value !== "string" || !QUANTITY.test(value))
    fail("configured-rpc-invalid");
  try {
    return BigInt(value);
  } catch {
    fail("configured-rpc-invalid");
  }
}

function rpcQuantity(value: bigint): `0x${string}` {
  if (value < 0n || value > MAX_UINT256) fail("configured-rpc-invalid");
  return `0x${value.toString(16)}`;
}

function record(candidate: unknown): Record<string, unknown> {
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate))
    fail("configured-rpc-invalid");
  try {
    const prototype = Object.getPrototypeOf(candidate);
    if (prototype !== Object.prototype && prototype !== null)
      fail("configured-rpc-invalid");
    const result = Object.create(null) as Record<string, unknown>;
    for (const key of Reflect.ownKeys(candidate)) {
      if (typeof key !== "string") fail("configured-rpc-invalid");
      const descriptor = Object.getOwnPropertyDescriptor(candidate, key);
      if (!descriptor?.enumerable || !("value" in descriptor))
        fail("configured-rpc-invalid");
      result[key] = descriptor.value;
    }
    return result;
  } catch (error) {
    if (error instanceof SweepRuntimeError) throw error;
    fail("configured-rpc-invalid");
  }
}

function data(value: unknown, maximumBytes: number): `0x${string}` {
  if (
    typeof value !== "string" ||
    !DATA.test(value) ||
    (value.length - 2) / 2 > maximumBytes
  ) {
    fail("configured-rpc-invalid");
  }
  return value as `0x${string}`;
}

function word(value: unknown): bigint {
  if (typeof value !== "string" || !WORD.test(value))
    fail("configured-rpc-invalid");
  return BigInt(value);
}

function chainFingerprint(chain: EvmChainConfig): `0x${string}` {
  return computeRpcConfigFingerprint({
    chainId: chain.id,
    endpoints: chain.rpcEndpoints,
  }) as `0x${string}`;
}

function sameAccount(left: SecretAccount, right: SecretAccount): boolean {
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

async function selectedAuthority(
  dependencies: SweepRuntimeDependencies,
  expected: Authority | undefined,
  signal: AbortSignal | undefined,
): Promise<Authority> {
  active(signal);
  await awaitAbortable(
    () =>
      dependencies.nativeAuthority.reconcileCurrent(() =>
        readPersistedVaultReconciliationSnapshot(dependencies.database),
      ),
    signal,
  );
  active(signal);
  let authority: Authority | undefined;
  await awaitAbortable(
    () =>
      dependencies.database.withExclusiveTransactionAsync(
        async (transaction) => {
          const accounts = await readAccountRegistryInTransaction(transaction);
          const chains = await readEvmChainRegistryInTransaction(transaction);
          active(signal);
          const selected = accounts.selected;
          if (
            !selected ||
            selected.type === "watch" ||
            !chains.selected.enabled
          )
            fail("authority-changed");
          // The shared outbox and profile validators currently admit only
          // these audited EIP-1559 rails. Broader chains must not bypass that
          // boundary or manufacture zero L1-data-fee evidence.
          if (!isSweepSupportedChain(chains.selected.id)) {
            fail("unavailable");
          }
          authority = Object.freeze({
            account: selected,
            chain: chains.selected,
            configFingerprint: chainFingerprint(chains.selected),
          });
        },
      ),
    signal,
  );
  active(signal);
  if (!authority) fail("authority-changed");
  if (
    expected &&
    (!sameAccount(expected.account, authority.account) ||
      !sameChain(expected.chain, authority.chain) ||
      expected.configFingerprint !== authority.configFingerprint)
  ) {
    fail("authority-changed");
  }
  return authority;
}

function assertRpc(rpc: RpcPort, authority: Authority): void {
  try {
    if (
      rpc.getChainId() !== authority.chain.id ||
      rpc.getConfigFingerprint() !== authority.configFingerprint
    ) {
      fail("authority-changed");
    }
  } catch (error) {
    if (error instanceof SweepRuntimeError) throw error;
    fail("authority-changed");
  }
}

async function request(
  session: RpcReadSession,
  method: string,
  params: readonly unknown[],
  signal: AbortSignal | undefined,
): Promise<unknown> {
  return awaitAbortable(() => session.request(method, params), signal);
}

async function openRotatingPinnedSession(
  rpc: RpcPort,
  allowedMethods: readonly string[],
  signal: AbortSignal | undefined,
): Promise<RpcReadSession> {
  const referenceBlock = transactionRpcReference({ chainId: rpc.getChainId() });
  if (!referenceBlock) fail("configured-rpc-invalid");
  let current: RpcReadSession | undefined;
  let calls = 0;
  let closed = false;
  let pinnedEndpointId: string | undefined;
  const open = async () => {
    if (closed) fail("cancelled");
    current = await awaitAbortable(
      () => rpc.openReadSession(allowedMethods, { referenceBlock }),
      signal,
    );
    const endpointId = current.endpointId ?? rpc.getActiveEndpointId();
    if (!endpointId) {
      current.close();
      current = undefined;
      fail("configured-rpc-invalid");
    }
    if (pinnedEndpointId !== undefined && endpointId !== pinnedEndpointId) {
      current.close();
      current = undefined;
      fail("changed");
    }
    pinnedEndpointId = endpointId;
    calls = 0;
  };
  await open();
  return Object.freeze({
    async request(method: string, params?: unknown) {
      if (closed) fail("cancelled");
      if (!current || calls >= MAX_CALLS_PER_PINNED_SESSION) {
        try {
          current?.close();
        } finally {
          current = undefined;
        }
        await open();
      }
      calls += 1;
      try {
        return await current!.request(method, params);
      } catch (error) {
        // RpcRouter closes a read session after every failure. Forget it so a
        // strictly classified method-unsupported fallback can reopen the same
        // configured endpoint; the original error remains authoritative.
        current = undefined;
        calls = 0;
        throw error;
      }
    },
    close() {
      closed = true;
      current?.close();
      current = undefined;
    },
  });
}

function parseAnchor(candidate: unknown): Anchor {
  const value = record(candidate);
  const number = quantity(value.number);
  const gasLimit = quantity(value.gasLimit);
  const baseFeePerGas = quantity(value.baseFeePerGas);
  if (
    typeof value.hash !== "string" ||
    !HASH.test(value.hash) ||
    gasLimit === 0n ||
    baseFeePerGas === 0n
  ) {
    fail("configured-rpc-invalid");
  }
  return Object.freeze({
    number,
    hash: value.hash as `0x${string}`,
    gasLimit,
    baseFeePerGas,
  });
}

async function requireAnchor(
  session: RpcReadSession,
  anchor: Anchor,
  signal: AbortSignal | undefined,
): Promise<void> {
  const current = parseAnchor(
    await request(
      session,
      "eth_getBlockByNumber",
      [rpcQuantity(anchor.number), false],
      signal,
    ),
  );
  if (current.number !== anchor.number || current.hash !== anchor.hash)
    fail("changed");
}

function feeMarket(history: unknown, anchor: Anchor): FeeMarket {
  try {
    const fee = deriveEip1559FeeInput(
      history,
      rpcQuantity(anchor.number),
      rpcQuantity(anchor.baseFeePerGas),
    );
    return Object.freeze({
      maxFeePerGas: quantity(fee.maxFeePerGas),
      maxPriorityFeePerGas: quantity(fee.maxPriorityFeePerGas),
    });
  } catch {
    fail("configured-rpc-invalid");
  }
}

function gasLimit(estimate: bigint, anchor: Anchor): bigint {
  if (estimate <= 0n) fail("configured-rpc-invalid");
  const cap = anchor.gasLimit < MAX_GAS_LIMIT ? anchor.gasLimit : MAX_GAS_LIMIT;
  if (estimate > cap) fail("configured-rpc-invalid");
  const padded = (estimate * 3n + 1n) / 2n;
  return padded > cap ? cap : padded;
}

function balanceCall(account: string): `0x${string}` {
  return `0x70a08231${account.slice(2).toLowerCase().padStart(64, "0")}`;
}

const DECIMALS_CALL = "0x313ce567" as const;

function transactionFor(
  authority: Authority,
  call: SweepCall,
  nonce: bigint,
  fee: FeeMarket,
  limit?: bigint,
): Readonly<Record<string, unknown>> {
  if (nonce > BigInt(Number.MAX_SAFE_INTEGER)) fail("configured-rpc-invalid");
  return Object.freeze({
    type: "0x2",
    chainId: rpcQuantity(BigInt(authority.chain.id.slice("eip155:".length))),
    from: authority.account.address,
    to: call.to,
    value: rpcQuantity(call.value),
    nonce: rpcQuantity(nonce),
    input: call.data,
    maxFeePerGas: rpcQuantity(fee.maxFeePerGas),
    maxPriorityFeePerGas: rpcQuantity(fee.maxPriorityFeePerGas),
    accessList: Object.freeze([]),
    ...(limit === undefined ? {} : { gas: rpcQuantity(limit) }),
  });
}

function unsignedTransaction(
  authority: Authority,
  call: SweepCall,
  nonce: bigint,
  fee: FeeMarket,
  limit: bigint,
): `0x02${string}` {
  if (nonce > BigInt(Number.MAX_SAFE_INTEGER)) fail("configured-rpc-invalid");
  try {
    const value = Transaction.from({
      type: 2,
      chainId: BigInt(authority.chain.id.slice("eip155:".length)),
      nonce: Number(nonce),
      to: call.to,
      value: call.value,
      data: call.data,
      gasLimit: limit,
      maxFeePerGas: fee.maxFeePerGas,
      maxPriorityFeePerGas: fee.maxPriorityFeePerGas,
      accessList: [],
    }).unsignedSerialized;
    if (!value.startsWith("0x02")) fail("configured-rpc-invalid");
    return value as `0x02${string}`;
  } catch (error) {
    if (error instanceof SweepRuntimeError) throw error;
    fail("configured-rpc-invalid");
  }
}

function parseSimulation(
  candidate: unknown,
  anchor: Anchor,
  expected: readonly Readonly<{ call: SweepCall; gasLimit: bigint }>[],
): readonly SimulationCall[] {
  if (!Array.isArray(candidate) || candidate.length !== 1)
    fail("configured-rpc-invalid");
  const block = record(candidate[0]);
  const blockNumber = quantity(block.number);
  if (
    typeof block.hash !== "string" ||
    !HASH.test(block.hash) ||
    typeof block.parentHash !== "string" ||
    !HASH.test(block.parentHash) ||
    block.parentHash !== anchor.hash ||
    blockNumber !== anchor.number + 1n ||
    !Array.isArray(block.calls) ||
    block.calls.length !== expected.length
  ) {
    fail("configured-rpc-invalid");
  }
  return Object.freeze(
    block.calls.map((candidateCall, index) => {
      const call = record(candidateCall);
      const expectedCall = expected[index];
      const gasUsed = quantity(call.gasUsed);
      const returnData = data(call.returnData, MAX_SIMULATION_RETURN_BYTES);
      if (
        !expectedCall ||
        call.status !== "0x1" ||
        gasUsed === 0n ||
        gasUsed > expectedCall.gasLimit ||
        (expectedCall.call.kind === "erc20-transfer" &&
          returnData !== "0x" &&
          returnData !== `0x${"0".repeat(63)}1`)
      ) {
        fail("configured-rpc-invalid");
      }
      return Object.freeze({
        source: "eth-simulate-v1" as const,
        blockNumber,
        blockHash: block.hash as `0x${string}`,
        parentHash: block.parentHash as `0x${string}`,
        gasUsed,
        succeeded: true as const,
        returnData,
      });
    }),
  );
}

async function simulateCalls(
  session: RpcReadSession,
  anchor: Anchor,
  prepared: readonly Omit<PreparedCall, "simulation">[],
  signal: AbortSignal | undefined,
): Promise<readonly SimulationCall[]> {
  let simulationCandidate: unknown;
  try {
    simulationCandidate = await request(
      session,
      "eth_simulateV1",
      [
        {
          blockStateCalls: [
            { calls: prepared.map((call) => call.rpcTransaction) },
          ],
          validation: true,
        },
        anchor.hash,
      ],
      signal,
    );
  } catch (error) {
    if (
      !(error instanceof RpcAdapterError) ||
      error.code !== "method-unsupported"
    ) {
      throw error;
    }
    const selector = Object.freeze({
      blockHash: anchor.hash,
      requireCanonical: true as const,
    });
    const fallback: SimulationCall[] = [];
    for (const preparedCall of prepared) {
      const call = preparedCall.call;
      const result = data(
        await request(
          session,
          "eth_call",
          [
            Object.freeze({
              from: preparedCall.rpcTransaction.from,
              to: call.to,
              value: rpcQuantity(call.value),
              data: call.data,
              gas: rpcQuantity(preparedCall.gasLimit),
              maxFeePerGas: preparedCall.rpcTransaction.maxFeePerGas,
              maxPriorityFeePerGas:
                preparedCall.rpcTransaction.maxPriorityFeePerGas,
            }),
            selector,
          ],
          signal,
        ),
        MAX_SIMULATION_RETURN_BYTES,
      );
      if (
        (call.kind === "erc20-transfer" && result !== `0x${"0".repeat(63)}1`) ||
        (call.kind === "native-transfer" && result !== "0x")
      ) {
        fail("configured-rpc-invalid");
      }
      fallback.push(
        Object.freeze({
          source: "eth-call-fallback" as const,
          blockNumber: null,
          blockHash: null,
          parentHash: null,
          gasUsed: null,
          succeeded: true as const,
          returnData: result,
        }),
      );
    }
    return Object.freeze(fallback);
  }
  // Malformed or reverted simulateV1 evidence is never downgraded to eth_call.
  return parseSimulation(simulationCandidate, anchor, prepared);
}

type StablePreparedCall = Pick<
  PreparedCall,
  "unsignedTransaction" | "executionMaximumFee"
>;

function sameCalls(
  left: readonly StablePreparedCall[],
  right: readonly StablePreparedCall[],
): boolean {
  return (
    left.length === right.length &&
    left.every(
      (call, index) =>
        call.unsignedTransaction === right[index]?.unsignedTransaction &&
        call.executionMaximumFee === right[index]?.executionMaximumFee,
    )
  );
}

async function observe(
  dependencies: SweepRuntimeDependencies,
  rpc: RpcPort,
  selection: SweepSelection,
  authority: Authority,
  times: Readonly<{ observedAtMs: number; expiresAtMs: number }>,
  signal: AbortSignal | undefined,
  expected?: Readonly<{
    evidence: SweepEvidence;
    callIndex: number;
    anchor?: Anchor;
  }>,
): Promise<Observation> {
  assertRpc(rpc, authority);
  active(signal);
  let session: RpcReadSession | undefined;
  const cancelSession = () => {
    try {
      session?.close();
    } catch {
      // Late RPC completion remains fenced by the AbortSignal.
    }
    try {
      rpc.cancelPending();
    } catch {
      // Cleanup has no evidence authority.
    }
  };
  signal?.addEventListener("abort", cancelSession, { once: true });
  try {
    session = await openRotatingPinnedSession(rpc, METHODS, signal);
    active(signal);
    const anchor = parseAnchor(
      await request(
        session,
        "eth_getBlockByNumber",
        expected?.anchor
          ? [rpcQuantity(expected.anchor.number), false]
          : ["latest", false],
        signal,
      ),
    );
    if (
      expected?.anchor &&
      (anchor.number !== expected.anchor.number ||
        anchor.hash !== expected.anchor.hash)
    ) {
      fail("changed");
    }
    const selector = Object.freeze({
      blockHash: anchor.hash,
      requireCanonical: true as const,
    });
    const chainId = quantity(await request(session, "eth_chainId", [], signal));
    if (chainId !== BigInt(authority.chain.id.slice("eip155:".length))) {
      fail("authority-changed");
    }
    const anchoredNativeBalance = quantity(
      await request(
        session,
        "eth_getBalance",
        [authority.account.address, selector],
        signal,
      ),
    );
    const pendingNativeBalance = quantity(
      await request(
        session,
        "eth_getBalance",
        [authority.account.address, "pending"],
        signal,
      ),
    );
    const anchoredNonce = quantity(
      await request(
        session,
        "eth_getTransactionCount",
        [authority.account.address, selector],
        signal,
      ),
    );
    const pendingNonce = quantity(
      await request(
        session,
        "eth_getTransactionCount",
        [authority.account.address, "pending"],
        signal,
      ),
    );
    if (!expected && anchoredNonce !== pendingNonce) fail("changed");
    if (pendingNonce > BigInt(Number.MAX_SAFE_INTEGER))
      fail("configured-rpc-invalid");
    const senderCode = data(
      await request(
        session,
        "eth_getCode",
        [authority.account.address, selector],
        signal,
      ),
      MAX_CODE_BYTES,
    );
    // The audited local EOA transaction profiles do not support delegated or
    // contract-account signing authority. Merely displaying a code hash would
    // weaken the existing native-transfer admission invariant.
    if (senderCode !== "0x") fail("changed");
    const market = feeMarket(
      await request(
        session,
        "eth_feeHistory",
        ["0x14", rpcQuantity(anchor.number), [10, 60]],
        signal,
      ),
      anchor,
    );
    await requireAnchor(session, anchor, signal);

    const startIndex = expected?.callIndex ?? 0;
    const tokenBalances: bigint[] = expected
      ? expected.evidence.tokens.map((token) => token.balance)
      : [];
    const tokenMetadata = new Map<
      number,
      Readonly<{
        address: string;
        balance: bigint;
        decimals: number;
        codeHash: `0x${string}`;
      }>
    >();
    for (let index = startIndex; index < selection.tokens.length; index += 1) {
      const address = selection.tokens[index]!;
      const code = data(
        await request(session, "eth_getCode", [address, selector], signal),
        MAX_CODE_BYTES,
      );
      if (code === "0x") fail("configured-rpc-invalid");
      const call = Object.freeze({
        to: address,
        data: balanceCall(authority.account.address),
      });
      const anchored = word(
        await request(session, "eth_call", [call, selector], signal),
      );
      const pending = word(
        await request(session, "eth_call", [call, "pending"], signal),
      );
      const balance = anchored < pending ? anchored : pending;
      if (balance === 0n) fail("changed");
      const decimalsCall = Object.freeze({ to: address, data: DECIMALS_CALL });
      const anchoredDecimals = word(
        await request(session, "eth_call", [decimalsCall, selector], signal),
      );
      const pendingDecimals = word(
        await request(session, "eth_call", [decimalsCall, "pending"], signal),
      );
      if (
        anchoredDecimals !== pendingDecimals ||
        anchoredDecimals > 255n ||
        (expected && balance !== expected.evidence.tokens[index]?.balance)
      ) {
        fail("changed");
      }
      tokenBalances[index] = balance;
      tokenMetadata.set(
        index,
        Object.freeze({
          address,
          balance,
          decimals: Number(anchoredDecimals),
          codeHash: keccak256(code) as `0x${string}`,
        }),
      );
    }

    const availableNative =
      anchoredNativeBalance < pendingNativeBalance
        ? anchoredNativeBalance
        : pendingNativeBalance;
    let provisionalCalls: readonly SweepCall[];
    if (expected) {
      provisionalCalls = expected.evidence.calls.slice(startIndex);
    } else {
      provisionalCalls = Object.freeze([
        ...selection.tokens.map((token, index) => ({
          index,
          kind: "erc20-transfer" as const,
          to: token,
          data: `0xa9059cbb${selection.recipient
            .slice(2)
            .toLowerCase()
            .padStart(64, "0")}${tokenBalances[index]!.toString(16).padStart(
            64,
            "0",
          )}` as `0x${string}`,
          value: 0n,
        })),
        ...(selection.includeNative
          ? [
              {
                index: selection.tokens.length,
                kind: "native-transfer" as const,
                to: selection.recipient,
                data: "0x" as const,
                value: 1n,
              },
            ]
          : []),
      ]);
    }

    let evidence = expected?.evidence;
    let preparedWithoutSimulation: readonly Omit<PreparedCall, "simulation">[] =
      [];
    let previous: readonly Omit<PreparedCall, "simulation">[] | undefined;
    for (let pass = 0; pass < MAX_QUOTE_PASSES; pass += 1) {
      const prepared: Omit<PreparedCall, "simulation">[] = [];
      for (const [offset, call] of provisionalCalls.entries()) {
        const callIndex = startIndex + offset;
        const nonce = pendingNonce + BigInt(offset);
        const estimate = quantity(
          await request(
            session,
            "eth_estimateGas",
            [
              transactionFor(authority, call, nonce, market),
              rpcQuantity(anchor.number),
            ],
            signal,
          ),
        );
        const limit = gasLimit(estimate, anchor);
        const executionMaximumFee = limit * market.maxFeePerGas;
        if (executionMaximumFee > MAX_UINT256) fail("configured-rpc-invalid");
        const metadata = tokenMetadata.get(callIndex);
        let targetCodeHash: `0x${string}`;
        if (metadata) {
          targetCodeHash = metadata.codeHash;
        } else {
          const targetCode = data(
            await request(session, "eth_getCode", [call.to, selector], signal),
            MAX_CODE_BYTES,
          );
          targetCodeHash = keccak256(targetCode) as `0x${string}`;
        }
        const unsigned = unsignedTransaction(
          authority,
          call,
          nonce,
          market,
          limit,
        );
        prepared.push(
          Object.freeze({
            call,
            nonce,
            gasEstimate: estimate,
            gasLimit: limit,
            executionMaximumFee,
            l1Fee: 0n as const,
            unsignedTransaction: unsigned,
            rpcTransaction: transactionFor(
              authority,
              call,
              nonce,
              market,
              limit,
            ),
            targetCodeHash,
            token: metadata
              ? Object.freeze({
                  address: metadata.address,
                  balance: metadata.balance,
                  decimals: metadata.decimals,
                  allowance: "not-applicable-direct-transfer" as const,
                })
              : null,
          }),
        );
      }
      if (expected) {
        if (
          prepared.some((call, offset) => {
            const fee = expected.evidence.fees[startIndex + offset];
            const expectedCall = expected.evidence.calls[startIndex + offset];
            return (
              !fee ||
              !expectedCall ||
              fee.executionMaximumFee !== call.executionMaximumFee ||
              fee.l1Fee !== 0n ||
              expectedCall.to !== call.call.to ||
              expectedCall.data !== call.call.data ||
              expectedCall.value !== call.call.value
            );
          })
        ) {
          fail("changed");
        }
        let required = 0n;
        for (const call of prepared) {
          required += call.call.value + call.executionMaximumFee;
          if (required > MAX_UINT256) fail("configured-rpc-invalid");
        }
        if (availableNative < required) fail("unaffordable");
        preparedWithoutSimulation = Object.freeze(prepared);
        break;
      }

      try {
        evidence = createSweepEvidence({
          selection,
          tokenBalances,
          nativeBalance: availableNative,
          fees: prepared.map((call) => ({
            executionMaximumFee: call.executionMaximumFee,
            l1Fee: 0n,
          })),
          observedAtMs: times.observedAtMs,
          expiresAtMs: times.expiresAtMs,
        });
      } catch (error) {
        if (error instanceof SweepError && error.code === "unaffordable")
          fail("unaffordable");
        throw error;
      }
      const nextCalls = evidence.calls;
      if (
        previous &&
        sameCalls(prepared, previous) &&
        nextCalls.every(
          (call, index) =>
            call.to === prepared[index]?.call.to &&
            call.data === prepared[index]?.call.data &&
            call.value === prepared[index]?.call.value,
        )
      ) {
        preparedWithoutSimulation = Object.freeze(prepared);
        break;
      }
      previous = Object.freeze(prepared);
      provisionalCalls = nextCalls;
    }
    if (
      !evidence ||
      preparedWithoutSimulation.length !== provisionalCalls.length
    )
      fail("configured-rpc-invalid");
    await requireAnchor(session, anchor, signal);
    const simulations = await simulateCalls(
      session,
      anchor,
      preparedWithoutSimulation,
      signal,
    );
    await requireAnchor(session, anchor, signal);
    const finalChainId = quantity(
      await request(session, "eth_chainId", [], signal),
    );
    if (finalChainId !== chainId) fail("authority-changed");
    const finalAuthority = await selectedAuthority(
      dependencies,
      authority,
      signal,
    );
    assertRpc(rpc, finalAuthority);
    const finalTime = time(dependencies.nowMs ?? Date.now);
    if (finalTime >= times.expiresAtMs) fail("changed");
    return Object.freeze({
      evidence: assertSweepEvidenceLive(evidence, finalTime),
      authority: finalAuthority,
      anchor,
      anchoredNativeBalance,
      pendingNativeBalance,
      senderCodeHash: keccak256(senderCode) as `0x${string}`,
      feeMarket: market,
      calls: Object.freeze(
        preparedWithoutSimulation.map((call, index) =>
          Object.freeze({ ...call, simulation: simulations[index]! }),
        ),
      ),
    });
  } catch (error) {
    if (error instanceof SweepRuntimeError) throw error;
    if (signal?.aborted) fail("cancelled");
    return fail("configured-rpc-invalid");
  } finally {
    signal?.removeEventListener("abort", cancelSession);
    try {
      session?.close();
    } catch {
      // Cleanup cannot alter returned evidence.
    }
  }
}

async function operationId(
  randomBytes: (length: number) => Promise<Uint8Array>,
): Promise<`txop:${string}`> {
  let bytes: Uint8Array;
  try {
    bytes = await randomBytes(16);
  } catch {
    fail("unavailable");
  }
  if (!(bytes instanceof Uint8Array) || bytes.length !== 16)
    fail("unavailable");
  return `txop:${[...bytes]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("")}`;
}

function nativePreflight(
  observation: Observation,
  prepared: PreparedCall,
  callIndex: number,
): SweepNativeCallPreflight {
  return Object.freeze({
    kind: "sweep-call-preflight-v1" as const,
    evidenceFingerprint: observation.evidence.fingerprint,
    configFingerprint: observation.authority.configFingerprint,
    callIndex,
    profile:
      prepared.call.kind === "erc20-transfer"
        ? ERC20_TRANSFER_TRANSACTION_PROFILE
        : NATIVE_TRANSFER_TRANSACTION_PROFILE,
    anchor: Object.freeze({
      number: observation.anchor.number,
      hash: observation.anchor.hash,
    }),
    nonce: prepared.nonce,
    nativeBalance: Object.freeze({
      anchored: observation.anchoredNativeBalance,
      pending: observation.pendingNativeBalance,
    }),
    code: Object.freeze({
      senderHash: observation.senderCodeHash,
      targetHash: prepared.targetCodeHash,
    }),
    token: prepared.token,
    fee: Object.freeze({
      gasEstimate: prepared.gasEstimate,
      gasLimit: prepared.gasLimit,
      maxFeePerGas: observation.feeMarket.maxFeePerGas,
      maxPriorityFeePerGas: observation.feeMarket.maxPriorityFeePerGas,
      executionMaximumFee: prepared.executionMaximumFee,
      l1Fee: prepared.l1Fee,
    }),
    simulation: prepared.simulation,
    unsignedTransaction: prepared.unsignedTransaction,
    observedAtMs: observation.evidence.observedAtMs,
    expiresAtMs: observation.evidence.expiresAtMs,
  });
}

function defaultRpc(chain: EvmChainConfig): RpcPort {
  return new RpcRouter({ chainId: chain.id, endpoints: chain.rpcEndpoints });
}

function defaultSubmission(
  chain: EvmChainConfig,
): ExactRawTransactionSubmissionPort {
  const referenceBlock = transactionRpcReference({ chainId: chain.id });
  if (!referenceBlock) fail("configured-rpc-invalid");
  return createRawTransactionSubmissionAdapter({
    chainId: chain.id,
    endpoints: chain.rpcEndpoints,
    referenceBlock,
  });
}

function createRpc(
  dependencies: SweepRuntimeDependencies,
  chain: EvmChainConfig,
): RpcPort {
  return (dependencies.createRpc ?? defaultRpc)(chain);
}

function createSubmission(
  dependencies: SweepRuntimeDependencies,
  chain: EvmChainConfig,
): ExactRawTransactionSubmissionPort {
  return (dependencies.createSubmission ?? defaultSubmission)(chain);
}

async function requireNativeCapability(
  dependencies: SweepRuntimeDependencies,
  signal: AbortSignal | undefined,
): Promise<void> {
  active(signal);
  let status: Awaited<
    ReturnType<SweepRuntimeNativeReviewPort["getSweepCapability"]>
  >;
  try {
    status = await awaitAbortable(
      () => dependencies.nativeReview.getSweepCapability(),
      signal,
    );
  } catch (error) {
    if (error instanceof SweepRuntimeError) throw error;
    fail("unavailable");
  }
  active(signal);
  if (
    !status ||
    status.qualificationBuild !== true ||
    status.canReviewSweep !== true
  ) {
    fail("unavailable");
  }
}

/**
 * Qualification-only composition. Every call is explicitly initiated by the
 * caller and enters the one-call coordinator through native capability.
 */
export function createAdmittedSweepRuntime(
  dependencies: SweepRuntimeDependencies,
): SweepRuntime {
  const clock = dependencies.nowMs ?? Date.now;
  const randomBytes =
    dependencies.randomBytes ??
    (async (length: number) =>
      (await import("expo-crypto")).getRandomBytesAsync(length));
  const bindings = new Map<string, QuoteBinding>();
  const continuations = new Map<`sweep:${string}`, NativeSweepContinuation>();
  const activeRpcs = new Set<RpcPort>();
  const activeControllers = new Set<AbortController>();
  const dropNativeContinuation = (continuationSessionId: string) => {
    for (const [sweepId, continuation] of continuations) {
      if (continuation.continuationSessionId === continuationSessionId)
        continuations.delete(sweepId);
    }
    try {
      dependencies.nativeReview.clearSweepContinuation(continuationSessionId);
    } catch {
      // Native clearing is idempotent; forgetting the JS mirror is fail-closed.
    }
  };
  const dropAllNativeContinuations = () => {
    const sessionIds = new Set(
      [...continuations.values()].map(
        (continuation) => continuation.continuationSessionId,
      ),
    );
    continuations.clear();
    for (const continuationSessionId of sessionIds)
      dropNativeContinuation(continuationSessionId);
  };
  const cancel = () => {
    for (const controller of activeControllers) controller.abort();
    for (const rpc of activeRpcs) rpc.cancelPending();
    // Native cancellation/lock/background destroys its process-local Sweep
    // registry. Forgetting the mirror ensures a subsequent explicit action
    // stops this parent and begins a fresh Sweep rather than inventing a
    // continuation from persisted receipt evidence.
    dropAllNativeContinuations();
    try {
      dependencies.nativeReview.cancelSweepReview(null);
    } catch {
      // AbortSignal fencing remains authoritative.
    }
  };

  const quote: SweepRuntime["quote"] = async (candidate, options = {}) => {
    const timeoutMs = options.timeoutMs ?? 30_000;
    if (
      !Number.isSafeInteger(timeoutMs) ||
      timeoutMs <= 0 ||
      timeoutMs > 30_000
    )
      fail("invalid-request");
    active(options.signal);
    const controller = new AbortController();
    activeControllers.add(controller);
    const abort = () => controller.abort();
    options.signal?.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(abort, timeoutMs);
    let rpc: RpcPort | undefined;
    try {
      const selection = snapshotSweepSelection(candidate);
      if (
        selection.tokens.length + (selection.includeNative ? 1 : 0) >
        MAX_SWEEP_CALLS
      )
        fail("invalid-request");
      await requireNativeCapability(dependencies, controller.signal);
      const authority = await selectedAuthority(
        dependencies,
        undefined,
        controller.signal,
      );
      if (
        selection.account !== authority.account.address ||
        selection.chainId !== authority.chain.id
      ) {
        fail("authority-changed");
      }
      rpc = createRpc(dependencies, authority.chain);
      activeRpcs.add(rpc);
      const observedAtMs = time(clock);
      const expiresAtMs = observedAtMs + MAX_EVIDENCE_TTL_MS;
      if (!Number.isSafeInteger(expiresAtMs)) fail("invalid-request");
      const observation = await observe(
        dependencies,
        rpc,
        selection,
        authority,
        { observedAtMs, expiresAtMs },
        controller.signal,
      );
      const binding = Object.freeze({
        selection,
        evidence: observation.evidence,
        authority: observation.authority,
      });
      bindings.set(observation.evidence.fingerprint, binding);
      while (bindings.size > MAX_BOUND_QUOTES) {
        const first = bindings.keys().next().value;
        if (typeof first === "string") bindings.delete(first);
        else break;
      }
      return Object.freeze({
        evidence: observation.evidence,
        configFingerprint: observation.authority.configFingerprint,
        tokenDecimals: Object.freeze(
          observation.calls.flatMap(({ token }) =>
            token === null ? [] : [token.decimals],
          ),
        ),
      });
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", abort);
      controller.abort();
      activeControllers.delete(controller);
      if (rpc) {
        rpc.cancelPending();
        activeRpcs.delete(rpc);
      }
    }
  };

  const currentContinuation = (
    sweepId: SweepOperationRecord["sweepId"],
    evidenceFingerprint: string,
    configFingerprint: string,
    callIndex: number,
  ) => {
    const continuation = continuations.get(sweepId);
    return continuation?.evidenceFingerprint === evidenceFingerprint &&
      continuation.configFingerprint === configFingerprint &&
      continuation.nextCallIndex === callIndex &&
      time(clock) < continuation.expiresAtMs
      ? continuation
      : undefined;
  };

  const createExecutionDependencies: SweepExecutionDependencyFactory = (
    candidate,
    options,
  ) => {
    const evidence = snapshotSweepEvidence(candidate.evidence);
    const binding = bindings.get(evidence.fingerprint);
    if (
      !binding ||
      candidate.configFingerprint !== binding.authority.configFingerprint ||
      evidence.fingerprint !== binding.evidence.fingerprint
    ) {
      fail("changed");
    }
    const rpc = createRpc(dependencies, binding.authority.chain);
    const submission = createSubmission(dependencies, binding.authority.chain);
    activeRpcs.add(rpc);
    const releaseRpc = () => {
      if (activeRpcs.delete(rpc)) rpc.cancelPending();
    };
    const guarded = async <T>(work: () => Promise<T>): Promise<T> => {
      try {
        return await work();
      } catch (error) {
        releaseRpc();
        throw error;
      }
    };
    let prepared:
      | Readonly<{
          readonly callIndex: number;
          readonly operationId: `txop:${string}`;
          readonly observation: Observation;
          readonly preflight: SweepNativeCallPreflight;
        }>
      | undefined;
    const timeoutMs = options.timeoutMs ?? 30_000;
    const nativeContinuation = Object.freeze({
      continuationSessionId({
        sweepId,
        evidenceFingerprint,
        configFingerprint,
        callIndex,
      }) {
        const continuation = currentContinuation(
          sweepId,
          evidenceFingerprint,
          configFingerprint,
          callIndex,
        );
        if (continuation) return continuation.continuationSessionId;
        const stale = continuations.get(sweepId);
        if (stale) dropNativeContinuation(stale.continuationSessionId);
        return null;
      },
      recordSignedContinuation({
        sweepId,
        evidenceFingerprint,
        configFingerprint,
        callIndex,
        callCount,
        continuationSessionId,
      }) {
        if (
          callIndex + 1 >= callCount ||
          continuationSessionId === null ||
          !SWEEP_CONTINUATION_SESSION_ID.test(continuationSessionId)
        ) {
          continuations.delete(sweepId);
          return;
        }
        continuations.set(
          sweepId,
          Object.freeze({
            sweepId,
            evidenceFingerprint,
            configFingerprint,
            nextCallIndex: callIndex + 1,
            expiresAtMs: evidence.expiresAtMs,
            continuationSessionId,
          }),
        );
      },
      clearContinuation(continuationSessionId) {
        dropNativeContinuation(continuationSessionId);
      },
      clearContinuations() {
        dropAllNativeContinuations();
      },
    } satisfies SweepNativeContinuationPort);
    const execution: SweepExecutionDependencies = {
      nowMs: clock,
      ...(options.signal ? { signal: options.signal } : {}),
      timeoutMs,
      cancelNativeReview: () =>
        dependencies.nativeReview.cancelSweepReview(
          prepared?.operationId ?? null,
        ),
      cancelConfiguredRpc: releaseRpc,
      submission: options.onSubmitting
        ? Object.freeze({
            getChainId: () => submission.getChainId(),
            getConfigFingerprint: () => submission.getConfigFingerprint(),
            cancelPending: () => submission.cancelPending(),
            submitExact: (
              input: Parameters<typeof submission.submitExact>[0],
            ) => {
              options.onSubmitting?.();
              return submission.submitExact(input);
            },
          })
        : submission,
      nativeReview: dependencies.nativeReview,
      nativeContinuation,
      async quote({ evidence: expected, callIndex, signal }) {
        return guarded(async () => {
          await requireNativeCapability(dependencies, signal);
          const current = await selectedAuthority(
            dependencies,
            binding.authority,
            signal,
          );
          const observation = await observe(
            dependencies,
            rpc,
            binding.selection,
            current,
            {
              observedAtMs: binding.evidence.observedAtMs,
              expiresAtMs: binding.evidence.expiresAtMs,
            },
            signal,
            { evidence: snapshotSweepEvidence(expected), callIndex },
          );
          prepared = undefined;
          return Object.freeze({
            evidence: observation.evidence,
            configFingerprint: current.configFingerprint,
          });
        });
      },
      async prepareReview({ evidence: expected, call, signal }) {
        return guarded(async () => {
          const current = await selectedAuthority(
            dependencies,
            binding.authority,
            signal,
          );
          const callIndex = call.index;
          const observation = await observe(
            dependencies,
            rpc,
            binding.selection,
            current,
            {
              observedAtMs: binding.evidence.observedAtMs,
              expiresAtMs: binding.evidence.expiresAtMs,
            },
            signal,
            { evidence: snapshotSweepEvidence(expected), callIndex },
          );
          const currentCall = observation.calls[0];
          if (!currentCall || currentCall.call.index !== callIndex)
            fail("changed");
          const createdAt = time(clock);
          const id = await operationId(randomBytes);
          const review: BeginTransactionReviewInput = Object.freeze({
            operationId: id,
            profile:
              call.kind === "erc20-transfer"
                ? ERC20_TRANSFER_TRANSACTION_PROFILE
                : NATIVE_TRANSFER_TRANSACTION_PROFILE,
            chainId: current.chain.id,
            configFingerprint: current.configFingerprint,
            preflightFingerprint: observation.evidence.fingerprint,
            signerId: current.account.id,
            signerAddress: current.account.address,
            unsignedTransaction: currentCall.unsignedTransaction,
            createdAt,
            updatedAt: createdAt,
          });
          const preflight = nativePreflight(
            observation,
            currentCall,
            callIndex,
          );
          prepared = Object.freeze({
            callIndex,
            operationId: id,
            observation,
            preflight,
          });
          return Object.freeze({ review, preflight });
        });
      },
      async finalCheck({ evidence: expected, callIndex, signal }) {
        return guarded(async () => {
          const prior = prepared;
          if (!prior || prior.callIndex !== callIndex) fail("changed");
          const current = await selectedAuthority(
            dependencies,
            binding.authority,
            signal,
          );
          const observation = await observe(
            dependencies,
            rpc,
            binding.selection,
            current,
            {
              observedAtMs: binding.evidence.observedAtMs,
              expiresAtMs: binding.evidence.expiresAtMs,
            },
            signal,
            {
              evidence: snapshotSweepEvidence(expected),
              callIndex,
              anchor: prior.observation.anchor,
            },
          );
          const currentCall = observation.calls[0];
          const currentPreflight = currentCall
            ? nativePreflight(observation, currentCall, callIndex)
            : undefined;
          if (
            !currentCall ||
            !currentPreflight ||
            JSON.stringify(currentPreflight, (_key, value) =>
              typeof value === "bigint" ? value.toString() : value,
            ) !==
              JSON.stringify(prior.preflight, (_key, value) =>
                typeof value === "bigint" ? value.toString() : value,
              )
          ) {
            fail("changed");
          }
          return Object.freeze({
            evidence: observation.evidence,
            configFingerprint: current.configFingerprint,
          });
        }).finally(releaseRpc);
      },
    };
    return Object.freeze(execution);
  };

  const loadSignedCall = async (
    shown: SweepOperationRecord,
    signal: AbortSignal,
  ) => {
    await requireNativeCapability(dependencies, signal);
    const sweep = await readSweepOperation(
      dependencies.database,
      shown.sweepId,
    );
    if (
      sweep?.recovery.status !== "await-explicit-exact-submission" ||
      shown.recovery.status !== "await-explicit-exact-submission" ||
      sweep.recovery.operationId !== shown.recovery.operationId ||
      sweep.recovery.transactionHash !== shown.recovery.transactionHash
    )
      fail("changed");
    const authority = await selectedAuthority(dependencies, undefined, signal);
    const operation = await readTransactionOperation(
      dependencies.database,
      sweep.recovery.operationId,
    );
    active(signal);
    if (
      sweep.evidence.account !== authority.account.address ||
      sweep.evidence.chainId !== authority.chain.id ||
      operation?.signerId !== authority.account.id
    )
      fail("authority-changed");
    if (
      operation.state !== "signed" ||
      operation.hash !== sweep.recovery.transactionHash
    )
      fail("changed");
    return { authority, operation, sweep, callIndex: sweep.recovery.nextIndex };
  };

  return Object.freeze<SweepRuntime>({
    quote,
    async executeCall(quote, sweepId, callIndex, options = {}) {
      await requireNativeCapability(dependencies, options.signal);
      const execution = createExecutionDependencies(quote, options);
      try {
        return await executeAdmittedSweepCall(
          dependencies.database,
          {
            sweepId,
            evidence: quote.evidence,
            configFingerprint: quote.configFingerprint,
            callIndex,
          },
          execution,
        );
      } finally {
        execution.cancelConfiguredRpc?.();
      }
    },
    canContinue(sweep) {
      const { nextIndex, status } = sweep.recovery;
      return (
        status === "stopped-requires-fresh-review" &&
        sweep.calls[nextIndex] === undefined &&
        currentContinuation(
          sweep.sweepId,
          sweep.evidence.fingerprint,
          sweep.configFingerprint,
          nextIndex,
        ) !== undefined
      );
    },
    async checkReceipt(sweepId, signal) {
      await requireNativeCapability(dependencies, signal);
      const { nonceConsumedOperationId } = await recoverAdmittedSweepOperations(
        {
          database: dependencies.database,
          createRpc: dependencies.createRpc ?? defaultRpc,
          nowMs: clock,
          signal,
          sweepId,
        },
      );
      const operation = await readSweepOperation(
        dependencies.database,
        sweepId,
      );
      active(signal);
      return { operation, nonceConsumedOperationId };
    },
    async submitSignedCall(shown, signal) {
      const { authority, sweep, callIndex } = await loadSignedCall(
        shown,
        signal,
      );
      if (sweep.configFingerprint !== authority.configFingerprint)
        fail("authority-changed");
      return submitAdmittedSweepCall(
        dependencies.database,
        { sweepId: sweep.sweepId, callIndex },
        {
          nowMs: clock,
          signal,
          submission: createSubmission(dependencies, authority.chain),
        },
      );
    },
    async discardSignedCall(sweep, signal) {
      const { operation } = await loadSignedCall(sweep, signal);
      await dependencies.database.withExclusiveTransactionAsync(async (tx) => {
        active(signal);
        await discardUnsubmittedTransactionInTransaction(tx, {
          operationId: operation.operationId,
          expectedUpdatedAt: operation.updatedAt,
          updatedAt: Math.max(time(clock), operation.updatedAt + 1),
        });
      });
      dropAllNativeContinuations();
    },
    cancel,
  });
}
