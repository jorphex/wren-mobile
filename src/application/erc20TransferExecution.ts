import type { Eip155ChainId } from "../domain/chain";
import { chainSigningProfile } from "../domain/chainSigningProfiles";
import type { SQLiteDatabase } from "expo-sqlite";
import { assessOutboundAddresses } from "./addressSafety";
import type { AddressSafetyHint } from "../domain/addressSafety";

import { readAccountRegistryInTransaction } from "../adapters/sqlite/accountRegistry";
import { readEvmChainRegistryInTransaction } from "../adapters/sqlite/chains";
import { listCustomErc20DefinitionsInTransaction } from "../adapters/sqlite/customErc20Definitions";
import { computeRpcConfigFingerprint } from "../adapters/rpc/router";
import {
  beginTransactionReview,
  consumeTransactionReviewForFeeEdit,
  ERC20_TRANSFER_TRANSACTION_PROFILE,
  interruptTransactionReview,
  readTransactionOperation,
  recordSignedTransaction,
  type TransactionOperation,
} from "../adapters/sqlite/transactionOperations";
import {
  encodeErc20TransferCalldata,
  createErc20TransferPreflightFromCompletedRail,
  type PersistedErc20TokenIdentity,
  type Erc20TransferPreflight,
} from "../domain/erc20TransferPreflight";
import {
  createErc20TransferSigningRequest,
  verifyErc20TransferSigningResult,
  type Erc20TransferSigningAuthorization,
  type Erc20TransferSigningRequest,
} from "../domain/erc20TransferExecution";
import {
  revalidateEip1559FeeEditPreparation,
  type Eip1559FeeEditPreparation,
} from "../domain/eip1559FeeEdit";
import { findReviewedTokenCatalogEntry } from "../domain/reviewedTokenCatalog";
import type { RpcPort, RpcReadSession } from "../ports/rpc";
import {
  buildErc20TransferContractCallFeeEditPreflight,
  buildErc20TransferContractCallPreflight,
} from "./contractCallPreflight";

export const ERC20_TRANSFER_EXECUTION_ENABLED: boolean = false;

export class Erc20TransferExecutionError extends Error {
  constructor(
    readonly code:
      | "invalid-request"
      | "token-unavailable"
      | "authority-changed"
      | "rpc-failed"
      | "storage-failed"
      | "preparation-timeout"
      | "review-expired"
      | "unavailable",
  ) {
    super(code);
    this.name = "Erc20TransferExecutionError";
  }
}

// React Native's AbortController does not retain abort reasons.
const executionAbortReasons = new WeakMap<
  AbortSignal,
  Erc20TransferExecutionError
>();

export interface Erc20TransferExecutionInput {
  readonly signerId: string;
  readonly expectedChainId?: Eip155ChainId;
  readonly contractAddress: string;
  readonly recipient: string;
  readonly amountBaseUnits: bigint;
}

export interface Erc20TransferNativePort {
  readonly showsAddressSafety?: boolean;
  erc20Transfer(
    request: Erc20TransferSigningRequest,
    addressSafety?: readonly AddressSafetyHint[],
  ): Promise<unknown>;
  /** Exact operation-scoped native interruption; never a vault-wide lock. */
  cancelErc20Transfer?(operationId: string): Promise<void>;
}

export interface Erc20TransferExecutionOptions {
  readonly randomBytes: (length: number) => Promise<Uint8Array>;
  readonly nowMs?: () => number;
  /** Caller cancellation must fence native review and any late completion. */
  readonly signal?: AbortSignal;
  /** Explicit caller deadline covers the whole operation; default review uses evidence expiry. */
  readonly timeoutMs?: number;
  /** Rechecks live authority immediately before native signer invocation. */
  readonly beforeNativeSigning?: () => Promise<void>;
}

interface Erc20TransferPreflightOptions {
  readonly nowMs?: () => number;
  readonly signal?: AbortSignal;
}

