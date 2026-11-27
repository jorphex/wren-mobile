import type { SQLiteDatabase } from "expo-sqlite";
import { Interface } from "ethers";

import { computeRpcConfigFingerprint, RpcRouter } from "../adapters/rpc/router";
import { createRawTransactionSubmissionAdapter } from "../adapters/rpc/rawTransactionSubmission";
import { readAccountRegistryInTransaction } from "../adapters/sqlite/accountRegistry";
import { readEvmChainRegistryInTransaction } from "../adapters/sqlite/chains";
import { transactionRpcReference } from "../adapters/sqlite/transactionOperations";
import {
  createTransactionReplacementRepository,
  listTransactionReplacementAttempts,
  recoverRestoredTransactionReplacementAttempts,
  type TransactionReplacementAttempt,
  type TransactionReplacementLineage,
} from "../adapters/sqlite/transactionReplacement";
import type { SecretAccount } from "../domain/account";
import type { EvmChainConfig } from "../domain/chain";
import {
  createEip1559Envelope,
  deriveEip1559ReplacementFees,
  editEip1559EnvelopeFees,
  type Eip1559Envelope,
} from "../domain/eip1559Envelope";
import { OP_STACK_GAS_PRICE_ORACLE } from "../domain/opStackFee";
import { deriveEip1559FeeInput } from "../domain/nativeTransferPreflight";
import type { ExactRawTransactionSubmissionPort } from "../ports/rawTransactionSubmission";
import type { RpcPort, RpcReadSession } from "../ports/rpc";
import type { VaultStatus } from "../ports/vault";
import {
  prepareTransactionReplacement,
  reconcileTransactionReplacement,
  retryUncertainTransactionReplacement,
  reviewAndSignTransactionReplacement,
  submitTransactionReplacement,
  type PrepareTransactionReplacementResult,
  type ReconcileTransactionReplacementResult,
  type SignTransactionReplacementResult,
  type SubmitTransactionReplacementResult,
  type TransactionReplacementAuthorityPort,
  type TransactionReplacementNativeReviewPort,
  type TransactionReplacementPreflightPort,
  type TransactionReplacementReceiptPort,
  type TransactionReplacementSubmissionPort,
} from "./transactionReplacement";
import type { NativeAuthorityCoordinator } from "./nativeAuthorityCoordinator";
import { readPersistedVaultReconciliationSnapshot } from "./nativeSecretAccountAdmission";

/** Deliberately literal false in ordinary distributions. */
export const TRANSACTION_REPLACEMENT_RUNTIME_ENABLED: boolean = false;

const HASH = /^0x[0-9a-f]{64}$/u;
const QUANTITY = /^0x(?:0|[1-9a-f][0-9a-f]{0,63})$/u;
const PREFLIGHT_METHODS = Object.freeze([
  "eth_chainId",
  "eth_getBlockByNumber",
  "eth_getTransactionReceipt",
  "eth_getTransactionCount",
  "eth_getBalance",
  "eth_feeHistory",
  "eth_estimateGas",
  "eth_call",
]);
const OP_STACK_ORACLE_INTERFACE = new Interface([
  "function getL1Fee(bytes _data) view returns (uint256)",
]);
const RECEIPT_METHODS = Object.freeze([
  "eth_getTransactionReceipt",
  "eth_getBlockByNumber",
]);

async function qualificationRandomBytes(size: number): Promise<Uint8Array> {
  // Keep the Expo native module outside ordinary builds and Node qualification
  // tests; callers can inject deterministic bytes for qualification harnesses.
  const { getRandomBytesAsync } = await import("expo-crypto");
  return getRandomBytesAsync(size);
}

export type TransactionReplacementRuntimeErrorCode =
  "unavailable" | "authority-changed" | "rpc-invalid" | "cancelled";

export class TransactionReplacementRuntimeError extends Error {
  constructor(readonly code: TransactionReplacementRuntimeErrorCode) {
    super(`Transaction replacement runtime failed: ${code}`);
    this.name = "TransactionReplacementRuntimeError";
  }
}

export interface TransactionReplacementRuntimeDependencies {
  readonly database: SQLiteDatabase;
  readonly nowMs?: () => number;
  readonly randomBytes?: (size: number) => Promise<Uint8Array>;
  readonly native: TransactionReplacementNativeReviewPort & {
    getStatus(): Promise<VaultStatus>;
  };
  readonly nativeAuthority: NativeAuthorityCoordinator;
  readonly createRpc?: (chain: EvmChainConfig) => RpcPort;
  readonly createSubmission?: (
    chain: EvmChainConfig,
  ) => ExactRawTransactionSubmissionPort;
  /** Qualification-test seam; production always re-reads the local registry. */
  readonly readCurrentAuthority?: (
    chainId: string,
    signal?: AbortSignal,
  ) => Promise<Readonly<{ account: SecretAccount; chain: EvmChainConfig }>>;
  /** Qualification-test seam; production reads the durable local attempt set. */
  readonly readAttempts?: (
    lineageId: string,
  ) => Promise<readonly TransactionReplacementAttempt[]>;
  /** Reads the exact persisted enabled chain for receipt-only recovery; this
   * deliberately does not mean the user's currently selected chain. */
  readonly readConfiguredChain?: (
    input: Readonly<{
      chainId: string;
      configFingerprint: string;
    }>,
  ) => Promise<EvmChainConfig>;
}

