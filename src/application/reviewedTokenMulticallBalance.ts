import { Interface, keccak256 } from "ethers";

import { computeRpcConfigFingerprint } from "../adapters/rpc/router";
import type { Account } from "../domain/account";
import {
  createErc20BalanceSnapshot,
  parseErc20BalanceOfResult,
  type Erc20BalanceSnapshot,
} from "../domain/asset";
import type { EvmChainConfig } from "../domain/chain";
import {
  findReviewedTokenCatalogEntry,
  type ReviewedTokenCatalogEntry,
} from "../domain/reviewedTokenCatalog";
import {
  reviewedTokenMulticallForChain,
  type ReviewedTokenMulticallDeployment,
} from "../domain/reviewedTokenMulticallPolicy";
import type { RpcPort, RpcReadSession } from "../ports/rpc";
import {
  revalidatePublicReadAccount,
  revalidatePublicReadChain,
} from "./publicReadAuthority";

const METHODS = Object.freeze([
  "eth_getBlockByNumber",
  "eth_getCode",
  "eth_call",
  "eth_chainId",
]);
const MULTICALL = new Interface([
  "function aggregate3((address target,bool allowFailure,bytes callData)[] calls) view returns ((bool success,bytes returnData)[] returnData)",
]);
const BALANCE_OF_SELECTOR = "70a08231";
const MAX_BATCH_CALLS = 24;
const MAX_MULTICALL_CALLDATA_BYTES = 48 * 1024;
const MAX_MULTICALL_RETURN_BYTES = 64 * 1024;
const DEADLINE_MS = 30_000;
const HASH = /^0x[0-9a-f]{64}$/u;
const QUANTITY = /^0x(?:0|[1-9a-f][0-9a-f]*)$/u;
const HEX = /^0x(?:[0-9a-f]{2})+$/u;
const MAX_UINT256 = (1n << 256n) - 1n;

export type ReviewedTokenMulticallErrorCode =
  | "invalid-request"
  | "unsupported-chain"
  | "network-changed"
  | "anchor-changed"
  | "code-mismatch"
  | "malformed"
  | "timed-out"
  | "cancelled"
  | "rpc-failed";

export class ReviewedTokenMulticallError extends Error {
  constructor(readonly code: ReviewedTokenMulticallErrorCode) {
    super(`Reviewed token multicall failed: ${code}`);
    this.name = "ReviewedTokenMulticallError";
  }
}

export interface ReviewedTokenMulticallOptions {
  readonly signal?: AbortSignal;
  readonly nowMs?: () => number;
}

interface Anchor {
  readonly number: bigint;
  readonly numberText: `0x${string}`;
  readonly hash: `0x${string}`;
}

function fail(code: ReviewedTokenMulticallErrorCode): never {
  throw new ReviewedTokenMulticallError(code);
}

function assertActive(
  caller: AbortSignal | undefined,
  deadline: AbortSignal,
  timedOut: boolean,
): void {
  if (caller?.aborted) fail("cancelled");
  if (deadline.aborted) fail(timedOut ? "timed-out" : "cancelled");
}

function safeClose(session: RpcReadSession | undefined): void {
  try {
    session?.close();
  } catch {
    // Cleanup cannot turn rejected public evidence into a balance.
  }
}

function safeCancel(rpc: RpcPort): void {
  try {
    rpc.cancelPending();
  } catch {
    // The caller still fails closed when acquisition cancellation is ignored.
  }
}

function parseAnchor(candidate: unknown): Anchor {
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
    fail("malformed");
  }
  const record = candidate as Record<string, unknown>;
  if (
    typeof record.number !== "string" ||
    record.number.length > 66 ||
    !QUANTITY.test(record.number) ||
    typeof record.hash !== "string" ||
    !HASH.test(record.hash)
  ) {
    fail("malformed");
  }
  const number = BigInt(record.number);
  if (number > MAX_UINT256) fail("malformed");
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
    fail("malformed");
  }
  const result = BigInt(candidate);
  if (result > MAX_UINT256) fail("malformed");
  return result;
}

function exactCatalogEntry(
  candidate: ReviewedTokenCatalogEntry,
): ReviewedTokenCatalogEntry {
  const approved = findReviewedTokenCatalogEntry(
    candidate.definition.chainId,
    candidate.definition.contractAddress,
  );
  if (
    !approved ||
    candidate.catalogRevision !== approved.catalogRevision ||
    candidate.catalogSource !== approved.catalogSource ||
    candidate.definition.assetId !== approved.definition.assetId ||
    candidate.definition.name !== approved.definition.name ||
    candidate.definition.symbol !== approved.definition.symbol ||
    candidate.definition.decimals !== approved.definition.decimals
  ) {
    fail("invalid-request");
  }
  return approved;
}

