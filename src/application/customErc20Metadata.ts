import {
  getAddress,
  getBytes,
  hexlify,
  toUtf8Bytes,
  toUtf8String,
  ZeroAddress,
} from "ethers";

import { computeRpcConfigFingerprint } from "../adapters/rpc/router";
import { createUnverifiedErc20AssetDefinition } from "../domain/asset";
import {
  createCustomErc20MetadataObservation,
  customErc20MetadataUtf8Length,
  type CustomErc20MetadataObservation,
} from "../domain/customErc20Metadata";
import type { EvmChainConfig } from "../domain/chain";
import type { RpcPort, RpcReadSession } from "../ports/rpc";
import { revalidatePublicReadChain } from "./publicReadAuthority";

export const CUSTOM_ERC20_METADATA_LIMITS = Object.freeze({
  contractCodeBytes: 30 * 1024,
  nameCodePoints: 128,
  nameUtf8Bytes: 512,
  symbolCodePoints: 32,
  symbolUtf8Bytes: 128,
});

const RPC_METHODS = Object.freeze([
  "eth_getBlockByNumber",
  "eth_getCode",
  "eth_call",
  "eth_chainId",
]);
const SELECTORS = Object.freeze({
  name: "0x06fdde03",
  symbol: "0x95d89b41",
  decimals: "0x313ce567",
  totalSupply: "0x18160ddd",
});
const MAX_UINT256 = (1n << 256n) - 1n;
const MAX_DATE_MILLISECONDS = 8_640_000_000_000_000;
const QUANTITY = /^0x(?:0|[1-9a-f][0-9a-f]*)$/;
const HASH = /^0x[0-9a-f]{64}$/;
const CODE = /^0x(?:[0-9a-f]{2})+$/;
const ABI_HEX = /^0x[0-9a-f]*$/;
const ABI_WORD = /^0x[0-9a-f]{64}$/;

export type CustomErc20MetadataErrorCode =
  | "invalid-request"
  | "network-changed"
  | "rpc-failed"
  | "anchor-changed"
  | "invalid-clock"
  | "cancelled";

export interface CustomErc20MetadataOptions {
  readonly signal?: AbortSignal;
  readonly nowMs?: () => number;
}

export class CustomErc20MetadataError extends Error {
  constructor(readonly code: CustomErc20MetadataErrorCode) {
    super(`Custom ERC-20 metadata observation failed: ${code}`);
    this.name = "CustomErc20MetadataError";
  }
}

interface BlockAnchor {
  readonly number: bigint;
  readonly numberText: `0x${string}`;
  readonly hash: `0x${string}`;
}

type ExactRecord = Record<string, unknown>;

interface CapturedOptions {
  readonly signal: AbortSignal | undefined;
  readonly nowMs: () => number;
}

function fail(code: CustomErc20MetadataErrorCode): never {
  throw new CustomErc20MetadataError(code);
}

function captureRecord(input: unknown, maximumKeys = 128): ExactRecord {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("record");
  }
  const prototype = Object.getPrototypeOf(input);
  const keys = Reflect.ownKeys(input);
  if (
    (prototype !== Object.prototype && prototype !== null) ||
    keys.length > maximumKeys ||
    keys.some((key) => typeof key !== "string")
  ) {
    throw new Error("record");
  }
  const captured = Object.create(null) as ExactRecord;
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(input, key);
    if (!descriptor?.enumerable || !("value" in descriptor)) {
      throw new Error("record");
    }
    captured[key as string] = descriptor.value;
  }
  return captured;
}

function captureOptions(input: unknown): CapturedOptions {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    fail("invalid-request");
  }
  let captured: ExactRecord;
  try {
    const prototype = Object.getPrototypeOf(input);
    const keys = Reflect.ownKeys(input);
    if (
      (prototype !== Object.prototype && prototype !== null) ||
      keys.length > 2 ||
      keys.some(
        (key) =>
          typeof key !== "string" || (key !== "signal" && key !== "nowMs"),
      )
    ) {
      fail("invalid-request");
    }
    captured = Object.create(null) as ExactRecord;
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(input, key);
      if (!descriptor?.enumerable || !("value" in descriptor)) {
        fail("invalid-request");
      }
      captured[key as string] = descriptor.value;
    }
  } catch (error) {
    if (error instanceof CustomErc20MetadataError) throw error;
    fail("invalid-request");
  }

  let signal: AbortSignal | undefined;
  if (Object.hasOwn(captured, "signal")) {
    if (
      typeof AbortSignal === "undefined" ||
      !(captured.signal instanceof AbortSignal)
    ) {
      fail("invalid-request");
    }
    signal = captured.signal;
  }
  let nowMs = Date.now;
  if (Object.hasOwn(captured, "nowMs")) {
    if (typeof captured.nowMs !== "function") fail("invalid-clock");
    nowMs = captured.nowMs as () => number;
  }
  return Object.freeze({ signal, nowMs });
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
    throw new Error("chain");
  }
  const value = BigInt(candidate);
  if (value > MAX_UINT256) throw new Error("chain");
  return value;
}