export interface TransactionReplacementRuntime {
  readonly authority: TransactionReplacementAuthorityPort;
  readonly preflight: TransactionReplacementPreflightPort;
  readonly nativeReview: TransactionReplacementNativeReviewPort;
  readonly receipt: TransactionReplacementReceiptPort;
  prepare(
    input: Readonly<{
      originalOperationId: unknown;
      replacementKind: "speed-up" | "cancel";
      signal?: AbortSignal;
    }>,
  ): Promise<PrepareTransactionReplacementResult>;
  review(
    input: Readonly<{
      attemptId: unknown;
      signal?: AbortSignal;
    }>,
  ): Promise<SignTransactionReplacementResult>;
  submit(
    input: Readonly<{
      attemptId: unknown;
      signal?: AbortSignal;
    }>,
  ): Promise<SubmitTransactionReplacementResult>;
  retryUncertain(
    input: Readonly<{
      attemptId: unknown;
      signal?: AbortSignal;
    }>,
  ): Promise<SubmitTransactionReplacementResult>;
  reconcile(
    input: Readonly<{
      attemptId: unknown;
      signal?: AbortSignal;
    }>,
  ): Promise<ReconcileTransactionReplacementResult>;
  recoverAfterRestart(): Promise<readonly TransactionReplacementAttempt[]>;
}

type AuthorityPortInput = Parameters<
  TransactionReplacementAuthorityPort["readReplacementAuthority"]
>[0];
type PreflightPortInput = Parameters<
  TransactionReplacementPreflightPort["observeReplacement"]
>[0];
type NativeReviewPortInput = Parameters<
  TransactionReplacementNativeReviewPort["reviewReplacement"]
>[0];
type SubmissionPortInput = Parameters<
  TransactionReplacementSubmissionPort["submitReplacement"]
>[0];
type ReceiptPortInput = Parameters<
  TransactionReplacementReceiptPort["getReplacementReceipt"]
>[0];
type RuntimePrepareInput = Parameters<
  TransactionReplacementRuntime["prepare"]
>[0];
type RuntimeAttemptInput = Parameters<
  TransactionReplacementRuntime["review"]
>[0];

function fail(code: TransactionReplacementRuntimeErrorCode): never {
  throw new TransactionReplacementRuntimeError(code);
}

function replacementRpcReference(chain: EvmChainConfig) {
  const reference = transactionRpcReference({ chainId: chain.id });
  if (!reference) fail("rpc-invalid");
  return reference;
}

function opStackL1FeeResult(value: unknown): bigint {
  if (typeof value !== "string" || !/^0x[0-9a-fA-F]{64}$/u.test(value))
    fail("rpc-invalid");
  try {
    return BigInt(value);
  } catch {
    fail("rpc-invalid");
  }
}

function now(clock: () => number): number {
  let value: unknown;
  try {
    value = clock();
  } catch {
    fail("rpc-invalid");
  }
  if (!Number.isSafeInteger(value) || (value as number) <= 0)
    fail("rpc-invalid");
  return value as number;
}

function quantity(value: unknown): bigint {
  if (typeof value !== "string" || !QUANTITY.test(value)) fail("rpc-invalid");
  try {
    return BigInt(value);
  } catch {
    fail("rpc-invalid");
  }
}

function asQuantity(value: bigint): string {
  if (value < 0n || value > (1n << 256n) - 1n) fail("rpc-invalid");
  return `0x${value.toString(16)}`;
}

function exactRecord(
  candidate: unknown,
  required: readonly string[],
): Record<string, unknown> {
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate))
    fail("rpc-invalid");
  try {
    const prototype = Object.getPrototypeOf(candidate);
    if (prototype !== Object.prototype && prototype !== null)
      fail("rpc-invalid");
    const keys = Reflect.ownKeys(candidate);
    if (keys.some((key) => typeof key !== "string")) fail("rpc-invalid");
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(candidate, key);
      if (!descriptor?.enumerable || !("value" in descriptor))
        fail("rpc-invalid");
    }
    const result = Object.create(null) as Record<string, unknown>;
    for (const key of required) {
      const descriptor = Object.getOwnPropertyDescriptor(candidate, key);
      if (!descriptor?.enumerable || !("value" in descriptor))
        fail("rpc-invalid");
      result[key] = descriptor.value;
    }
    return result;
  } catch (error) {
    if (error instanceof TransactionReplacementRuntimeError) throw error;
    fail("rpc-invalid");
  }
}