function balanceOfCalldata(accountAddress: string): `0x${string}` {
  return `0x${BALANCE_OF_SELECTOR}${"0".repeat(24)}${accountAddress
    .slice(2)
    .toLowerCase()}`;
}

function validateRouter(rpc: RpcPort, chain: EvmChainConfig): void {
  if (
    rpc.getChainId() !== chain.id ||
    rpc.getConfigFingerprint() !==
      computeRpcConfigFingerprint({
        chainId: chain.id,
        endpoints: chain.rpcEndpoints,
      })
  ) {
    fail("network-changed");
  }
}

function assertCode(candidate: unknown, expectedHash: `0x${string}`): void {
  if (
    typeof candidate !== "string" ||
    candidate.length > MAX_MULTICALL_RETURN_BYTES * 2 + 2 ||
    !HEX.test(candidate) ||
    keccak256(candidate) !== expectedHash
  ) {
    fail("code-mismatch");
  }
}

function decodeAggregate(
  raw: unknown,
  count: number,
): readonly (readonly [boolean, string] | undefined)[] {
  if (
    typeof raw !== "string" ||
    raw.length > MAX_MULTICALL_RETURN_BYTES * 2 + 2 ||
    !/^0x(?:[0-9a-f]{2})*$/u.test(raw)
  ) {
    fail("malformed");
  }
  let decoded: unknown;
  try {
    decoded = MULTICALL.decodeFunctionResult("aggregate3", raw)[0];
  } catch {
    fail("malformed");
  }
  if (!Array.isArray(decoded) || decoded.length !== count) fail("malformed");
  return Object.freeze(
    decoded.map((item) => {
      if (
        !Array.isArray(item) ||
        item.length !== 2 ||
        typeof item[0] !== "boolean"
      ) {
        return undefined;
      }
      const returnData = item[1];
      if (
        typeof returnData !== "string" ||
        returnData.length > 66 ||
        !/^0x[0-9a-f]*$/u.test(returnData)
      ) {
        return undefined;
      }
      return Object.freeze([item[0], returnData] as const);
    }),
  );
}

async function readBatch(
  session: RpcReadSession,
  account: Account,
  entries: readonly ReviewedTokenCatalogEntry[],
  deployment: ReviewedTokenMulticallDeployment,
  anchor: Anchor,
  callerSignal: AbortSignal | undefined,
  deadline: AbortSignal,
  timedOut: () => boolean,
  nowMs: () => number,
): Promise<readonly (Erc20BalanceSnapshot | undefined)[]> {
  assertActive(callerSignal, deadline, timedOut());
  const calls = entries.map((entry) => [
    entry.definition.contractAddress,
    true,
    balanceOfCalldata(account.address),
  ]);
  const data = MULTICALL.encodeFunctionData("aggregate3", [calls]);
  if ((data.length - 2) / 2 > MAX_MULTICALL_CALLDATA_BYTES) {
    fail("invalid-request");
  }
  const result = decodeAggregate(
    await session.request("eth_call", [
      { to: deployment.address, data, value: "0x0" },
      { blockHash: anchor.hash, requireCanonical: true },
    ]),
    entries.length,
  );
  assertActive(callerSignal, deadline, timedOut());
  return Object.freeze(
    result.map((value, index) => {
      const entry = entries[index];
      if (!entry || !value || !value[0]) return undefined;
      try {
        return createErc20BalanceSnapshot({
          definition: entry.definition,
          accountAddress: account.address,
          baseUnits: parseErc20BalanceOfResult(value[1]),
          anchor: { number: anchor.number, hash: anchor.hash },
          retrievedAtMs: nowMs(),
        });
      } catch {
        // A broken token's return value cannot discard neighbouring evidence.
        return undefined;
      }
    }),
  );
}

/**
 * Reads only generated reviewed candidates via a code-pinned Multicall3 batch.
 * Unsupported chains fail closed; this is never generic contract-call intake.
 */
