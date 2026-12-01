import {
  chainSigningProfile,
  signingChainForConfig,
  type ChainSigningOperation,
  usesOpStackFees,
} from "../domain/chainSigningProfiles";
import type { SQLiteDatabase } from "expo-sqlite";
import {
  MAX_CONTRACT_RUNTIME_CODE_BYTES,
  WALLETCONNECT_TRANSACTION_IDENTITY,
} from "../domain/contractCallLimits";
import { keccak256, Transaction } from "ethers";

import {
  computeRpcConfigFingerprint,
  RpcAdapterError,
} from "../adapters/rpc/router";
import { readEvmChainRegistryInTransaction } from "../adapters/sqlite/chains";
import { readAccountRegistryInTransaction } from "../adapters/sqlite/accountRegistry";
import type { SecretAccount } from "../domain/account";
import type { EvmChainConfig } from "../domain/chain";
import {
  CONTRACT_CALL_PREFLIGHT_VALIDATION,
  ContractCallPreflightError,
  createContractCallPreflight,
  deriveContractCallGasLimit,
  prepareContractCallPreflight,
  type ContractCallPreflight,
} from "../domain/contractCallPreflight";
import {
  revalidateEip1559FeeEditPreparation,
  type Eip1559FeeEditPreparation,
} from "../domain/eip1559FeeEdit";
import { decodeErc20TransferCalldata } from "../domain/erc20TransferPreflight";
import {
  anchoredStateSelector,
  captureRpcRecord,
  parseRpcTransactionSimulation,
  type SimulatedBalanceChanges,
} from "../domain/rpcEvidence";
import {
  deriveEip1559FeeInput,
  parseCanonicalEthereumQuantity,
} from "../domain/nativeTransferPreflight";
import {
  createStandaloneContractCallIntent,
  createWalletCallIntent,
  WalletCallIntentError,
  type WalletCallIntent,
} from "../domain/walletCallIntent";
import type { RpcPort, RpcReadSession } from "../ports/rpc";
import { quoteOpStackFees } from "./opStackFeeQuote";
import { withSigningReadSession } from "./signingReadSession";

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
const FIXED_EARN_REQUEST_IDENTITY = /^earn:earnwf:[0-9a-f]{32}:[0-9]+$/;
const OPTIONS_KEYS = new Set([
  "signal",
  "nowMs",
  "requestedGasLimit",
  "onBalancePreview",
]);
const HASH = /^0x[0-9a-f]{64}$/;
const DATA = /^0x(?:[0-9a-f]{2})*$/;
const MAX_CODE_BYTES = MAX_CONTRACT_RUNTIME_CODE_BYTES;
const PREFLIGHT_LIFETIME_MS = 60_000;
const SIMULATION_PREVIEW_TIMEOUT_MS = 750;
const MAX_CALL_RETURN_BYTES = 8_192;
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
  | "pending-nonce-mismatch"
  | "anchor-changed"
  | "rpc-failed";

export type LoadContractCallBalanceChanges = () => Promise<
  SimulatedBalanceChanges | undefined
>;

export interface ContractCallPreflightOptions {
  readonly signal?: AbortSignal;
  readonly nowMs?: () => number;
  readonly requestedGasLimit?: bigint;
  readonly onBalancePreview?: (load: LoadContractCallBalanceChanges) => void;
}

export class ContractCallPreflightAuthorityError extends Error {
  constructor(readonly code: ContractCallPreflightAuthorityErrorCode) {
    super(`Contract call preflight failed: ${code}`);
    this.name = "ContractCallPreflightAuthorityError";
  }
}

const issuedErrors = new WeakSet<object>();