function chainFingerprint(chain: EvmChainConfig): string {
  return computeRpcConfigFingerprint({
    chainId: chain.id,
    endpoints: chain.rpcEndpoints,
  });
}

function sameChain(left: EvmChainConfig, right: EvmChainConfig): boolean {
  return (
    left.id === right.id &&
    left.name === right.name &&
    left.testnet === right.testnet &&
    chainFingerprint(left) === chainFingerprint(right)
  );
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

async function currentReplacementAuthority(
  dependencies: TransactionReplacementRuntimeDependencies,
  chainId: string,
  signal?: AbortSignal,
): Promise<Readonly<{ account: SecretAccount; chain: EvmChainConfig }>> {
  assertNotAborted(signal);
  if (dependencies.readCurrentAuthority) {
    const selected = await dependencies.readCurrentAuthority(chainId, signal);
    assertNotAborted(signal);
    return selected;
  }
  await dependencies.nativeAuthority.reconcileCurrent(() =>
    readPersistedVaultReconciliationSnapshot(dependencies.database),
  );
  let selected:
    Readonly<{ account: SecretAccount; chain: EvmChainConfig }> | undefined;
  await dependencies.database.withExclusiveTransactionAsync(
    async (transaction) => {
      const accounts = await readAccountRegistryInTransaction(transaction);
      const chains = await readEvmChainRegistryInTransaction(transaction);
      const chain = chains.chains.find(
        (candidate) => candidate.id === chainId && candidate.enabled,
      );
      if (!accounts.selected || accounts.selected.type === "watch" || !chain)
        fail("authority-changed");
      selected = Object.freeze({
        account: accounts.selected,
        chain,
      });
    },
  );
  if (!selected) fail("authority-changed");
  assertNotAborted(signal);
  return selected;
}

function bindAbort(
  signal: AbortSignal | undefined,
  cancel: () => void,
): () => void {
  if (!signal) return () => undefined;
  const onAbort = () => cancel();
  signal.addEventListener("abort", onAbort, { once: true });
  if (signal.aborted) cancel();
  return () => signal.removeEventListener("abort", onAbort);
}

function abortable<T>(
  signal: AbortSignal | undefined,
  work: () => Promise<T>,
): Promise<T> {
  if (signal?.aborted)
    return Promise.reject(new TransactionReplacementRuntimeError("cancelled"));
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const finish = (complete: (value: T) => void, value: T) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", abort);
      complete(value);
    };
    const rejectWith = (error: unknown) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", abort);
      reject(error);
    };
    const abort = () =>
      rejectWith(new TransactionReplacementRuntimeError("cancelled"));
    signal?.addEventListener("abort", abort, { once: true });
    work().then(
      (value) => finish(resolve, value),
      (error: unknown) => rejectWith(error),
    );
  });
}

function assertNotAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) fail("cancelled");
}

function parseBlock(candidate: unknown): Readonly<{
  number: string;
  hash: string;
  baseFeePerGas: string;
}> {
  const value = exactRecord(candidate, ["number", "hash", "baseFeePerGas"]);
  if (
    typeof value.number !== "string" ||
    !QUANTITY.test(value.number) ||
    typeof value.hash !== "string" ||
    !HASH.test(value.hash) ||
    typeof value.baseFeePerGas !== "string" ||
    !QUANTITY.test(value.baseFeePerGas)
  ) {
    fail("rpc-invalid");
  }
  return Object.freeze({
    number: value.number,
    hash: value.hash,
    baseFeePerGas: value.baseFeePerGas,
  });
}

function parseReceipt(
  candidate: unknown,
  expectedHash: string,
): Readonly<{
  transactionHash: string;
  blockHash: string;
  blockNumber: string;
  status: 0 | 1;
}> | null {
  if (candidate === null) return null;
  const value = exactRecord(candidate, [
    "transactionHash",
    "blockHash",
    "blockNumber",
    "status",
  ]);
  if (
    value.transactionHash !== expectedHash ||
    typeof value.blockHash !== "string" ||
    !HASH.test(value.blockHash) ||
    typeof value.blockNumber !== "string" ||
    !QUANTITY.test(value.blockNumber) ||
    (value.status !== "0x0" &&
      value.status !== "0x1" &&
      value.status !== 0 &&
      value.status !== 1)
  ) {
    fail("rpc-invalid");
  }
  return Object.freeze({
    transactionHash: expectedHash,
    blockHash: value.blockHash,
    blockNumber: value.blockNumber,
    status: value.status === "0x1" || value.status === 1 ? 1 : 0,
  });
}