// Token preparation performs the ordinary contract rail plus two balance
// reads and, on Base, an exact L1 data-fee call. Keep the whole-flow fence
// aligned with the native evidence TTL instead of consuming half of that
// review window before the protected presenter can open.
const EXECUTION_TIMEOUT_MS = 60_000;

function balanceCall(account: string): `0x${string}` {
  return `0x70a08231${account.slice(2).toLowerCase().padStart(64, "0")}`;
}

function parseBalance(value: unknown): bigint {
  if (typeof value !== "string" || !/^0x[0-9a-f]{64}$/.test(value)) {
    throw new Erc20TransferExecutionError("rpc-failed");
  }
  return BigInt(value);
}

async function selectedToken(
  database: SQLiteDatabase,
  rpc: RpcPort,
  input: Erc20TransferExecutionInput,
  signal?: AbortSignal,
): Promise<{
  readonly signerAddress: string;
  readonly chainId: Eip155ChainId;
  readonly token: PersistedErc20TokenIdentity;
}> {
  assertExecutionActive(signal);
  let result:
    | {
        readonly signerAddress: string;
        readonly chainId: Eip155ChainId;
        readonly token: PersistedErc20TokenIdentity;
      }
    | undefined;
  try {
    await database.withExclusiveTransactionAsync(async (transaction) => {
      assertExecutionActive(signal);
      const account = (await readAccountRegistryInTransaction(transaction))
        .selected;
      const chains = await readEvmChainRegistryInTransaction(transaction);
      assertExecutionActive(signal);
      if (
        !account ||
        account.type === "watch" ||
        account.id !== input.signerId ||
        (input.expectedChainId !== undefined &&
          input.expectedChainId !== chains.selected.id) ||
        !chainSigningProfile(chains.selected.id, "erc20-transfer")
      )
        throw new Erc20TransferExecutionError("authority-changed");
      const configFingerprint = computeRpcConfigFingerprint({
        chainId: chains.selected.id,
        endpoints: chains.selected.rpcEndpoints,
      });
      if (
        rpc.getChainId() !== chains.selected.id ||
        rpc.getConfigFingerprint() !== configFingerprint
      ) {
        throw new Erc20TransferExecutionError("authority-changed");
      }
      // A reviewed identity must supersede an older custom observation of the
      // same contract. Long-lived profiles can legitimately contain a custom
      // record from before a token entered the bundled catalog; that historical
      // RPC fingerprint is presentation history, not authority to shadow the
      // stronger current catalog identity or block its Send path.
      const catalog = findReviewedTokenCatalogEntry(
        chains.selected.id,
        input.contractAddress,
      );
      if (catalog) {
        result = Object.freeze({
          signerAddress: account.address,
          chainId: chains.selected.id,
          token: Object.freeze({
            source: "reviewed-catalog" as const,
            chainId: chains.selected.id,
            contractAddress: catalog.definition.contractAddress,
            decimals: catalog.definition.decimals,
            catalogRevision: catalog.catalogRevision,
            catalogSource: catalog.catalogSource,
          }),
        });
        return;
      }
      const customs =
        await listCustomErc20DefinitionsInTransaction(transaction);
      assertExecutionActive(signal);
      const custom = customs.find(
        (entry) =>
          entry.observation.definition.chainId === chains.selected.id &&
          entry.observation.definition.contractAddress.toLowerCase() ===
            input.contractAddress.toLowerCase(),
      );
      if (custom) {
        if (custom.observation.configFingerprint !== configFingerprint) {
          throw new Erc20TransferExecutionError("authority-changed");
        }
        result = Object.freeze({
          signerAddress: account.address,
          chainId: chains.selected.id,
          token: Object.freeze({
            source: "custom" as const,
            chainId: chains.selected.id,
            contractAddress: custom.observation.definition.contractAddress,
            decimals: custom.observation.definition.decimals,
            evidenceFingerprint: custom.observation.evidenceFingerprint,
            updatedAtMs: custom.updatedAtMs,
          }),
        });
        return;
      }
      throw new Erc20TransferExecutionError("token-unavailable");
    });
  } catch (error) {
    if (error instanceof Erc20TransferExecutionError) throw error;
    throw new Erc20TransferExecutionError("storage-failed");
  }
  assertExecutionActive(signal);
  if (!result) throw new Erc20TransferExecutionError("authority-changed");
  return result;
}

