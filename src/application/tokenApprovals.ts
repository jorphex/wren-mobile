import type { SQLiteDatabase } from "expo-sqlite";
import { getAddress, keccak256, toUtf8Bytes, Transaction } from "ethers";

import { readAccountRegistry } from "../adapters/sqlite/accountRegistry";
import { readEvmChainRegistry } from "../adapters/sqlite/chains";
import { listCustomErc20Definitions } from "../adapters/sqlite/customErc20Definitions";
import { listContacts } from "../adapters/sqlite/contacts";
import {
  listTransactionOperations,
  readTransactionOperationForObservation,
  type TransactionOperation,
} from "../adapters/sqlite/transactionOperations";
import { RpcRouter, computeRpcConfigFingerprint } from "../adapters/rpc/router";
import type { Account } from "../domain/account";
import type { Erc20AssetDefinition } from "../domain/asset";
import type { Eip155ChainId, EvmChainConfig } from "../domain/chain";
import { decodeTokenAuthorization } from "../domain/tokenAuthorization";
import { findReviewedTokenCatalogEntry } from "../domain/reviewedTokenCatalog";

export const TOKEN_APPROVAL_PAGE_SIZE = 20;
export const MAX_OBSERVED_TOKEN_APPROVALS = 500;

export interface ObservedTokenApproval {
  readonly id: string;
  readonly accountId: string;
  readonly owner: string;
  readonly chainId: Eip155ChainId;
  readonly token: string;
  readonly spender: string;
  readonly operationId: string;
  readonly transactionHash: string;
}

export type TokenAllowance =
  | Readonly<{ phase: "unchecked" | "unavailable" | "network-off" }>
  | Readonly<{
      phase: "current";
      amount: bigint;
      checkedAt: number;
      configFingerprint: string;
    }>;

export function observedTokenApproval(
  account: Account,
  operation: TransactionOperation,
): ObservedTokenApproval | undefined {
  if (
    operation.state !== "submitted" ||
    !operation.hash ||
    operation.signerAddress.toLowerCase() !== account.address.toLowerCase()
  )
    return;
  const transaction = Transaction.from(operation.unsignedTransaction);
  if (transaction.value !== 0n || !transaction.to) return;
  const call = decodeTokenAuthorization(transaction.data);
  if (call?.kind !== "approval") return;
  const token = getAddress(transaction.to);
  const spender = call.spender;
  const id = keccak256(
    toUtf8Bytes(
      `${account.address.toLowerCase()}/${operation.chainId}/${token.toLowerCase()}/${spender.toLowerCase()}`,
    ),
  );
  return Object.freeze({
    id,
    accountId: account.id,
    owner: account.address,
    chainId: operation.chainId,
    token,
    spender,
    operationId: operation.operationId,
    transactionHash: operation.hash,
  });
}

/** Derives observations from the existing bounded durable outbox, never from permits or guesses. */
export async function listObservedTokenApprovals(
  database: SQLiteDatabase,
): Promise<
  Readonly<{
    account: Account | undefined;
    chains: readonly EvmChainConfig[];
    selectedChainId: string;
    entries: readonly ObservedTokenApproval[];
    customTokens: ReadonlyMap<string, Erc20AssetDefinition>;
    spenderLabels: ReadonlyMap<string, string>;
  }>
> {
  const { selected: account } = await readAccountRegistry(database);
  const registry = await readEvmChainRegistry(database);
  const entries = new Map<string, ObservedTokenApproval>();
  const customTokens = new Map<string, Erc20AssetDefinition>();
  const spenderLabels = new Map<string, string>();
  if (account) {
    for (const {
      observation: { definition },
    } of await listCustomErc20Definitions(database))
      customTokens.set(
        `${definition.chainId}/${definition.contractAddress.toLowerCase()}`,
        definition,
      );
    const operations = [...(await listTransactionOperations(database))].sort(
      (a, b) =>
        b.createdAt - a.createdAt || a.operationId.localeCompare(b.operationId),
    );
    for (const operation of operations) {
      const entry = observedTokenApproval(account, operation);
      // ERC721 approve has the same ABI selector. Admit only token identities
      // already known as ERC20; custom metadata remains unverified/read-only.
      if (
        entry &&
        !entries.has(entry.id) &&
        (findReviewedTokenCatalogEntry(entry.chainId, entry.token) ||
          customTokens.has(`${entry.chainId}/${entry.token.toLowerCase()}`))
      )
        entries.set(entry.id, entry);
      if (entries.size >= MAX_OBSERVED_TOKEN_APPROVALS) break;
    }
    try {
      for (const contact of await listContacts(database))
        spenderLabels.set(contact.address.toLowerCase(), contact.label);
    } catch {
      // Optional saved labels cannot block allowance checks or become authority.
    }
  }
  const current = (await readAccountRegistry(database)).selected;
  if (current?.id !== account?.id) throw new Error("Approval account changed");
  return Object.freeze({
    account: account ?? undefined,
    chains: registry.chains,
    selectedChainId: registry.selected.id,
    entries: Object.freeze([...entries.values()]),
    customTokens,
    spenderLabels,
  });
}