function safeBlock(
  candidate: unknown,
): Readonly<{ number: string; hash: string }> | null {
  if (candidate === null) return null;
  try {
    const value = exactRecord(candidate, ["number", "hash"]);
    if (
      typeof value.number !== "string" ||
      !QUANTITY.test(value.number) ||
      typeof value.hash !== "string" ||
      !HASH.test(value.hash)
    ) {
      return null;
    }
    return Object.freeze({ number: value.number, hash: value.hash });
  } catch {
    return null;
  }
}

function activeLifecycle(
  attempts: readonly TransactionReplacementAttempt[],
  excludingAttemptId: string | undefined,
): "available" | "already-pending" | "submission-uncertain" {
  const active = attempts.find(
    (attempt) =>
      (attempt.attemptId !== excludingAttemptId &&
        attempt.state === "signed") ||
      attempt.state === "signed-resolution-required" ||
      attempt.state === "submitting" ||
      attempt.state === "submission-uncertain" ||
      attempt.state === "submitted",
  );
  if (!active) return "available";
  return active.state === "submission-uncertain"
    ? "submission-uncertain"
    : "already-pending";
}

function localSameNonceCandidates(
  lineage: TransactionReplacementLineage,
  attempts: readonly TransactionReplacementAttempt[],
) {
  return Object.freeze([
    lineage.original,
    ...attempts
      .filter(
        (attempt) =>
          attempt.state === "signed" ||
          attempt.state === "signed-resolution-required" ||
          attempt.state === "submitting" ||
          attempt.state === "submission-uncertain" ||
          attempt.state === "submitted",
      )
      .map((attempt) => attempt.replacement),
  ]);
}

/** The current attempt must be visible for its own presence proof, but it is
 * never an external competitor when computing replacement fee floors. */
function externalSameNonceCandidates(
  candidates: readonly TransactionReplacementLineage["original"][],
  attempts: readonly TransactionReplacementAttempt[],
  excludingAttemptId: string | undefined,
) {
  const current =
    excludingAttemptId === undefined
      ? undefined
      : attempts.find((attempt) => attempt.attemptId === excludingAttemptId);
  if (!current) return candidates;
  let removed = false;
  return Object.freeze(
    candidates.filter((candidate) => {
      if (
        !removed &&
        candidate.unsignedSerialized === current.replacement.unsignedSerialized
      ) {
        removed = true;
        return false;
      }
      return true;
    }),
  );
}

function createAuthorityPort(
  dependencies: TransactionReplacementRuntimeDependencies,
): TransactionReplacementAuthorityPort {
  return Object.freeze({
    async readReplacementAuthority(input: AuthorityPortInput) {
      assertNotAborted(input.signal);
      const current = await currentReplacementAuthority(
        dependencies,
        input.chainId,
        input.signal,
      );
      assertNotAborted(input.signal);
      if (
        current.account.id !== input.signerAccountId ||
        current.account.address.toLowerCase() !==
          input.signerAddress.toLowerCase() ||
        current.chain.id !== input.chainId
      ) {
        fail("authority-changed");
      }
      return Object.freeze({
        signer: Object.freeze({
          id: current.account.id,
          type: current.account.type,
          address: current.account.address,
          vaultId: current.account.vaultId,
          derivationPath: current.account.derivationPath,
        }),
        chain: Object.freeze({
          id: current.chain.id,
          name: current.chain.name,
          testnet: current.chain.testnet,
        }),
        configFingerprint: chainFingerprint(current.chain),
      });
    },
  });
}

