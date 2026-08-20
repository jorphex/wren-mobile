import type { SQLiteDatabase } from "expo-sqlite";

import { computeRpcConfigFingerprint, RpcRouter } from "../adapters/rpc/router";
import { readAccountRegistryInTransaction } from "../adapters/sqlite/accountRegistry";
import { readEvmChainRegistryInTransaction } from "../adapters/sqlite/chains";
import type { Account } from "../domain/account";
import type { EvmChainConfig } from "../domain/chain";
import {
  createEip7702AwarenessObservation,
  parseEip7702AccountCode,
  type Eip7702AwarenessObservation,
} from "../domain/eip7702Awareness";
import type { RpcPort, RpcReadSession } from "../ports/rpc";

const AWARENESS_RPC_METHODS = Object.freeze([
  "eth_getBlockByNumber",
  "eth_getCode",
  "eth_chainId",
]);
const HASH = /^0x[0-9a-f]{64}$/;
const QUANTITY = /^0x(?:0|[1-9a-f][0-9a-f]*)$/;

type AwarenessAuthority = Readonly<{
  readonly account: Account;
  readonly chain: EvmChainConfig;
}>;
type CanonicalBlock = Readonly<{
  readonly number: string;
  readonly hash: string;
}>;

export interface Eip7702AwarenessDependencies {
  readonly createRpc: (chain: EvmChainConfig) => RpcPort;
}

const productionDependencies: Eip7702AwarenessDependencies = Object.freeze({
  createRpc: (chain: EvmChainConfig) =>
    new RpcRouter({ chainId: chain.id, endpoints: chain.rpcEndpoints }),
});

function cancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw new Error("EIP-7702 awareness cancelled");
}

function canonicalBlock(value: unknown): CanonicalBlock {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Invalid EIP-7702 block evidence");
  }
  const candidate = value as Record<string, unknown>;
  if (
    typeof candidate.number !== "string" ||
    !QUANTITY.test(candidate.number) ||
    typeof candidate.hash !== "string" ||
    !HASH.test(candidate.hash)
  ) {
    throw new Error("Invalid EIP-7702 block evidence");
  }
  return Object.freeze({
    number: candidate.number,
    hash: candidate.hash.toLowerCase(),
  });
}

function expectedChainQuantity(chain: EvmChainConfig): string {
  return `0x${BigInt(chain.id.slice("eip155:".length)).toString(16)}`;
}

function sameSelectedChain(
  left: EvmChainConfig,
  right: EvmChainConfig,
): boolean {
  return (
    left.id === right.id &&
    left.name === right.name &&
    computeRpcConfigFingerprint({
      chainId: left.id,
      endpoints: left.rpcEndpoints,
    }) ===
      computeRpcConfigFingerprint({
        chainId: right.id,
        endpoints: right.rpcEndpoints,
      })
  );
}

async function readAuthority(
  database: SQLiteDatabase,
  accountId: Account["id"],
): Promise<AwarenessAuthority> {
  let authority: AwarenessAuthority | undefined;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const [accounts, chains] = await Promise.all([
      readAccountRegistryInTransaction(transaction),
      readEvmChainRegistryInTransaction(transaction),
    ]);
    const account = accounts.accounts.find(
      (candidate) => candidate.id === accountId,
    );
    if (!account) throw new Error("Account authority unavailable");
    authority = Object.freeze({ account, chain: chains.selected });
  });
  if (!authority) throw new Error("Account authority unavailable");
  return authority;
}

async function requestCode(
  session: RpcReadSession,
  address: string,
  block: CanonicalBlock,
  signal?: AbortSignal,
) {
  cancelled(signal);
  const code = await session.request("eth_getCode", [
    address.toLowerCase(),
    {
      blockHash: block.hash,
      requireCanonical: true,
    },
  ]);
  cancelled(signal);
  return parseEip7702AccountCode(code);
}

/**
 * Read exactly one EIP-7702 delegation hop for an extant account on Home's
 * selected configured network. Nothing from this result is persisted.
 */
export async function readEip7702Awareness(
  database: SQLiteDatabase,
  accountId: Account["id"],
  options: Readonly<{
    readonly signal?: AbortSignal;
    readonly dependencies?: Eip7702AwarenessDependencies;
  }> = {},
): Promise<Eip7702AwarenessObservation> {
  const dependencies = options.dependencies ?? productionDependencies;
  const initial = await readAuthority(database, accountId);
  cancelled(options.signal);
  const rpc = dependencies.createRpc(initial.chain);
  const configFingerprint = computeRpcConfigFingerprint({
    chainId: initial.chain.id,
    endpoints: initial.chain.rpcEndpoints,
  });
  if (
    rpc.getChainId() !== initial.chain.id ||
    rpc.getConfigFingerprint() !== configFingerprint
  ) {
    throw new Error("Configured network changed");
  }

  let session: RpcReadSession | undefined;
  const close = () => session?.close();
  options.signal?.addEventListener("abort", close, { once: true });
  try {
    session = await rpc.openReadSession(AWARENESS_RPC_METHODS);
    cancelled(options.signal);
    const anchor = canonicalBlock(
      await session.request("eth_getBlockByNumber", ["latest", false]),
    );
    const accountCode = await requestCode(
      session,
      initial.account.address,
      anchor,
      options.signal,
    );
    const delegateCode =
      accountCode.kind === "delegated"
        ? await requestCode(
            session,
            accountCode.delegate,
            anchor,
            options.signal,
          )
        : undefined;
    const finalChainId = await session.request("eth_chainId", []);
    cancelled(options.signal);
    if (finalChainId !== expectedChainQuantity(initial.chain)) {
      throw new Error("Configured network changed");
    }
    const finalAnchor = canonicalBlock(
      await session.request("eth_getBlockByNumber", [anchor.number, false]),
    );
    if (
      finalAnchor.number !== anchor.number ||
      finalAnchor.hash !== anchor.hash
    ) {
      throw new Error("EIP-7702 anchor changed");
    }
    const final = await readAuthority(database, accountId);
    if (
      final.account.id !== initial.account.id ||
      final.account.address !== initial.account.address ||
      !sameSelectedChain(initial.chain, final.chain) ||
      rpc.getChainId() !== final.chain.id ||
      rpc.getConfigFingerprint() !==
        computeRpcConfigFingerprint({
          chainId: final.chain.id,
          endpoints: final.chain.rpcEndpoints,
        })
    ) {
      throw new Error("Account or network authority changed");
    }
    cancelled(options.signal);
    return createEip7702AwarenessObservation(
      initial.chain,
      configFingerprint,
      anchor,
      accountCode,
      delegateCode,
    );
  } finally {
    options.signal?.removeEventListener("abort", close);
    session?.close();
    rpc.cancelPending();
  }
}