interface CapturedOptions extends ContractCallPreflightOptions {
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
  readonly reviewChain: ContractCallPreflight["chain"];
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
    const requestedGasLimit = captured.requestedGasLimit;
    if (
      Object.hasOwn(captured, "requestedGasLimit") &&
      typeof requestedGasLimit !== "bigint"
    ) {
      fail("invalid-request");
    }
    const onBalancePreview = captured.onBalancePreview;
    if (
      Object.hasOwn(captured, "onBalancePreview") &&
      typeof onBalancePreview !== "function"
    )
      fail("invalid-request");
    return Object.freeze({
      ...(Object.hasOwn(captured, "signal")
        ? { signal: captured.signal as AbortSignal }
        : {}),
      nowMs: Object.hasOwn(captured, "nowMs")
        ? (captured.nowMs as () => number)
        : Date.now,
      ...(typeof requestedGasLimit === "bigint" && { requestedGasLimit }),
      ...(typeof onBalancePreview === "function" && {
        onBalancePreview: onBalancePreview as NonNullable<
          CapturedOptions["onBalancePreview"]
        >,
      }),
    });
  } catch {
    fail("invalid-request");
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
  const record = captureRpcRecord(candidate);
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
  intent: Pick<WalletCallIntent, "account" | "chainId">,
  expected: AuthoritySnapshot | undefined,
  signal: AbortSignal | undefined,
  operation: ChainSigningOperation,
): Promise<AuthoritySnapshot> {
  let snapshot: Omit<AuthoritySnapshot, "reviewChain"> | undefined;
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
  const reviewChain = signingChainForConfig(snapshot.chain, operation);
  if (!reviewChain) fail("unsupported-fee-semantics");
  assertRpcProvenance(rpc, snapshot.chain);
  if (expected) {
    if (!sameSigner(expected.signer, snapshot.signer))
      fail("signer-unavailable");
    if (
      !sameChain(expected.chain, snapshot.chain) ||
      expected.reviewChain.signingProfileHash !== reviewChain.signingProfileHash
    )
      fail("network-changed");
  }
  assertNotCancelled(signal);
  return Object.freeze({ ...snapshot, reviewChain });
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

async function readExecutionEvidence(
  session: RpcReadSession,
  input: {
    blockStateCalls: readonly { calls: readonly unknown[] }[];
    validation: true;
  },
  anchor: AnchoredBlock,
  call: ReturnType<typeof prepareContractCallPreflight>["simulationCall"],
  allowFallback: boolean,
  previewAccount: string | undefined,
  signal: AbortSignal | undefined,
) {
  let result: unknown;
  try {
    result = await request(
      session,
      "eth_simulateV1",
      [input, anchor.hash],
      signal,
    );
  } catch (error) {
    if (
      !allowFallback ||
      !(error instanceof RpcAdapterError) ||
      error.code !== "method-unsupported"
    )
      throw error;
    assertNotCancelled(signal);
    const output = parseData(
      await request(
        session,
        "eth_call",
        [call, anchoredStateSelector(anchor.hash)],
        signal,
      ),
      MAX_CALL_RETURN_BYTES,
    );
    return {
      method: "eth_call" as const,
      returnDataHash: keccak256(output),
    };
  }
  const { balanceChanges, ...simulation } = parseRpcTransactionSimulation(
    result,
    call.to === undefined,
    previewAccount,
  );
  return { simulation, balanceChanges };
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

function exactOpStackUnsignedTransaction(
  authority: AuthoritySnapshot,
  call: ReturnType<typeof createStandaloneContractCallIntent>["call"],
  anchoredNonce: string,
  gasLimit: bigint,
  fee: ReturnType<typeof deriveEip1559FeeInput>,
): `0x02${string}` {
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
  call: ReturnType<typeof createStandaloneContractCallIntent>["call"],
  anchor: AnchoredBlock,
  anchoredNonce: string,
  gasLimit: bigint,
  fee: ReturnType<typeof deriveEip1559FeeInput>,
  signal: AbortSignal | undefined,
) {
  if (!usesOpStackFees(authority.chain.id)) {
    return Object.freeze({
      semantics: "none" as const,
      evidence: Object.freeze({ kind: "none" as const, l1Fee: "0x0" as const }),
    });
  }
  const unsignedTransaction = exactOpStackUnsignedTransaction(
    authority,
    call,
    anchoredNonce,
    gasLimit,
    fee,
  );
  const evidence = await quoteOpStackFees(
    (method, params) => request(session, method, params, signal),
    anchor.hash,
    unsignedTransaction,
  );
  await requireAnchor(session, anchor, signal);
  return Object.freeze({ semantics: "op-stack-l1-fee" as const, evidence });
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
  erc20Transfer = false,
): Promise<ContractCallPreflight> {
  const operation = fixedEarn
    ? "fixed-earn"
    : erc20Transfer
      ? "erc20-transfer"
      : "contract-call";
  const options = captureOptions(optionsCandidate);
  const signal = options.signal;
  const publishPreview = options.onBalancePreview;
  const requestedGasLimit = options.requestedGasLimit;
  if (requestedGasLimit !== undefined && (fixedEarn || erc20Transfer))
    fail("invalid-request");
  assertNotCancelled(signal);
  const initialNowMs = readTime(options.nowMs);
  let intent: ReturnType<typeof createStandaloneContractCallIntent>;
  try {
    const nowSeconds = Math.floor(initialNowMs / 1_000);
    if (!fixedEarn && !erc20Transfer && !Array.isArray(paramsCandidate)) {
      intent = createStandaloneContractCallIntent(
        authorityCandidate,
        paramsCandidate,
        nowSeconds,
      );
    } else {
      const bundle = createWalletCallIntent(
        authorityCandidate,
        paramsCandidate,
        nowSeconds,
      );
      const call = bundle.calls[0];
      if (
        bundle.calls.length !== 1 ||
        bundle.ignoredCapabilities.length !== 0 ||
        !call ||
        call.ignoredCapabilities.length !== 0
      ) {
        fail("invalid-request");
      }
      if (fixedEarn && !FIXED_EARN_REQUEST_IDENTITY.test(bundle.identity)) {
        fail("invalid-request");
      }
      if (erc20Transfer) {
        if (bundle.identity !== "erc20-transfer" || call.value !== "0x0") {
          fail("invalid-request");
        }
        decodeErc20TransferCalldata(call.data);
      }
      intent = { ...bundle, call };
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
  const call = intent.call;
  const allowFallback =
    !Array.isArray(paramsCandidate) &&
    WALLETCONNECT_TRANSACTION_IDENTITY.test(intent.identity) &&
    call.to !== null &&
    call.data !== "0x";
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

  let activeSession: RpcReadSession | undefined;
  let reading = false;
  let listenerBound = false;
  const abortWork = () => {
    if (activeSession) safeClose(activeSession);
    else if (reading) safeCancel(rpc);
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
      operation,
    );
    const methods =
      allowFallback || fixedEarn || usesOpStackFees(initialAuthority.chain.id)
        ? ADDITIONAL_FEE_PREFLIGHT_RPC_METHODS
        : PREFLIGHT_RPC_METHODS;
    reading = true;
    const { preflight, loadBalanceChanges } = await withSigningReadSession(
      rpc,
      methods,
      chainSigningProfile(initialAuthority.chain.id),
      async (session) => {
        activeSession = session;
        try {
          assertNotCancelled(signal);

          const anchor = parseBlock(
            await request(
              session,
              "eth_getBlockByNumber",
              ["latest", false],
              signal,
            ),
          );
          const anchoredSelector = anchoredStateSelector(anchor.hash);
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
          const targetCode =
            call.to === null
              ? "0x"
              : parseData(
                  await request(
                    session,
                    "eth_getCode",
                    [call.to, anchoredSelector],
                    signal,
                  ),
                  MAX_CODE_BYTES,
                );
          if (call.to !== null && targetCode === "0x")
            fail("target-not-contract");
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
          if (pendingNonce !== anchoredNonce) fail("pending-nonce-mismatch");
          const fee = deriveEip1559FeeInput(
            await request(
              session,
              "eth_feeHistory",
              ["0x14", anchor.number, [10, 60]],
              signal,
            ),
            anchor.number,
            anchor.baseFeePerGas,
            initialAuthority.chain.id,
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
            ...(call.to === null ? {} : { to: call.to }),
            value: call.value,
            nonce: anchoredNonce,
            input: call.data,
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
          const gasLimit = deriveContractCallGasLimit(
            BigInt(gasEstimate),
            BigInt(anchor.gasLimit),
            requestedGasLimit,
          );
          await requireAnchor(session, anchor, signal);

          const preparationAuthority = await readAuthority(
            database,
            rpc,
            intent,
            initialAuthority,
            signal,
            operation,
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
            fixedEarn || usesOpStackFees(preparationAuthority.chain.id)
              ? await opStackAdditionalFee(
                  session,
                  preparationAuthority,
                  call,
                  anchor,
                  anchoredNonce,
                  gasLimit,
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
                to: call.to,
                value: BigInt(call.value),
                data: call.data,
              },
            },
            signer: {
              id: preparationAuthority.signer.id,
              type: preparationAuthority.signer.type,
              address: preparationAuthority.signer.address,
              vaultId: preparationAuthority.signer.vaultId,
              derivationPath: preparationAuthority.signer.derivationPath,
            },
            chain: preparationAuthority.reviewChain,
            call: {
              to: call.to,
              value: BigInt(call.value),
              data: call.data,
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
            ...(requestedGasLimit !== undefined && { requestedGasLimit }),
            fee: executionFee,
            ...(feeEdit
              ? { feePolicy: "user-override" as const, feeEdit }
              : {}),
            observedAtMs,
            expiresAtMs,
          });
          const simulationInput = {
            blockStateCalls: [{ calls: [prepared.simulationCall] }],
            validation: true as const,
          };
          const execution = await readExecutionEvidence(
            session,
            simulationInput,
            anchor,
            prepared.simulationCall,
            allowFallback,
            publishPreview ? intent.account : undefined,
            signal,
          );
          await requireAnchor(session, anchor, signal);
          const finalChain = canonicalQuantity(
            await request(session, "eth_chainId", [], signal),
          );
          if (
            BigInt(finalChain) !==
            BigInt(intent.chainId.slice("eip155:".length))
          ) {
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
            operation,
          );
          const preflight = finalize({
            prepared,
            simulation:
              "method" in execution ? execution : execution.simulation,
            evaluatedAtMs,
          });
          const simulation =
            "simulation" in execution ? execution.simulation : undefined;
          const balanceChanges =
            "balanceChanges" in execution
              ? execution.balanceChanges
              : undefined;
          const endpointId = session.endpointId;
          const loadBalanceChanges: LoadContractCallBalanceChanges | undefined =
            balanceChanges && simulation
              ? async () => {
                  let changes = balanceChanges;
                  try {
                    if (
                      changes.nativeDelta === undefined &&
                      endpointId &&
                      rpc.requestSimulationPreview &&
                      expiresAtMs - options.nowMs() >
                        SIMULATION_PREVIEW_TIMEOUT_MS * 2
                    ) {
                      const traced = parseRpcTransactionSimulation(
                        await rpc.requestSimulationPreview(
                          endpointId,
                          [
                            { ...simulationInput, traceTransfers: true },
                            anchor.hash,
                          ],
                          SIMULATION_PREVIEW_TIMEOUT_MS,
                        ),
                        call.to === null,
                        intent.account,
                      );
                      const nativeDelta = traced.balanceChanges?.nativeDelta;
                      // Synthetic trace logs may change the simulated block hash.
                      if (
                        nativeDelta !== undefined &&
                        traced.parentHash === simulation.parentHash &&
                        traced.blockNumber === simulation.blockNumber &&
                        traced.gasUsed === simulation.gasUsed
                      ) {
                        changes = Object.freeze({ ...changes, nativeDelta });
                      }
                    }
                  } catch {
                    // A failed preview leaves the plain simulation and its token events in place.
                  }
                  return changes.tokens.length ||
                    changes.nativeDelta !== undefined
                    ? changes
                    : undefined;
                }
              : undefined;
          return { preflight, loadBalanceChanges };
        } finally {
          activeSession = undefined;
          assertNotCancelled(signal);
        }
      },
      allowFallback,
    );
    if (publishPreview && loadBalanceChanges) {
      try {
        publishPreview(loadBalanceChanges);
      } catch {
        // The preview consumer owns no signing evidence.
      }
    }
    assertNotCancelled(signal);
    return preflight;
  } catch (error) {
    if (isIssuedError(error)) throw error;
    if (signal && abortState(signal)) fail("cancelled");
    return fail("rpc-failed");
  } finally {
    if (listenerBound) {
      unbindAbortListener(signal!, abortWork);
    }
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

/** Exact ERC-20 transfer rail with a separate operation grant. */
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