function createPreflightPort(
  dependencies: TransactionReplacementRuntimeDependencies,
): TransactionReplacementPreflightPort {
  const createRpc =
    dependencies.createRpc ??
    ((chain) =>
      new RpcRouter({ chainId: chain.id, endpoints: chain.rpcEndpoints }));
  return Object.freeze({
    async observeReplacement(input: PreflightPortInput) {
      assertNotAborted(input.signal);
      const initial = await currentReplacementAuthority(
        dependencies,
        input.lineage.chainId,
        input.signal,
      );
      const lineage = input.lineage;
      if (
        initial.account.id !== lineage.signerAccountId ||
        initial.account.address.toLowerCase() !==
          lineage.signerAddress.toLowerCase() ||
        initial.chain.id !== lineage.chainId ||
        chainFingerprint(initial.chain) !== lineage.configFingerprint
      ) {
        fail("authority-changed");
      }
      const rpc = createRpc(initial.chain);
      const cancel = () => rpc.cancelPending();
      const removeAbort = bindAbort(input.signal, cancel);
      let session: RpcReadSession | undefined;
      try {
        if (
          rpc.getChainId() !== initial.chain.id ||
          rpc.getConfigFingerprint() !== lineage.configFingerprint
        ) {
          fail("authority-changed");
        }
        session = await rpc.openReadSession(PREFLIGHT_METHODS, {
          referenceBlock: replacementRpcReference(initial.chain),
        });
        const chainId = quantity(await session.request("eth_chainId"));
        if (chainId !== BigInt(initial.chain.id.slice(7))) fail("rpc-invalid");
        const anchor = parseBlock(
          await session.request("eth_getBlockByNumber", ["latest", false]),
        );
        const originalReceipt = parseReceipt(
          await session.request("eth_getTransactionReceipt", [
            lineage.originalHash,
          ]),
          lineage.originalHash,
        );
        const pendingNonce = quantity(
          await session.request("eth_getTransactionCount", [
            initial.account.address,
            "pending",
          ]),
        );
        const latestNonce = quantity(
          await session.request("eth_getTransactionCount", [
            initial.account.address,
            "latest",
          ]),
        );
        if (pendingNonce < latestNonce) fail("rpc-invalid");
        const balance = quantity(
          await session.request("eth_getBalance", [
            initial.account.address,
            anchor.hash,
          ]),
        );
        let fee: ReturnType<typeof deriveEip1559FeeInput>;
        try {
          fee = deriveEip1559FeeInput(
            await session.request("eth_feeHistory", [
              "0x14",
              anchor.number,
              [10, 60],
            ]),
            anchor.number,
            anchor.baseFeePerGas,
          );
        } catch {
          fail("rpc-invalid");
        }
        const maxPriorityFeePerGas = quantity(fee.maxPriorityFeePerGas);
        const maxBaseFeePerGas =
          quantity(fee.maxFeePerGas) - maxPriorityFeePerGas;
        const attempts = dependencies.readAttempts
          ? await dependencies.readAttempts(lineage.lineageId)
          : await listTransactionReplacementAttempts(
              dependencies.database,
              lineage.lineageId,
            );
        const candidates = localSameNonceCandidates(lineage, attempts);
        const externalCandidates = externalSameNonceCandidates(
          candidates,
          attempts,
          input.excludingAttemptId,
        );
        let replacementFees: ReturnType<typeof deriveEip1559ReplacementFees>;
        try {
          replacementFees = deriveEip1559ReplacementFees(
            lineage.original,
            externalCandidates,
            { maxBaseFeePerGas, maxPriorityFeePerGas },
          );
        } catch {
          fail("rpc-invalid");
        }
        let cancellationGasLimit: bigint | undefined;
        let replacementEnvelope: Eip1559Envelope;
        if (input.replacementKind === "cancel") {
          cancellationGasLimit = quantity(
            await session.request("eth_estimateGas", [
              {
                from: initial.account.address,
                to: initial.account.address,
                value: "0x0",
                data: "0x",
                nonce: `0x${lineage.original.nonce.toString(16)}`,
                type: "0x2",
                maxFeePerGas: asQuantity(replacementFees.maxFeePerGas),
                maxPriorityFeePerGas: asQuantity(
                  replacementFees.maxPriorityFeePerGas,
                ),
                accessList: [],
              },
              anchor.number,
            ]),
          );
          replacementEnvelope = createEip1559Envelope({
            chainId: lineage.original.chainId,
            nonce: lineage.original.nonce,
            to: initial.account.address,
            value: 0n,
            data: "0x",
            gasLimit: cancellationGasLimit,
            ...replacementFees,
          });
        } else {
          try {
            replacementEnvelope = editEip1559EnvelopeFees(
              lineage.original,
              replacementFees,
            );
          } catch {
            fail("rpc-invalid");
          }
          const estimatedGas = quantity(
            await session.request("eth_estimateGas", [
              {
                from: initial.account.address,
                ...(replacementEnvelope.to === null
                  ? {}
                  : { to: replacementEnvelope.to }),
                value: asQuantity(replacementEnvelope.value),
                data: replacementEnvelope.data,
                nonce: asQuantity(replacementEnvelope.nonce),
                gas: asQuantity(replacementEnvelope.gasLimit),
                type: "0x2",
                maxFeePerGas: asQuantity(replacementEnvelope.maxFeePerGas),
                maxPriorityFeePerGas: asQuantity(
                  replacementEnvelope.maxPriorityFeePerGas,
                ),
                accessList: [],
              },
              anchor.number,
            ]),
          );
          if (
            estimatedGas === 0n ||
            estimatedGas > replacementEnvelope.gasLimit
          )
            fail("rpc-invalid");
        }
        const evidenceCandidates = Object.freeze(
          [...externalCandidates].sort((left, right) =>
            left.fingerprint.localeCompare(right.fingerprint),
          ),
        );
        let additionalFee;
        if (lineage.chainId === "eip155:8453") {
          const candidateFees = [];
          for (const candidate of evidenceCandidates) {
            candidateFees.push(
              Object.freeze({
                unsignedTransaction: candidate.unsignedSerialized,
                l1Fee: opStackL1FeeResult(
                  await session.request("eth_call", [
                    {
                      to: OP_STACK_GAS_PRICE_ORACLE,
                      data: OP_STACK_ORACLE_INTERFACE.encodeFunctionData(
                        "getL1Fee",
                        [candidate.unsignedSerialized],
                      ),
                    },
                    { blockHash: anchor.hash, requireCanonical: true },
                  ]),
                ),
              }),
            );
          }
          additionalFee = Object.freeze({
            kind: "op-stack-l1-fee" as const,
            oracle: OP_STACK_GAS_PRICE_ORACLE,
            candidates: Object.freeze(candidateFees),
            replacement: Object.freeze({
              unsignedTransaction: replacementEnvelope.unsignedSerialized,
              l1Fee: opStackL1FeeResult(
                await session.request("eth_call", [
                  {
                    to: OP_STACK_GAS_PRICE_ORACLE,
                    data: OP_STACK_ORACLE_INTERFACE.encodeFunctionData(
                      "getL1Fee",
                      [replacementEnvelope.unsignedSerialized],
                    ),
                  },
                  { blockHash: anchor.hash, requireCanonical: true },
                ]),
              ),
            }),
          });
        } else {
          additionalFee = Object.freeze({ kind: "none" as const });
        }
        const reread = parseBlock(
          await session.request("eth_getBlockByNumber", [anchor.number, false]),
        );
        if (reread.hash !== anchor.hash) fail("rpc-invalid");
        const final = await currentReplacementAuthority(
          dependencies,
          lineage.chainId,
          input.signal,
        );
        if (
          !sameAccount(initial.account, final.account) ||
          !sameChain(initial.chain, final.chain)
        )
          fail("authority-changed");
        assertNotAborted(input.signal);
        const sampledAtMs = now(dependencies.nowMs ?? Date.now);
        const observedAtMs = input.observedAtMs ?? sampledAtMs;
        const expiresAtMs = input.expiresAtMs ?? observedAtMs + 60_000;
        if (
          !Number.isSafeInteger(observedAtMs) ||
          !Number.isSafeInteger(expiresAtMs) ||
          observedAtMs <= 0 ||
          expiresAtMs <= observedAtMs ||
          expiresAtMs - observedAtMs > 60_000
        ) {
          fail("rpc-invalid");
        }
        return Object.freeze({
          chainId: initial.chain.id,
          signer: initial.account.address,
          configFingerprint: lineage.configFingerprint,
          observedAtMs,
          expiresAtMs,
          originalReceipt: originalReceipt === null ? null : "present",
          latestNonce,
          replacementLifecycle: activeLifecycle(
            attempts,
            input.excludingAttemptId,
          ),
          liveSameNonce: candidates,
          market: Object.freeze({ maxBaseFeePerGas, maxPriorityFeePerGas }),
          availableBalance: balance,
          additionalFee,
          ...(cancellationGasLimit === undefined
            ? {}
            : { cancellationGasLimit }),
        });
      } finally {
        session?.close();
        removeAbort();
        rpc.cancelPending();
      }
    },
  });
}

