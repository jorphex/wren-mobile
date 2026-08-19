import { computeRpcConfigFingerprint } from "../adapters/rpc/router";
import type { Account } from "../domain/account";
import type { EvmChainConfig } from "../domain/chain";
import { getEarnVariants, getEarnVault } from "../domain/earn";
import {
  createEarnVaultPositionSnapshot,
  parseEarnPositionCooldownStatusWords,
  parseEarnPositionUint256Word,
  type EarnPositionVariantEvidenceInput,
  type EarnVaultPositionSnapshot,
} from "../domain/earnPosition";
import type { RpcPort, RpcReadSession } from "../ports/rpc";
import {
  revalidatePublicReadAccount,
  revalidatePublicReadChain,
} from "./publicReadAuthority";

const EARN_POSITION_RPC_METHODS = Object.freeze([
  "eth_getBlockByNumber",
  "eth_call",
  "eth_chainId",
]);
const HASH = /^0x[0-9a-f]{64}$/;
const QUANTITY = /^0x(?:0|[1-9a-f][0-9a-f]*)$/;
const MAX_UINT256 = (1n << 256n) - 1n;
const MAX_DATE_MILLISECONDS = 8_640_000_000_000_000;
const MAX_VAULT_ID_LENGTH = 128;
const BALANCE_OF_SELECTOR = "70a08231";
const CONVERT_TO_ASSETS_SELECTOR = "07a2d13a";
const COOLDOWN_DURATION_CALLDATA = "0x35269315";
const WITHDRAWAL_WINDOW_CALLDATA = "0xd19bd0a7";
const GET_COOLDOWN_STATUS_SELECTOR = "c4c53a42";

export type EarnVaultPositionErrorCode =
  | "invalid-request"
  | "network-changed"
  | "rpc-failed"
  | "anchor-changed"
  | "invalid-clock"
  | "cancelled";

export interface EarnVaultPositionReadOptions {
  readonly signal?: AbortSignal;
  readonly nowMs?: () => number;
}

export class EarnVaultPositionError extends Error {
  constructor(readonly code: EarnVaultPositionErrorCode) {
    super(`Earn vault position read failed: ${code}`);
    this.name = "EarnVaultPositionError";
  }
}

type ExactRecord = Record<string, unknown>;

interface BlockAnchor {
  readonly number: bigint;
  readonly numberText: `0x${string}`;
  readonly hash: `0x${string}`;
}

function fail(code: EarnVaultPositionErrorCode): never {
  throw new EarnVaultPositionError(code);
}

function captureRecord(input: unknown, maximumKeys = 128): ExactRecord {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("invalid RPC record");
  }
  const prototype = Object.getPrototypeOf(input);
  const keys = Reflect.ownKeys(input);
  if (
    (prototype !== Object.prototype && prototype !== null) ||
    keys.length > maximumKeys ||
    keys.some((key) => typeof key !== "string")
  ) {
    throw new Error("invalid RPC record");
  }
  const captured = Object.create(null) as ExactRecord;
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(input, key);
    if (!descriptor?.enumerable || !("value" in descriptor)) {
      throw new Error("invalid RPC record");
    }
    captured[key as string] = descriptor.value;
  }
  return captured;
}

function parseBlockAnchor(candidate: unknown): BlockAnchor {
  const record = captureRecord(candidate);
  if (
    typeof record.number !== "string" ||
    record.number.length > 66 ||
    !QUANTITY.test(record.number) ||
    typeof record.hash !== "string" ||
    record.hash.length !== 66 ||
    !HASH.test(record.hash)
  ) {
    throw new Error("invalid block");
  }
  const number = BigInt(record.number);
  if (number > MAX_UINT256) throw new Error("invalid block");
  return Object.freeze({
    number,
    numberText: record.number as `0x${string}`,
    hash: record.hash as `0x${string}`,
  });
}

function parseChainId(candidate: unknown): bigint {
  if (
    typeof candidate !== "string" ||
    candidate.length > 66 ||
    !QUANTITY.test(candidate)
  ) {
    throw new Error("invalid chain id");
  }
  const chainId = BigInt(candidate);
  if (chainId > MAX_UINT256) throw new Error("invalid chain id");
  return chainId;
}

