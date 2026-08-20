import { computeRpcConfigFingerprint } from "../adapters/rpc/router";
import type { Account } from "../domain/account";
import {
  createErc20BalanceSnapshot,
  parseErc20BalanceOfResult,
  revalidateErc20AssetDefinition,
  type Erc20AssetDefinition,
  type Erc20BalanceSnapshot,
} from "../domain/asset";
import type { EvmChainConfig } from "../domain/chain";
import type { RpcPort, RpcReadSession } from "../ports/rpc";
import {
  revalidatePublicReadAccount,
  revalidatePublicReadChain,
} from "./publicReadAuthority";

const ERC20_BALANCE_RPC_METHODS = Object.freeze([
  "eth_getBlockByNumber",
  "eth_call",
  "eth_chainId",
]);
const HASH = /^0x[0-9a-f]{64}$/;
const QUANTITY = /^0x(?:0|[1-9a-f][0-9a-f]*)$/;
const MAX_UINT256 = (1n << 256n) - 1n;
const MAX_DATE_MILLISECONDS = 8_640_000_000_000_000;
const BALANCE_OF_SELECTOR = "70a08231";

export type Erc20AssetBalanceErrorCode =
  | "invalid-request"
  | "network-changed"
  | "rpc-failed"
  | "anchor-changed"
  | "invalid-clock"
  | "cancelled";

export interface Erc20AssetBalanceReadOptions {
  readonly signal?: AbortSignal;
  readonly nowMs?: () => number;
}

export class Erc20AssetBalanceError extends Error {
  constructor(readonly code: Erc20AssetBalanceErrorCode) {
    super(`ERC-20 balance read failed: ${code}`);
    this.name = "Erc20AssetBalanceError";
  }
}

type ExactRecord = Record<string, unknown>;

interface BlockAnchor {
  readonly number: bigint;
  readonly numberText: `0x${string}`;
  readonly hash: `0x${string}`;
}

function fail(code: Erc20AssetBalanceErrorCode): never {
  throw new Erc20AssetBalanceError(code);
}

function captureRecord(input: unknown, maximumKeys = 16): ExactRecord {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("invalid record");
  }
  const prototype = Object.getPrototypeOf(input);
  const keys = Reflect.ownKeys(input);
  if (
    (prototype !== Object.prototype && prototype !== null) ||
    keys.length > maximumKeys ||
    keys.some((key) => typeof key !== "string")
  ) {
    throw new Error("invalid record");
  }
  const captured = Object.create(null) as ExactRecord;
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(input, key);
    if (!descriptor?.enumerable || !("value" in descriptor)) {
      throw new Error("invalid record");
    }
    captured[key as string] = descriptor.value;
  }
  return captured;
}

function parseBlockAnchor(candidate: unknown): BlockAnchor {
  const record = captureRecord(candidate, 128);
  if (
    typeof record.number !== "string" ||
    record.number.length > 66 ||
    !QUANTITY.test(record.number) ||
    typeof record.hash !== "string" ||
    record.hash.length !== 66 ||
    !HASH.test(record.hash)
  ) {
    throw new Error("block");
  }
  const number = BigInt(record.number);
  if (number > MAX_UINT256) throw new Error("block");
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
    throw new Error("chain id");
  }
  const chainId = BigInt(candidate);
  if (chainId > MAX_UINT256) throw new Error("chain id");
  return chainId;
}

function calldata(address: string): `0x${string}` {
  return `0x${BALANCE_OF_SELECTOR}${"0".repeat(24)}${address
    .slice(2)
    .toLowerCase()}`;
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

/**
 * Reads one local ERC-20 definition without granting discovery or persistence.
 * Do not share one router during session acquisition: aborting that acquisition
 * uses its router-wide cancellation seam. Once acquired, only this session is
 * ever closed.
 */
export async function readErc20AssetBalance(
  rpc: RpcPort,
  accountCandidate: Account,
  chainCandidate: EvmChainConfig,
  definitionCandidate: Erc20AssetDefinition,
  options: Erc20AssetBalanceReadOptions = {},
): Promise<Erc20BalanceSnapshot> {
  let account: Account;
  let chain: EvmChainConfig;
  let definition: Erc20AssetDefinition;
  try {
    account = revalidatePublicReadAccount(accountCandidate);
    chain = revalidatePublicReadChain(chainCandidate);
    definition = revalidateErc20AssetDefinition(definitionCandidate);
    if (definition.chainId !== chain.id) fail("invalid-request");
  } catch (error) {
    if (error instanceof Erc20AssetBalanceError) throw error;
    fail("invalid-request");
  }

  let session: RpcReadSession | undefined;
  let acquiringSession = false;
  const abortWork = () => {
    if (session) {
      safeClose(session);
    } else if (acquiringSession) {
      safeCancel(rpc);
    }
  };
  options.signal?.addEventListener("abort", abortWork, { once: true });
  try {
    assertNotCancelled(options.signal);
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
    try {
      session = await rpc.openReadSession(ERC20_BALANCE_RPC_METHODS);
    } finally {
      acquiringSession = false;
    }
    assertNotCancelled(options.signal);
    const latestValue = await session.request("eth_getBlockByNumber", [
      "latest",
      false,
    ]);
    assertNotCancelled(options.signal);
    const anchor = parseBlockAnchor(latestValue);
    const balanceValue = await session.request("eth_call", [
      {
        to: definition.contractAddress,
        data: calldata(account.address),
      },
      { blockHash: anchor.hash, requireCanonical: true },
    ]);
    assertNotCancelled(options.signal);
    const baseUnits = parseErc20BalanceOfResult(balanceValue);
    const rereadValue = await session.request("eth_getBlockByNumber", [
      anchor.numberText,
      false,
    ]);
    assertNotCancelled(options.signal);
    const reread = parseBlockAnchor(rereadValue);
    if (reread.number !== anchor.number || reread.hash !== anchor.hash) {
      fail("anchor-changed");
    }
    const finalChainIdValue = await session.request("eth_chainId", []);
    assertNotCancelled(options.signal);
    const finalChainId = parseChainId(finalChainIdValue);
    if (
      finalChainId.toString() !== chain.id.slice("eip155:".length) ||
      rpc.getChainId() !== chain.id ||
      rpc.getConfigFingerprint() !==
        computeRpcConfigFingerprint({
          chainId: chain.id,
          endpoints: chain.rpcEndpoints,
        })
    ) {
      fail("network-changed");
    }
    const snapshot = createErc20BalanceSnapshot({
      definition,
      accountAddress: account.address,
      baseUnits,
      anchor: { number: anchor.number, hash: anchor.hash },
      retrievedAtMs: readTime(options.nowMs ?? Date.now),
    });
    assertNotCancelled(options.signal);
    return snapshot;
  } catch (error) {
    assertNotCancelled(options.signal);
    if (error instanceof Erc20AssetBalanceError) throw error;
    return fail("rpc-failed");
  } finally {
    options.signal?.removeEventListener("abort", abortWork);
    safeClose(session);
  }
}