function createNativeReviewPort(
  native: TransactionReplacementRuntimeDependencies["native"],
): TransactionReplacementNativeReviewPort {
  return Object.freeze({
    async reviewReplacement(input: NativeReviewPortInput) {
      // This idempotent native operation interrupts only the exact review; it
      // is intentionally not the vault-wide lock operation.
      const removeAbort = bindAbort(input.signal, () => {
        void native.cancelReplacement(input.attemptId).catch(() => undefined);
      });
      try {
        assertNotAborted(input.signal);
        // A result resolving after this signal is ignored; no signed bytes
        // cross the adapter boundary once its caller lost the attempt fence.
        return await abortable(input.signal, () =>
          native.reviewReplacement(input),
        );
      } finally {
        removeAbort();
      }
    },
    async cancelReplacement(attemptId: string) {
      await native.cancelReplacement(attemptId);
    },
  });
}

function createSubmissionPort(
  dependencies: TransactionReplacementRuntimeDependencies,
): TransactionReplacementSubmissionPort {
  const createSubmission =
    dependencies.createSubmission ??
    ((chain) =>
      createRawTransactionSubmissionAdapter({
        chainId: chain.id,
        endpoints: chain.rpcEndpoints,
        referenceBlock: replacementRpcReference(chain),
      }));
  return Object.freeze({
    async submitReplacement(input: SubmissionPortInput) {
      const current = await currentReplacementAuthority(
        dependencies,
        input.chainId,
        input.signal,
      );
      if (
        current.chain.id !== input.chainId ||
        chainFingerprint(current.chain) !== input.configFingerprint
      ) {
        fail("authority-changed");
      }
      const submission = createSubmission(current.chain);
      const removeAbort = bindAbort(input.signal, () =>
        submission.cancelPending(),
      );
      try {
        if (
          submission.getChainId() !== current.chain.id ||
          submission.getConfigFingerprint() !== input.configFingerprint
        ) {
          fail("authority-changed");
        }
        const result = await submission.submitExact({
          rawTransaction: input.rawTransaction,
          expectedHash: input.transactionHash,
        });
        assertNotAborted(input.signal);
        if (result.transactionHash !== input.transactionHash)
          fail("rpc-invalid");
        return Object.freeze({
          outcome: "accepted",
          transactionHash: input.transactionHash,
        });
      } finally {
        removeAbort();
        submission.cancelPending();
      }
    },
  });
}