async function tokenBalances(
  rpc: RpcPort,
  token: PersistedErc20TokenIdentity,
  account: string,
  anchor: Readonly<{ number: bigint; hash: string }>,
  signal?: AbortSignal,
): Promise<Readonly<{ anchored: bigint; pending: bigint; after: bigint }>> {
  let session: RpcReadSession | undefined;
  try {
    assertExecutionActive(signal);
    session = await rpc.openReadSession(["eth_call", "eth_getBlockByNumber"]);
    const call = Object.freeze({
      to: token.contractAddress,
      data: balanceCall(account),
    });
    const selector = Object.freeze({
      blockHash: anchor.hash,
      requireCanonical: true,
    });
    const [anchored, pending] = await Promise.all([
      session.request("eth_call", [call, selector]),
      session.request("eth_call", [call, "pending"]),
    ]);
    assertExecutionActive(signal);
    const current = await session.request("eth_getBlockByNumber", [
      `0x${anchor.number.toString(16)}`,
      false,
    ]);
    assertExecutionActive(signal);
    if (
      !current ||
      typeof current !== "object" ||
      Array.isArray(current) ||
      Object.getOwnPropertyDescriptor(current, "hash")?.value !== anchor.hash
    )
      throw new Erc20TransferExecutionError("rpc-failed");
    return Object.freeze({
      anchored: parseBalance(anchored),
      pending: parseBalance(pending),
      after: 0n,
    });
  } catch (error) {
    assertExecutionActive(signal);
    if (error instanceof Erc20TransferExecutionError) throw error;
    throw new Erc20TransferExecutionError("rpc-failed");
  } finally {
    session?.close();
  }
}

/**
 * Production-owned builder seam. The capability is intentionally dormant, so
 * it rejects before reading authority, opening RPC, writing an outbox row, or
 * crossing the native boundary. This keeps WC/generic contract-call requests
 * outside ERC-20 execution intake until native provenance-union admission is
 * complete.
 */
export async function buildProductionErc20TransferPreflight(
  database: SQLiteDatabase,
  rpc: RpcPort,
  input: Erc20TransferExecutionInput,
  qualificationBuild = false,
): Promise<Erc20TransferPreflight> {
  if (
    ERC20_TRANSFER_EXECUTION_ENABLED !== true &&
    qualificationBuild !== true
  ) {
    throw new Erc20TransferExecutionError("unavailable");
  }
  return buildAdmittedErc20TransferPreflight(database, rpc, input);
}