function parseContractCode(candidate: unknown): void {
  const maximumLength = CUSTOM_ERC20_METADATA_LIMITS.contractCodeBytes * 2 + 2;
  if (
    typeof candidate !== "string" ||
    candidate.length > maximumLength ||
    candidate.length < 4 ||
    !CODE.test(candidate)
  ) {
    throw new Error("code");
  }
}

function parseAbiWord(candidate: unknown): bigint {
  if (
    typeof candidate !== "string" ||
    candidate.length !== 66 ||
    !ABI_WORD.test(candidate)
  ) {
    throw new Error("word");
  }
  return BigInt(candidate);
}

function parseAbiString(
  candidate: unknown,
  maximumUtf8Bytes: number,
  maximumCodePoints: number,
): string {
  const paddedDataBytes = Math.ceil(maximumUtf8Bytes / 32) * 32;
  const maximumResultBytes = 64 + paddedDataBytes;
  if (
    typeof candidate !== "string" ||
    candidate.length > maximumResultBytes * 2 + 2 ||
    candidate.length < 130 ||
    candidate.length % 64 !== 2 ||
    !ABI_HEX.test(candidate)
  ) {
    throw new Error("string");
  }
  const byteLength = (candidate.length - 2) / 2;
  const offset = BigInt(`0x${candidate.slice(2, 66)}`);
  const dataLength = BigInt(`0x${candidate.slice(66, 130)}`);
  if (offset !== 32n || dataLength > BigInt(maximumUtf8Bytes)) {
    throw new Error("string");
  }
  const length = Number(dataLength);
  const expectedBytes = 64 + Math.ceil(length / 32) * 32;
  if (byteLength !== expectedBytes) throw new Error("string");
  const dataStart = 130;
  const dataEnd = dataStart + length * 2;
  const dataHex = `0x${candidate.slice(dataStart, dataEnd)}`;
  const padding = candidate.slice(dataEnd);
  if (!/^0*$/.test(padding)) throw new Error("string");

  let value: string;
  try {
    value = toUtf8String(getBytes(dataHex));
  } catch {
    throw new Error("string");
  }
  if (
    customErc20MetadataUtf8Length(value) !== length ||
    hexlify(toUtf8Bytes(value)) !== dataHex ||
    Array.from(value).length > maximumCodePoints
  ) {
    throw new Error("string");
  }
  return value;
}