function createReceiptPort(
  dependencies: TransactionReplacementRuntimeDependencies,
): TransactionReplacementReceiptPort {
  const createRpc =
    dependencies.createRpc ??
    ((chain) =>
      new RpcRouter({ chainId: chain.id, endpoints: chain.rpcEndpoints }));
  return Object.freeze({
    async getReplacementReceipt(input: ReceiptPortInput) {
      const readChain = async () => {
        if (dependencies.readConfiguredChain) {
          const chain = await dependencies.readConfiguredChain({
            chainId: input.chainId,
            configFingerprint: input.configFingerprint,
          });
          if (
            chain.id !== input.chainId ||
            !chain.enabled ||
            chainFingerprint(chain) !== input.configFingerprint
          ) {
            fail("authority-changed");
          }
          return chain;
        }
        let chain: EvmChainConfig | undefined;
        await dependencies.database.withExclusiveTransactionAsync(
          async (transaction) => {
            const registry =
              await readEvmChainRegistryInTransaction(transaction);
            chain = registry.chains.find(
              (candidate) =>
                candidate.id === input.chainId &&
                candidate.enabled &&
                chainFingerprint(candidate) === input.configFingerprint,
            );
          },
        );
        if (
          !chain ||
          chain.id !== input.chainId ||
          !chain.enabled ||
          chainFingerprint(chain) !== input.configFingerprint
        )
          fail("authority-changed");
        return chain;
      };
      assertNotAborted(input.signal);
      const initialChain = await readChain();
      const rpc = createRpc(initialChain);
      const removeAbort = bindAbort(input.signal, () => rpc.cancelPending());
      let session: RpcReadSession | undefined;
      try {
        if (
          rpc.getChainId() !== input.chainId ||
          rpc.getConfigFingerprint() !== input.configFingerprint
        )
          fail("authority-changed");
        session = await rpc.openReadSession(RECEIPT_METHODS, {
          referenceBlock: replacementRpcReference(initialChain),
        });
        const pinned = session;
        if (!pinned) fail("rpc-invalid");
        const canonicalReceipt = async (
          receipt: ReturnType<typeof parseReceipt>,
          safe: Readonly<{ number: string; hash: string }> | null,
        ) => {
          if (receipt === null || safe === null) return null;
          if (quantity(receipt.blockNumber) > quantity(safe.number))
            return null;
          let canonical: Readonly<{ number: string; hash: string }> | null;
          try {
            canonical = safeBlock(
              await pinned.request("eth_getBlockByNumber", [
                receipt.blockNumber,
                false,
              ]),
            );
          } catch {
            return null;
          }
          return canonical?.number === receipt.blockNumber &&
            canonical.hash === receipt.blockHash
            ? receipt
            : null;
        };
        const firstReplacementRaw = parseReceipt(
          await pinned.request("eth_getTransactionReceipt", [
            input.replacementTransactionHash,
          ]),
          input.replacementTransactionHash,
        );
        const firstOriginalRaw = parseReceipt(
          await pinned.request("eth_getTransactionReceipt", [
            input.originalTransactionHash,
          ]),
          input.originalTransactionHash,
        );
        let firstSafe: Readonly<{ number: string; hash: string }> | null;
        try {
          firstSafe = safeBlock(
            await pinned.request("eth_getBlockByNumber", ["safe", false]),
          );
        } catch {
          firstSafe = null;
        }
        const firstReplacement = await canonicalReceipt(
          firstReplacementRaw,
          firstSafe,
        );
        const firstOriginal = await canonicalReceipt(
          firstOriginalRaw,
          firstSafe,
        );
        const finalChain = await readChain();
        if (!sameChain(initialChain, finalChain)) fail("authority-changed");
        const finalReplacementRaw = parseReceipt(
          await pinned.request("eth_getTransactionReceipt", [
            input.replacementTransactionHash,
          ]),
          input.replacementTransactionHash,
        );
        const finalOriginalRaw = parseReceipt(
          await pinned.request("eth_getTransactionReceipt", [
            input.originalTransactionHash,
          ]),
          input.originalTransactionHash,
        );
        let finalSafe: Readonly<{ number: string; hash: string }> | null;
        try {
          finalSafe = safeBlock(
            await pinned.request("eth_getBlockByNumber", ["safe", false]),
          );
        } catch {
          finalSafe = null;
        }
        const finalReplacement = await canonicalReceipt(
          finalReplacementRaw,
          finalSafe,
        );
        const finalOriginal = await canonicalReceipt(
          finalOriginalRaw,
          finalSafe,
        );
        assertNotAborted(input.signal);
        return Object.freeze({
          initialAuthority: Object.freeze({
            chainId: input.chainId,
            configFingerprint: input.configFingerprint,
          }),
          firstReplacementReceipt: firstReplacement,
          firstOriginalReceipt: firstOriginal,
          finalAuthority: Object.freeze({
            chainId: input.chainId,
            configFingerprint: input.configFingerprint,
          }),
          finalReplacementReceipt: finalReplacement,
          finalOriginalReceipt: finalOriginal,
        });
      } finally {
        session?.close();
        removeAbort();
        rpc.cancelPending();
      }
    },
  });
}