export function createReviewedTokenCatalogBalanceReader(
  deploymentForChain: (
    chainId: EvmChainConfig["id"],
  ) =>
    | ReviewedTokenMulticallDeployment
    | undefined = reviewedTokenMulticallForChain,
) {
  return async function readReviewedTokenCatalogBalances(
    rpc: RpcPort,
    accountCandidate: Account,
    chainCandidate: EvmChainConfig,
    entriesCandidate: readonly ReviewedTokenCatalogEntry[],
    options: ReviewedTokenMulticallOptions = {},
  ): Promise<readonly (Erc20BalanceSnapshot | undefined)[]> {
    let account: Account;
    let chain: EvmChainConfig;
    let entries: readonly ReviewedTokenCatalogEntry[];
    try {
      account = revalidatePublicReadAccount(accountCandidate);
      chain = revalidatePublicReadChain(chainCandidate);
      if (
        !Array.isArray(entriesCandidate) ||
        entriesCandidate.length === 0 ||
        entriesCandidate.length > 120
      ) {
        fail("invalid-request");
      }
      entries = Object.freeze(entriesCandidate.map(exactCatalogEntry));
      if (
        entries.some((entry) => entry.definition.chainId !== chain.id) ||
        new Set(entries.map((entry) => entry.definition.assetId)).size !==
          entries.length
      ) {
        fail("invalid-request");
      }
    } catch (error) {
      if (error instanceof ReviewedTokenMulticallError) throw error;
      fail("invalid-request");
    }
    const canonicalDeployment = reviewedTokenMulticallForChain(chain.id);
    const deployment = deploymentForChain(chain.id);
    if (
      !canonicalDeployment ||
      !deployment ||
      deployment.chainId !== chain.id ||
      deployment.address !== canonicalDeployment.address ||
      deployment.runtimeCodeHash !== canonicalDeployment.runtimeCodeHash
    ) {
      fail("unsupported-chain");
    }
    const nowMs = options.nowMs ?? Date.now;
    const deadline = new AbortController();
    let timedOut = false;
    const onCallerAbort = () => deadline.abort();
    options.signal?.addEventListener("abort", onCallerAbort, { once: true });
    const timer = setTimeout(() => {
      timedOut = true;
      deadline.abort();
    }, DEADLINE_MS);
    let session: RpcReadSession | undefined;
    let sessionClosed = false;
    let acquiring = false;
    const closeSession = () => {
      if (sessionClosed) return;
      sessionClosed = true;
      safeClose(session);
    };
    const abort = () => {
      if (session) closeSession();
      else if (acquiring) safeCancel(rpc);
    };
    deadline.signal.addEventListener("abort", abort, { once: true });
    try {
      assertActive(options.signal, deadline.signal, timedOut);
      validateRouter(rpc, chain);
      acquiring = true;
      try {
        session = await rpc.openReadSession(METHODS);
      } finally {
        acquiring = false;
      }
      assertActive(options.signal, deadline.signal, timedOut);
      const anchor = parseAnchor(
        await session.request("eth_getBlockByNumber", ["latest", false]),
      );
      assertActive(options.signal, deadline.signal, timedOut);
      assertCode(
        await session.request("eth_getCode", [
          deployment.address,
          { blockHash: anchor.hash, requireCanonical: true },
        ]),
        deployment.runtimeCodeHash,
      );
      const results: (Erc20BalanceSnapshot | undefined)[] = [];
      for (let start = 0; start < entries.length; start += MAX_BATCH_CALLS) {
        assertActive(options.signal, deadline.signal, timedOut);
        const batch = entries.slice(start, start + MAX_BATCH_CALLS);
        results.push(
          ...(await readBatch(
            session,
            account,
            batch,
            deployment,
            anchor,
            options.signal,
            deadline.signal,
            () => timedOut,
            nowMs,
          )),
        );
      }
      const reread = parseAnchor(
        await session.request("eth_getBlockByNumber", [
          anchor.numberText,
          false,
        ]),
      );
      if (reread.number !== anchor.number || reread.hash !== anchor.hash) {
        fail("anchor-changed");
      }
      const finalChainId = parseChainId(
        await session.request("eth_chainId", []),
      );
      assertActive(options.signal, deadline.signal, timedOut);
      if (finalChainId.toString() !== chain.id.slice("eip155:".length)) {
        fail("network-changed");
      }
      validateRouter(rpc, chain);
      return Object.freeze(results);
    } catch (error) {
      assertActive(options.signal, deadline.signal, timedOut);
      if (error instanceof ReviewedTokenMulticallError) throw error;
      fail("rpc-failed");
    } finally {
      deadline.signal.removeEventListener("abort", abort);
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onCallerAbort);
      deadline.abort();
      closeSession();
    }
  };
}

export const readReviewedTokenCatalogBalances =
  createReviewedTokenCatalogBalanceReader();

export {
  DEADLINE_MS as REVIEWED_TOKEN_MULTICALL_DEADLINE_MS,
  MAX_BATCH_CALLS as REVIEWED_TOKEN_MULTICALL_MAX_CALLS,
  MAX_MULTICALL_CALLDATA_BYTES as REVIEWED_TOKEN_MULTICALL_MAX_CALLDATA_BYTES,
};