function canonicalContractAddress(candidate: unknown): string {
  if (typeof candidate !== "string" || candidate.length !== 42) {
    fail("invalid-request");
  }
  let canonical: string;
  try {
    canonical = getAddress(candidate);
  } catch {
    fail("invalid-request");
  }
  if (canonical !== candidate || canonical === ZeroAddress) {
    fail("invalid-request");
  }
  return canonical;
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

function safeClose(session: RpcReadSession | undefined): void {
  try {
    session?.close();
  } catch {
    // Cleanup cannot alter public evidence or disclose adapter failures.
  }
}

function safeCancel(rpc: RpcPort): void {
  try {
    rpc.cancelPending();
  } catch {
    // Cleanup cannot alter public evidence or disclose adapter failures.
  }
}

function assertNotCancelled(signal: AbortSignal | undefined): void {
  if (signal?.aborted) fail("cancelled");
}

function portMatches(
  rpc: RpcPort,
  chain: EvmChainConfig,
  fingerprint: string,
): boolean {
  try {
    return (
      rpc.getChainId() === chain.id &&
      rpc.getConfigFingerprint() === fingerprint
    );
  } catch {
    return false;
  }
}

/**
 * Observes strict ERC-20 metadata without granting review or persistence.
 * Runtime code over 30 KiB is unavailable through this bounded first slice.
 *
 * The injected RpcPort must be freshly acquired and exclusive to this
 * observation until openReadSession settles. Caller abort during that narrow
 * acquisition phase is the only path that uses router-wide cancellation.
 * After acquisition, this observer owns and closes only its pinned session.
 */
export async function observeCustomErc20Metadata(
  rpc: RpcPort,
  chainCandidate: EvmChainConfig,
  contractAddressCandidate: string,
  options: CustomErc20MetadataOptions = {},
): Promise<CustomErc20MetadataObservation> {
  const { signal, nowMs } = captureOptions(options);
  let chain: EvmChainConfig;
  let contractAddress: string;
  let fingerprint: string;
  try {
    chain = revalidatePublicReadChain(chainCandidate);
    contractAddress = canonicalContractAddress(contractAddressCandidate);
    fingerprint = computeRpcConfigFingerprint({
      chainId: chain.id,
      endpoints: chain.rpcEndpoints,
    });
  } catch (error) {
    if (error instanceof CustomErc20MetadataError) throw error;
    fail("invalid-request");
  }

  let session: RpcReadSession | undefined;
  let openingSession = false;
  let rejectAbort: ((error: CustomErc20MetadataError) => void) | undefined;
  const abortPromise = new Promise<never>((_resolve, reject) => {
    rejectAbort = reject;
  });
  const cancelWork = () => {
    if (session) safeClose(session);
    else if (openingSession) safeCancel(rpc);
    rejectAbort?.(new CustomErc20MetadataError("cancelled"));
  };
  const waitFor = <Value>(promise: Promise<Value>): Promise<Value> =>
    signal ? Promise.race([promise, abortPromise]) : promise;

  signal?.addEventListener("abort", cancelWork, { once: true });
  try {
    assertNotCancelled(signal);
    if (!portMatches(rpc, chain, fingerprint)) fail("network-changed");

    openingSession = true;
    const opening = rpc.openReadSession(RPC_METHODS).then(
      (opened) => {
        openingSession = false;
        if (signal?.aborted) {
          safeClose(opened);
          fail("cancelled");
        }
        session = opened;
        return opened;
      },
      (error: unknown) => {
        openingSession = false;
        throw error;
      },
    );
    session = await waitFor(opening);
    assertNotCancelled(signal);
    const latestValue = await waitFor(
      session.request("eth_getBlockByNumber", ["latest", false]),
    );
    assertNotCancelled(signal);
    const anchor = parseBlockAnchor(latestValue);
    const blockReference = Object.freeze({
      blockHash: anchor.hash,
      requireCanonical: true,
    });
    const [, name, symbol, decimals, totalSupplyBaseUnits] = await waitFor(
      Promise.all([
        session
          .request("eth_getCode", [contractAddress, blockReference])
          .then((value) => parseContractCode(value)),
        session
          .request("eth_call", [
            { to: contractAddress, data: SELECTORS.name },
            blockReference,
          ])
          .then((value) =>
            parseAbiString(
              value,
              CUSTOM_ERC20_METADATA_LIMITS.nameUtf8Bytes,
              CUSTOM_ERC20_METADATA_LIMITS.nameCodePoints,
            ),
          ),
        session
          .request("eth_call", [
            { to: contractAddress, data: SELECTORS.symbol },
            blockReference,
          ])
          .then((value) =>
            parseAbiString(
              value,
              CUSTOM_ERC20_METADATA_LIMITS.symbolUtf8Bytes,
              CUSTOM_ERC20_METADATA_LIMITS.symbolCodePoints,
            ),
          ),
        session
          .request("eth_call", [
            { to: contractAddress, data: SELECTORS.decimals },
            blockReference,
          ])
          .then((value) => parseAbiWord(value)),
        session
          .request("eth_call", [
            { to: contractAddress, data: SELECTORS.totalSupply },
            blockReference,
          ])
          .then((value) => parseAbiWord(value)),
      ]),
    );
    assertNotCancelled(signal);

    if (decimals > 255n) throw new Error("decimals");
    const definition = createUnverifiedErc20AssetDefinition({
      chainId: chain.id,
      contractAddress,
      name,
      symbol,
      decimals: Number(decimals),
    });
    if (definition.name !== name || definition.symbol !== symbol) {
      throw new Error("metadata");
    }

    const rereadValue = await waitFor(
      session.request("eth_getBlockByNumber", [anchor.numberText, false]),
    );
    assertNotCancelled(signal);
    const reread = parseBlockAnchor(rereadValue);
    if (reread.number !== anchor.number || reread.hash !== anchor.hash) {
      fail("anchor-changed");
    }
    const finalChainValue = await waitFor(session.request("eth_chainId", []));
    assertNotCancelled(signal);
    if (
      parseChainId(finalChainValue).toString() !==
      chain.id.slice("eip155:".length)
    ) {
      fail("network-changed");
    }
    if (!portMatches(rpc, chain, fingerprint)) fail("network-changed");

    const observation = createCustomErc20MetadataObservation({
      definition,
      totalSupplyBaseUnits,
      configFingerprint: fingerprint,
      anchor: { number: anchor.number, hash: anchor.hash },
      observedAtMs: readTime(nowMs),
    });
    assertNotCancelled(signal);
    return observation;
  } catch (error) {
    assertNotCancelled(signal);
    if (error instanceof CustomErc20MetadataError) throw error;
    return fail("rpc-failed");
  } finally {
    signal?.removeEventListener("abort", cancelWork);
    safeClose(session);
    rejectAbort = undefined;
  }
}