/** Testable post-admission builder; production reaches it only through false gate. */
async function buildAdmittedErc20TransferPreflightForFeePolicy(
  database: SQLiteDatabase,
  rpc: RpcPort,
  input: Erc20TransferExecutionInput,
  feeEditCandidate?: unknown,
  options: Erc20TransferPreflightOptions = {},
): Promise<Erc20TransferPreflight> {
  assertExecutionActive(options.signal);
  if (
    !input ||
    typeof input !== "object" ||
    typeof input.amountBaseUnits !== "bigint" ||
    input.amountBaseUnits < 0n
  ) {
    throw new Erc20TransferExecutionError("invalid-request");
  }
  const initial = await selectedToken(database, rpc, input, options.signal);
  const data = encodeErc20TransferCalldata({
    recipient: input.recipient,
    amount: input.amountBaseUnits,
  });
  const evaluatedAt = now(options.nowMs ?? Date.now);
  const authority = Object.freeze({
    requestIdentity: "erc20-transfer",
    approvedChainId: initial.chainId,
    approvedAccount: initial.signerAddress,
    expiresAt: Math.floor(evaluatedAt / 1000) + 60,
  });
  const params = Object.freeze([
    Object.freeze({
      version: "2.0.0",
      chainId: `0x${BigInt(initial.chainId.slice(7)).toString(16)}`,
      atomicRequired: false,
      from: initial.signerAddress,
      calls: Object.freeze([
        Object.freeze({
          to: initial.token.contractAddress,
          value: "0x0",
          data,
        }),
      ]),
    }),
  ]);
  const rail =
    feeEditCandidate === undefined
      ? await buildErc20TransferContractCallPreflight(
          database,
          rpc,
          authority,
          params,
          {
            nowMs: () => evaluatedAt,
            ...(options.signal ? { signal: options.signal } : {}),
          },
        )
      : await buildErc20TransferContractCallFeeEditPreflight(
          database,
          rpc,
          authority,
          params,
          feeEditCandidate,
          {
            nowMs: () => evaluatedAt,
            ...(options.signal ? { signal: options.signal } : {}),
          },
        );
  assertExecutionActive(options.signal);
  const balances = await tokenBalances(
    rpc,
    initial.token,
    initial.signerAddress,
    rail.evidence.block,
    options.signal,
  );
  if (
    balances.anchored < input.amountBaseUnits ||
    balances.pending < input.amountBaseUnits
  ) {
    throw new Erc20TransferExecutionError("rpc-failed");
  }
  const final = await selectedToken(database, rpc, input, options.signal);
  if (
    final.signerAddress !== initial.signerAddress ||
    JSON.stringify(final.token) !== JSON.stringify(initial.token)
  ) {
    throw new Erc20TransferExecutionError("authority-changed");
  }
  return createErc20TransferPreflightFromCompletedRail({
    token: initial.token,
    transfer: { recipient: input.recipient, amount: input.amountBaseUnits },
    tokenBalance: {
      ...balances,
      after: balances.pending - input.amountBaseUnits,
    },
    rail,
  });
}

/** Testable automatic-fee builder; production reaches it only through its gate. */
export function buildAdmittedErc20TransferPreflight(
  database: SQLiteDatabase,
  rpc: RpcPort,
  input: Erc20TransferExecutionInput,
  options: Erc20TransferPreflightOptions = {},
): Promise<Erc20TransferPreflight> {
  return buildAdmittedErc20TransferPreflightForFeePolicy(
    database,
    rpc,
    input,
    undefined,
    options,
  );
}

/** Fresh ERC-20 evidence for one already-reviewed, immutable user fee pair. */
export function buildAdmittedErc20TransferFeeEditPreflight(
  database: SQLiteDatabase,
  rpc: RpcPort,
  input: Erc20TransferExecutionInput,
  feeEditCandidate: unknown,
  options: Erc20TransferPreflightOptions = {},
): Promise<Erc20TransferPreflight> {
  return buildAdmittedErc20TransferPreflightForFeePolicy(
    database,
    rpc,
    input,
    feeEditCandidate,
    options,
  );
}

/** Independent JS admission; it must stay literal false until native is ready. */
export async function executeProductionErc20Transfer(
  database: SQLiteDatabase,
  rpc: RpcPort,
  native: Erc20TransferNativePort,
  input: Erc20TransferExecutionInput,
  options: Erc20TransferExecutionOptions & {
    readonly qualificationBuild: boolean;
  },
): Promise<Erc20TransferSigningAuthorization> {
  if (
    ERC20_TRANSFER_EXECUTION_ENABLED !== true &&
    options.qualificationBuild !== true
  ) {
    throw new Erc20TransferExecutionError("unavailable");
  }
  return executeAdmittedErc20Transfer(database, rpc, native, input, options);
}

function now(nowMs: () => number): number {
  const value = nowMs();
  if (!Number.isSafeInteger(value) || value <= 0)
    throw new Erc20TransferExecutionError("invalid-request");
  return value;
}