async function assertQualified(
  dependencies: TransactionReplacementRuntimeDependencies,
): Promise<void> {
  const status = await dependencies.native.getStatus();
  if (
    status.qualificationBuild !== true ||
    status.canSignEip1559Replacement !== true
  ) {
    fail("unavailable");
  }
}

/**
 * Admitted-only qualification/test seam. App and routes may enter only via
 * the literal-false production entrypoint below. It has no automatic resend;
 * uncertain transport is exposed only through the explicit retry API.
 */
export function createAdmittedTransactionReplacementRuntime(
  dependencies: TransactionReplacementRuntimeDependencies,
): TransactionReplacementRuntime {
  const repository = createTransactionReplacementRepository(
    dependencies.database,
  );
  const authority = createAuthorityPort(dependencies);
  const preflight = createPreflightPort(dependencies);
  const nativeReview = createNativeReviewPort(dependencies.native);
  const submission = createSubmissionPort(dependencies);
  const receipt = createReceiptPort(dependencies);
  const clock = dependencies.nowMs ?? Date.now;
  const randomBytes = dependencies.randomBytes ?? qualificationRandomBytes;
  return Object.freeze({
    authority,
    preflight,
    nativeReview,
    receipt,
    async prepare(input: RuntimePrepareInput) {
      await assertQualified(dependencies);
      return prepareTransactionReplacement(repository, authority, preflight, {
        originalOperationId: input.originalOperationId,
        replacementKind: input.replacementKind,
        randomBytes,
        nowMs: clock,
        ...(input.signal === undefined ? {} : { signal: input.signal }),
      });
    },
    async review(input: RuntimeAttemptInput) {
      await assertQualified(dependencies);
      return reviewAndSignTransactionReplacement(
        repository,
        preflight,
        authority,
        nativeReview,
        { ...input, nowMs: clock },
      );
    },
    async submit(input: RuntimeAttemptInput) {
      await assertQualified(dependencies);
      return submitTransactionReplacement(
        repository,
        preflight,
        authority,
        submission,
        {
          ...input,
          nowMs: clock,
        },
      );
    },
    async retryUncertain(input: RuntimeAttemptInput) {
      await assertQualified(dependencies);
      return retryUncertainTransactionReplacement(
        repository,
        preflight,
        authority,
        receipt,
        submission,
        { ...input, nowMs: clock },
      );
    },
    async reconcile(input: RuntimeAttemptInput) {
      await assertQualified(dependencies);
      return reconcileTransactionReplacement(repository, receipt, {
        ...input,
        nowMs: clock,
      });
    },
    async recoverAfterRestart() {
      await assertQualified(dependencies);
      return recoverRestoredTransactionReplacementAttempts(
        dependencies.database,
        clock,
      );
    },
  });
}

/** Ordinary-distribution entrypoint: the literal gate runs before any access. */
export async function prepareQualifiedTransactionReplacement(
  database: SQLiteDatabase,
  input: Readonly<{
    originalOperationId: unknown;
    replacementKind: "speed-up" | "cancel";
    signal?: AbortSignal;
  }>,
): Promise<PrepareTransactionReplacementResult> {
  if (TRANSACTION_REPLACEMENT_RUNTIME_ENABLED !== true) {
    return Object.freeze({
      outcome: "unavailable",
      reason: "replacement-unavailable",
    });
  }
  // Ordinary builds must not even load a React Native vault module before the
  // literal gate above. Qualification composition is intentionally lazy.
  const [{ nativeVault }, { nativeAuthorityCoordinator }] = await Promise.all([
    import("../adapters/nativeVault/vault"),
    import("./nativeSecretAccounts"),
  ]);
  return createAdmittedTransactionReplacementRuntime({
    database,
    native: nativeVault,
    nativeAuthority: nativeAuthorityCoordinator,
  }).prepare(input);
}