/** Re-read exact local ownership and bytes rather than accepting route or screen authority. */
export async function readObservedTokenApproval(
  database: SQLiteDatabase,
  candidate: ObservedTokenApproval,
): Promise<
  Readonly<{
    account: Account;
    entry: ObservedTokenApproval;
    chain: EvmChainConfig;
    selectedChainId: string;
  }>
> {
  const account = (await readAccountRegistry(database)).selected;
  const operation = await readTransactionOperationForObservation(
    database,
    candidate.operationId,
  );
  if (!account || account.id !== candidate.accountId || !operation)
    throw new Error("Approval unavailable");
  const entry = observedTokenApproval(account, operation);
  if (!entry || JSON.stringify(entry) !== JSON.stringify(candidate))
    throw new Error("Approval changed");
  const registry = await readEvmChainRegistry(database);
  const chain = registry.chains.find((chain) => chain.id === entry.chainId);
  if (!chain) throw new Error("Approval network unavailable");
  return Object.freeze({
    account,
    entry,
    chain,
    selectedChainId: registry.selected.id,
  });
}

export function allowanceConfigFingerprint(chain: EvmChainConfig): string {
  return computeRpcConfigFingerprint({
    chainId: chain.id,
    endpoints: chain.rpcEndpoints,
  });
}

/** Fresh configured-RPC evidence, bounded to ten seconds and one exact canonical block. */
export async function checkTokenAllowance(
  database: SQLiteDatabase,
  entry: ObservedTokenApproval,
  signal?: AbortSignal,
): Promise<TokenAllowance> {
  const initial = await readObservedTokenApproval(database, entry);
  if (!initial.chain.enabled) return Object.freeze({ phase: "network-off" });
  const fingerprint = allowanceConfigFingerprint(initial.chain);
  const rpc = new RpcRouter({
    chainId: initial.chain.id,
    endpoints: initial.chain.rpcEndpoints,
  });
  const deadline = new AbortController();
  const cancel = () => {
    deadline.abort();
    rpc.cancelPending();
  };
  const timer = setTimeout(cancel, 10_000);
  signal?.addEventListener("abort", cancel, { once: true });
  let session: Awaited<ReturnType<RpcRouter["openReadSession"]>> | undefined;
  const active = () => {
    if (signal?.aborted || deadline.signal.aborted)
      throw new Error("Allowance cancelled");
  };
  try {
    active();
    session = await rpc.openReadSession([
      "eth_getBlockByNumber",
      "eth_chainId",
      "eth_call",
    ]);
    active();
    const anchor = (await session.request("eth_getBlockByNumber", [
      "latest",
      false,
    ])) as Record<string, unknown>;
    if (
      !anchor ||
      typeof anchor.hash !== "string" ||
      !/^0x[0-9a-f]{64}$/u.test(anchor.hash) ||
      typeof anchor.number !== "string" ||
      anchor.number.length > 66 ||
      !/^0x(?:0|[1-9a-f][0-9a-f]*)$/u.test(anchor.number)
    )
      throw new Error("Invalid allowance anchor");
    active();
    const result = await session.request("eth_call", [
      {
        to: entry.token,
        data: `0xdd62ed3e${entry.owner.slice(2).toLowerCase().padStart(64, "0")}${entry.spender.slice(2).toLowerCase().padStart(64, "0")}`,
      },
      { blockHash: anchor.hash, requireCanonical: true },
    ]);
    active();
    if (typeof result !== "string" || !/^0x[0-9a-fA-F]{64}$/u.test(result))
      throw new Error("Invalid allowance");
    const reread = (await session.request("eth_getBlockByNumber", [
      anchor.number,
      false,
    ])) as Record<string, unknown>;
    const chainId = await session.request("eth_chainId", []);
    active();
    if (
      reread?.hash !== anchor.hash ||
      typeof chainId !== "string" ||
      chainId.length > 66 ||
      !/^0x(?:0|[1-9a-f][0-9a-f]*)$/u.test(chainId) ||
      BigInt(chainId).toString() !== entry.chainId.slice(7)
    )
      throw new Error("Allowance anchor changed");
    const current = await readObservedTokenApproval(database, entry);
    active();
    if (
      !current.chain.enabled ||
      allowanceConfigFingerprint(current.chain) !== fingerprint
    )
      throw new Error("Allowance configuration changed");
    return Object.freeze({
      phase: "current",
      amount: BigInt(result),
      checkedAt: Date.now(),
      configFingerprint: fingerprint,
    });
  } catch {
    if (signal?.aborted) throw new Error("Allowance cancelled");
    return Object.freeze({ phase: "unavailable" });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
    try {
      session?.close();
    } catch {
      /* Cleanup cannot promote unavailable evidence. */
    }
    rpc.cancelPending();
  }
}