function matchesFeeEditSource(
  preparation: Eip1559FeeEditPreparation,
  source: Awaited<ReturnType<typeof readTransactionOperation>>,
): source is NonNullable<Awaited<ReturnType<typeof readTransactionOperation>>> {
  return (
    source !== null &&
    source.state === "reviewing" &&
    source.operationId === preparation.source.operationId &&
    source.profile === preparation.source.profile &&
    source.chainId === preparation.source.chainId &&
    source.configFingerprint === preparation.source.configFingerprint &&
    source.preflightFingerprint === preparation.source.preflightFingerprint &&
    source.signerId === preparation.source.signerId &&
    source.signerAddress === preparation.source.signerAddress &&
    source.unsignedTransaction === preparation.source.unsignedTransaction &&
    source.createdAt === preparation.source.createdAt &&
    source.updatedAt === preparation.source.updatedAt
  );
}

async function currentFeeEdit(
  database: SQLiteDatabase,
  candidate: unknown,
  nowMs: () => number,
): Promise<
  Readonly<{
    preparation: Eip1559FeeEditPreparation;
    source: NonNullable<Awaited<ReturnType<typeof readTransactionOperation>>>;
  }>
> {
  let preparation: Eip1559FeeEditPreparation;
  try {
    preparation = revalidateEip1559FeeEditPreparation(candidate);
    if (
      preparation.source.profile !== "erc20-transfer-type2-v1" ||
      nowMs() >= preparation.expiresAtMs
    ) {
      throw new Error("fee edit");
    }
  } catch {
    throw new Erc20TransferExecutionError("invalid-request");
  }
  const source = await readStoredOperation(
    database,
    preparation.source.operationId,
  );
  if (!matchesFeeEditSource(preparation, source)) {
    throw new Erc20TransferExecutionError("authority-changed");
  }
  return Object.freeze({ preparation, source });
}