function addressArgumentCalldata(
  selector: string,
  address: string,
): `0x${string}` {
  return `0x${selector}${"0".repeat(24)}${address.slice(2).toLowerCase()}`;
}

function uint256ArgumentCalldata(
  selector: string,
  word: unknown,
): `0x${string}` {
  parseEarnPositionUint256Word(word);
  return `0x${selector}${(word as string).slice(2)}`;
}

function safeClose(session: RpcReadSession | undefined): void {
  try {
    session?.close();
  } catch {
    // Cleanup does not change public evidence.
  }
}

function safeCancel(rpc: RpcPort): void {
  try {
    rpc.cancelPending();
  } catch {
    // Cleanup does not change public evidence.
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
  if (signal?.aborted) fail("cancelled");
}

async function callAtAnchor(
  session: RpcReadSession,
  to: string,
  data: `0x${string}`,
  anchorHash: `0x${string}`,
  signal: AbortSignal | undefined,
): Promise<unknown> {
  const result = await session.request("eth_call", [
    { to, data },
    { blockHash: anchorHash, requireCanonical: true },
  ]);
  assertNotCancelled(signal);
  return result;
}

async function callUint256WordAtAnchor(
  session: RpcReadSession,
  to: string,
  data: `0x${string}`,
  anchorHash: `0x${string}`,
  signal: AbortSignal | undefined,
): Promise<string> {
  const result = await callAtAnchor(session, to, data, anchorHash, signal);
  parseEarnPositionUint256Word(result);
  return result as string;
}

async function callCooldownStatusAtAnchor(
  session: RpcReadSession,
  to: string,
  data: `0x${string}`,
  anchorHash: `0x${string}`,
  signal: AbortSignal | undefined,
): Promise<string> {
  const result = await callAtAnchor(session, to, data, anchorHash, signal);
  parseEarnPositionCooldownStatusWords(result);
  return result as string;
}

/**
 * Reads one catalog vault without granting discovery, actions, or persistence.
 * Do not share one router during session acquisition: aborting that acquisition
 * uses its router-wide cancellation seam. Once acquired, only this session is
 * ever closed.
 */
export async function readEarnVaultPosition(
  rpc: RpcPort,
  accountCandidate: Account,
  chainCandidate: EvmChainConfig,
  vaultIdCandidate: string,
  options: EarnVaultPositionReadOptions = {},
): Promise<EarnVaultPositionSnapshot> {
  let account: Account;
  let chain: EvmChainConfig;
  let vault: NonNullable<ReturnType<typeof getEarnVault>>;
  let variants: NonNullable<ReturnType<typeof getEarnVariants>>;
  try {
    account = revalidatePublicReadAccount(accountCandidate);
    chain = revalidatePublicReadChain(chainCandidate);
    if (
      typeof vaultIdCandidate !== "string" ||
      vaultIdCandidate.length === 0 ||
      vaultIdCandidate.length > MAX_VAULT_ID_LENGTH
    ) {
      fail("invalid-request");
    }
    const resolvedVault = getEarnVault(vaultIdCandidate);
    const resolvedVariants = getEarnVariants(vaultIdCandidate);
    if (
      !resolvedVault ||
      !resolvedVariants ||
      resolvedVault.chainId !== chain.id
    ) {
      fail("invalid-request");
    }
    vault = resolvedVault;
    variants = resolvedVariants;
  } catch (error) {
    if (error instanceof EarnVaultPositionError) throw error;
    fail("invalid-request");
  }

  const signal = options.signal;
  const nowMs = options.nowMs ?? Date.now;
  let session: RpcReadSession | undefined;
  let acquiringSession = false;
  const abortWork = () => {
    if (session) {
      safeClose(session);
    } else if (acquiringSession) {
      safeCancel(rpc);
    }
  };
  signal?.addEventListener("abort", abortWork, { once: true });
  try {
    assertNotCancelled(signal);
    let provenanceMatches = false;
    try {
      provenanceMatches =
        rpc.getChainId() === chain.id &&
        rpc.getConfigFingerprint() ===
          computeRpcConfigFingerprint({
            chainId: chain.id,
            endpoints: chain.rpcEndpoints,
          });
    } catch {
      fail("network-changed");
    }
    if (!provenanceMatches) fail("network-changed");

    acquiringSession = true;
    let readSession: RpcReadSession;
    try {
      readSession = await rpc.openReadSession(EARN_POSITION_RPC_METHODS);
    } finally {
      acquiringSession = false;
    }
    session = readSession;
    assertNotCancelled(signal);
    const latestValue = await readSession.request("eth_getBlockByNumber", [
      "latest",
      false,
    ]);
    assertNotCancelled(signal);
    const anchor = parseBlockAnchor(latestValue);
    const [assetBalanceWord, ...sharesWords] = await Promise.all([
      callUint256WordAtAnchor(
        readSession,
        vault.asset.address,
        addressArgumentCalldata(BALANCE_OF_SELECTOR, account.address),
        anchor.hash,
        signal,
      ),
      ...variants.map((variant) =>
        callUint256WordAtAnchor(
          readSession,
          variant.address,
          addressArgumentCalldata(BALANCE_OF_SELECTOR, account.address),
          anchor.hash,
          signal,
        ),
      ),
    ]);
    assertNotCancelled(signal);
    const assetsWords = await Promise.all(
      variants.map((variant, index) =>
        callUint256WordAtAnchor(
          readSession,
          variant.address,
          uint256ArgumentCalldata(
            CONVERT_TO_ASSETS_SELECTOR,
            sharesWords[index],
          ),
          anchor.hash,
          signal,
        ),
      ),
    );
    assertNotCancelled(signal);

    let cooldownEvidence:
      EarnPositionVariantEvidenceInput["cooldown"] | undefined;
    if (vault.kind === "yvUSD") {
      const locked = variants.find((variant) => variant.id === "locked");
      if (!locked) fail("invalid-request");
      const [cooldownDurationWord, withdrawalWindowWord, statusWords] =
        await Promise.all([
          callUint256WordAtAnchor(
            readSession,
            locked.address,
            COOLDOWN_DURATION_CALLDATA,
            anchor.hash,
            signal,
          ),
          callUint256WordAtAnchor(
            readSession,
            locked.address,
            WITHDRAWAL_WINDOW_CALLDATA,
            anchor.hash,
            signal,
          ),
          callCooldownStatusAtAnchor(
            readSession,
            locked.address,
            addressArgumentCalldata(
              GET_COOLDOWN_STATUS_SELECTOR,
              account.address,
            ),
            anchor.hash,
            signal,
          ),
        ]);
      assertNotCancelled(signal);
      cooldownEvidence = {
        cooldownDurationWord,
        withdrawalWindowWord,
        statusWords,
      };
    }
    const variantEvidence = variants.map((variant, index) => ({
      id: variant.id,
      sharesWord: sharesWords[index] as string,
      assetsWord: assetsWords[index] as string,
      cooldown: variant.id === "locked" ? (cooldownEvidence ?? null) : null,
    }));

    const rereadValue = await readSession.request("eth_getBlockByNumber", [
      anchor.numberText,
      false,
    ]);
    assertNotCancelled(signal);
    const reread = parseBlockAnchor(rereadValue);
    if (reread.number !== anchor.number || reread.hash !== anchor.hash) {
      fail("anchor-changed");
    }
    const finalChainIdValue = await readSession.request("eth_chainId", []);
    assertNotCancelled(signal);
    if (
      parseChainId(finalChainIdValue).toString() !==
      chain.id.slice("eip155:".length)
    ) {
      fail("network-changed");
    }
    const snapshot = createEarnVaultPositionSnapshot({
      vaultId: vault.id,
      accountAddress: account.address,
      assetBalanceWord,
      variants: variantEvidence,
      anchor: { number: anchor.numberText, hash: anchor.hash },
      retrievedAtMs: readTime(nowMs),
    });
    assertNotCancelled(signal);
    return snapshot;
  } catch (error) {
    assertNotCancelled(signal);
    if (error instanceof EarnVaultPositionError) throw error;
    return fail("rpc-failed");
  } finally {
    signal?.removeEventListener("abort", abortWork);
    safeClose(session);
  }
}