async function operationId(
  randomBytes: Erc20TransferExecutionOptions["randomBytes"],
): Promise<`txop:${string}`> {
  let value: Uint8Array;
  try {
    value = await randomBytes(16);
  } catch {
    throw new Erc20TransferExecutionError("invalid-request");
  }
  if (!(value instanceof Uint8Array) || value.length !== 16)
    throw new Erc20TransferExecutionError("invalid-request");
  return `txop:${[...value].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

function assertExecutionActive(signal: AbortSignal | undefined): void {
  try {
    if (signal?.aborted)
      throw (
        executionAbortReasons.get(signal) ??
        new Erc20TransferExecutionError("unavailable")
      );
  } catch (error) {
    if (error instanceof Erc20TransferExecutionError) throw error;
    throw new Erc20TransferExecutionError("invalid-request");
  }
}

function executionLifecycle(options: Erc20TransferExecutionOptions): Readonly<{
  signal: AbortSignal;
  enterReview: (expiresAtMs: number) => void;
  dispose: () => void;
}> {
  const timeoutMs = options.timeoutMs ?? EXECUTION_TIMEOUT_MS;
  if (
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs <= 0 ||
    timeoutMs > EXECUTION_TIMEOUT_MS
  ) {
    throw new Erc20TransferExecutionError("invalid-request");
  }
  try {
    const deadline = new AbortController();
    const abort = (reason: Erc20TransferExecutionError) => {
      if (deadline.signal.aborted) return;
      executionAbortReasons.set(deadline.signal, reason);
      deadline.abort();
    };
    const relayAbort = () => deadline.abort();
    options.signal?.addEventListener("abort", relayAbort, { once: true });
    if (options.signal?.aborted) deadline.abort();
    let timer = setTimeout(
      () =>
        abort(
          new Erc20TransferExecutionError(
            options.timeoutMs === undefined
              ? "preparation-timeout"
              : "unavailable",
          ),
        ),
      timeoutMs,
    );
    return Object.freeze({
      signal: deadline.signal,
      enterReview: (expiresAtMs: number) => {
        assertExecutionActive(deadline.signal);
        // Explicit caller limits remain whole-operation cancellation fences.
        if (options.timeoutMs !== undefined) return;
        const remaining = expiresAtMs - now(options.nowMs ?? Date.now);
        if (!Number.isSafeInteger(remaining) || remaining <= 0) {
          throw new Erc20TransferExecutionError("review-expired");
        }
        clearTimeout(timer);
        // Native review expires on its own evidence clock. The extra second
        // permits its unsigned expiry result to return; stale signatures remain rejected.
        timer = setTimeout(
          () => abort(new Erc20TransferExecutionError("review-expired")),
          Math.min(60_000, remaining) + 1_000,
        );
      },
      dispose: () => {
        clearTimeout(timer);
        options.signal?.removeEventListener("abort", relayAbort);
      },
    });
  } catch {
    throw new Erc20TransferExecutionError("invalid-request");
  }
}

function bindRpcCancellation(rpc: RpcPort, signal: AbortSignal): () => void {
  const cancel = () => {
    try {
      rpc.cancelPending();
    } catch {
      // Cancellation is a fence even if a transport cannot be interrupted.
    }
  };
  signal.addEventListener("abort", cancel, { once: true });
  if (signal.aborted) cancel();
  return () => signal.removeEventListener("abort", cancel);
}

async function awaitNativeResult<T>(
  work: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  assertExecutionActive(signal);
  let rejectAbort: ((reason: unknown) => void) | undefined;
  const aborted = new Promise<never>((_resolve, reject) => {
    rejectAbort = reject;
  });
  const onAbort = () =>
    rejectAbort?.(
      executionAbortReasons.get(signal) ??
        new Erc20TransferExecutionError("unavailable"),
    );
  signal.addEventListener("abort", onAbort, { once: true });
  // The native promise can settle after cancellation; observing it prevents an
  // ignored rejection while the raced result remains non-authoritative.
  void work.catch(() => undefined);
  try {
    return await Promise.race([work, aborted]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

function bindNativeCancellation(
  native: Erc20TransferNativePort,
  operationId: string,
  signal: AbortSignal,
): () => void {
  const cancel = () => {
    try {
      void native.cancelErc20Transfer?.(operationId).catch(() => undefined);
    } catch {
      // The caller-owned abort fence remains authoritative.
    }
  };
  signal.addEventListener("abort", cancel, { once: true });
  if (signal.aborted) cancel();
  return () => signal.removeEventListener("abort", cancel);
}

function terminalUpdatedAt(nowMs: () => number, previous: number): number {
  try {
    return Math.max(now(nowMs), previous + 1);
  } catch {
    return previous + 1;
  }
}

async function readStoredOperation(
  database: SQLiteDatabase,
  id: string,
): Promise<Awaited<ReturnType<typeof readTransactionOperation>>> {
  try {
    return await readTransactionOperation(database, id);
  } catch {
    throw new Erc20TransferExecutionError("storage-failed");
  }
}

async function interruptStoredReview(
  database: SQLiteDatabase,
  input: Parameters<typeof interruptTransactionReview>[1],
): Promise<void> {
  try {
    await interruptTransactionReview(database, input);
  } catch {
    throw new Erc20TransferExecutionError("storage-failed");
  }
}

function matchesReview(
  review: TransactionOperation,
  request: Erc20TransferSigningRequest,
  createdAt: number,
): boolean {
  return (
    review.state === "reviewing" &&
    review.profile === ERC20_TRANSFER_TRANSACTION_PROFILE &&
    review.operationId === request.operationId &&
    review.chainId === request.chain.id &&
    review.configFingerprint === request.configFingerprint &&
    review.preflightFingerprint === request.preflightReviewFingerprint &&
    review.signerId === request.signer.id &&
    review.signerAddress === request.signer.address &&
    review.unsignedTransaction === request.transaction.unsignedSerialized &&
    review.createdAt === createdAt &&
    review.updatedAt === createdAt
  );
}

async function executeClaimedErc20Transfer(
  database: SQLiteDatabase,
  native: Erc20TransferNativePort,
  preflight: Erc20TransferPreflight,
  id: `txop:${string}`,
  options: Readonly<{
    readonly nowMs: () => number;
    readonly signal: AbortSignal;
    readonly enterReview: (expiresAtMs: number) => void;
    readonly beforeNativeSigning?: () => Promise<void>;
  }>,
  createdAt = now(options.nowMs),
  admittedReview?: TransactionOperation,
): Promise<Erc20TransferSigningAuthorization> {
  let request: Erc20TransferSigningRequest;
  try {
    request = createErc20TransferSigningRequest(preflight, id, createdAt);
  } catch (error) {
    if (admittedReview) {
      await interruptStoredReview(database, {
        operationId: id,
        expectedUpdatedAt: admittedReview.updatedAt,
        updatedAt: terminalUpdatedAt(options.nowMs, admittedReview.updatedAt),
      });
    }
    throw error;
  }
  let reviewing = admittedReview;
  if (!reviewing) {
    try {
      reviewing = await beginTransactionReview(database, {
        operationId: id,
        profile: ERC20_TRANSFER_TRANSACTION_PROFILE,
        chainId: request.chain.id,
        configFingerprint: request.configFingerprint,
        preflightFingerprint: request.preflightReviewFingerprint,
        signerId: request.signer.id,
        signerAddress: request.signer.address,
        unsignedTransaction: request.transaction.unsignedSerialized,
        createdAt,
        updatedAt: createdAt,
      });
    } catch {
      throw new Erc20TransferExecutionError("storage-failed");
    }
  }
  if (!matchesReview(reviewing, request, createdAt)) {
    await interruptStoredReview(database, {
      operationId: id,
      expectedUpdatedAt: reviewing.updatedAt,
      updatedAt: terminalUpdatedAt(options.nowMs, reviewing.updatedAt),
    });
    throw new Erc20TransferExecutionError("authority-changed");
  }

  let result: Erc20TransferSigningAuthorization;
  const unbindNativeCancellation = bindNativeCancellation(
    native,
    id,
    options.signal,
  );
  try {
    assertExecutionActive(options.signal);
    const addressSafety = native.showsAddressSafety
      ? await assessOutboundAddresses(
          database,
          request.signer.id,
          [request.transfer.recipient, request.token.contractAddress],
          createdAt,
        )
      : undefined;
    assertExecutionActive(options.signal);
    await options.beforeNativeSigning?.();
    assertExecutionActive(options.signal);
    options.enterReview(request.evidenceExpiresAtMs);
    const nativeResult = await awaitNativeResult(
      native.erc20Transfer(request, addressSafety),
      options.signal,
    );
    assertExecutionActive(options.signal);
    result = verifyErc20TransferSigningResult(
      request,
      nativeResult,
      options.nowMs,
    );
    assertExecutionActive(options.signal);
  } catch (error) {
    await interruptStoredReview(database, {
      operationId: id,
      expectedUpdatedAt: reviewing.updatedAt,
      updatedAt: terminalUpdatedAt(options.nowMs, reviewing.updatedAt),
    });
    throw error;
  } finally {
    unbindNativeCancellation();
  }

  const updatedAt = terminalUpdatedAt(options.nowMs, reviewing.updatedAt);
  if (result.outcome !== "signed") {
    await interruptStoredReview(database, {
      operationId: id,
      expectedUpdatedAt: reviewing.updatedAt,
      updatedAt,
    });
    return result;
  }
  try {
    await recordSignedTransaction(database, {
      operationId: id,
      expectedUpdatedAt: reviewing.updatedAt,
      rawTransaction: result.rawTransaction,
      hash: result.transactionHash,
      updatedAt,
    });
  } catch {
    throw new Erc20TransferExecutionError("storage-failed");
  }
  return result;
}

/**
 * Full dormant execution path, independently injectable for tests. Production
 * callers must use `executeProductionErc20Transfer`, whose literal-false gate
 * rejects before this builder, the durable outbox, or native signing.
 */
export async function executeAdmittedErc20Transfer(
  database: SQLiteDatabase,
  rpc: RpcPort,
  native: Erc20TransferNativePort,
  input: Erc20TransferExecutionInput,
  options: Erc20TransferExecutionOptions,
): Promise<Erc20TransferSigningAuthorization> {
  const clock = options.nowMs ?? Date.now;
  const lifecycle = executionLifecycle(options);
  const unbindRpcCancellation = bindRpcCancellation(rpc, lifecycle.signal);
  try {
    assertExecutionActive(lifecycle.signal);
    const preflight = await buildAdmittedErc20TransferPreflight(
      database,
      rpc,
      input,
      { nowMs: clock, signal: lifecycle.signal },
    );
    assertExecutionActive(lifecycle.signal);
    const createdAt = now(clock);
    const id = await operationId(options.randomBytes);
    assertExecutionActive(lifecycle.signal);
    if (await readStoredOperation(database, id))
      throw new Erc20TransferExecutionError("authority-changed");
    return await executeClaimedErc20Transfer(
      database,
      native,
      preflight,
      id,
      {
        nowMs: clock,
        signal: lifecycle.signal,
        enterReview: lifecycle.enterReview,
        ...(options.beforeNativeSigning
          ? { beforeNativeSigning: options.beforeNativeSigning }
          : {}),
      },
      createdAt,
    );
  } finally {
    unbindRpcCancellation();
    lifecycle.dispose();
  }
}

/**
 * Admitted-only fee-edit seam. It atomically retires one source review before
 * admitting its distinct successor, then applies the same caller cancellation,
 * bounded deadline, and just-in-time authority fence as the ordinary rail.
 */
export async function executeAdmittedErc20TransferFeeEdit(
  database: SQLiteDatabase,
  rpc: RpcPort,
  native: Erc20TransferNativePort,
  input: Erc20TransferExecutionInput,
  feeEditCandidate: unknown,
  options: Erc20TransferExecutionOptions,
): Promise<Erc20TransferSigningAuthorization> {
  const clock = options.nowMs ?? Date.now;
  const lifecycle = executionLifecycle(options);
  const unbindRpcCancellation = bindRpcCancellation(rpc, lifecycle.signal);
  try {
    assertExecutionActive(lifecycle.signal);
    const source = await currentFeeEdit(database, feeEditCandidate, clock);
    assertExecutionActive(lifecycle.signal);
    const preflight = await buildAdmittedErc20TransferFeeEditPreflight(
      database,
      rpc,
      input,
      source.preparation,
      { nowMs: clock, signal: lifecycle.signal },
    );
    if (
      preflight.rail.evidence.feeEdit?.fingerprint !==
        source.preparation.fingerprint ||
      now(clock) >= source.preparation.expiresAtMs
    ) {
      throw new Erc20TransferExecutionError("authority-changed");
    }
    const createdAt = now(clock);
    const id = await operationId(options.randomBytes);
    assertExecutionActive(lifecycle.signal);
    if (await readStoredOperation(database, id))
      throw new Erc20TransferExecutionError("authority-changed");
    const request = createErc20TransferSigningRequest(preflight, id, createdAt);
    let reviewing: TransactionOperation;
    try {
      const consumed = await consumeTransactionReviewForFeeEdit(database, {
        source: source.source,
        sourceUpdatedAt: Math.max(now(clock), source.source.updatedAt + 1),
        successor: {
          operationId: id,
          profile: ERC20_TRANSFER_TRANSACTION_PROFILE,
          chainId: request.chain.id,
          configFingerprint: request.configFingerprint,
          preflightFingerprint: request.preflightReviewFingerprint,
          signerId: request.signer.id,
          signerAddress: request.signer.address,
          unsignedTransaction: request.transaction.unsignedSerialized,
          createdAt,
          updatedAt: createdAt,
        },
      });
      reviewing = consumed.successor;
    } catch {
      throw new Erc20TransferExecutionError("authority-changed");
    }
    return await executeClaimedErc20Transfer(
      database,
      native,
      preflight,
      id,
      {
        nowMs: clock,
        signal: lifecycle.signal,
        enterReview: lifecycle.enterReview,
        ...(options.beforeNativeSigning
          ? { beforeNativeSigning: options.beforeNativeSigning }
          : {}),
      },
      createdAt,
      reviewing,
    );
  } finally {
    unbindRpcCancellation();
    lifecycle.dispose();
  }
}
