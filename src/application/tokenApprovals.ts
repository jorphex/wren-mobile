import type { SQLiteDatabase } from "expo-sqlite";
import { Interface, keccak256, toUtf8Bytes, Transaction } from "ethers";

import { readAccountRegistry } from "../adapters/sqlite/accountRegistry";
import { readEvmChainRegistry } from "../adapters/sqlite/chains";
import { listCustomErc20Definitions } from "../adapters/sqlite/customErc20Definitions";
import { listContacts } from "../adapters/sqlite/contacts";
import {
  listTransactionOperations,
  readTransactionOperationForObservation,
  type TransactionOperation,
} from "../adapters/sqlite/transactionOperations";
import { RpcRouter } from "../adapters/rpc/router";
import type { OnchainHistoryPage } from "../adapters/rpc/onchainActivity";
import {
  listOnchainObservations,
  onchainConfigFingerprint,
  readOnchainObservation,
} from "../adapters/sqlite/onchainActivity";
import type { Account } from "../domain/account";
import type { Erc20AssetDefinition } from "../domain/asset";
import type { Eip155ChainId, EvmChainConfig } from "../domain/chain";
import { decodeTokenAuthorization } from "../domain/tokenAuthorization";
import { findReviewedTokenCatalogEntry } from "../domain/reviewedTokenCatalog";
import {
  PERMIT2_ADDRESS,
  ZERO_ADDRESS,
  permit2,
  permit2CodeHash,
  permissionKey,
  type ApprovalPermission,
} from "../domain/onchainActivity";
import {
  anchoredStateSelector,
  captureRpcRecord,
  parseRpcBlockAnchor,
  parseRpcQuantity,
} from "../domain/rpcEvidence";
import type { RpcReadSession } from "../ports/rpc";

export const TOKEN_APPROVAL_PAGE_SIZE = 20;
export const MAX_OBSERVED_TOKEN_APPROVALS = 500;

export type ObservedTokenApproval = ApprovalPermission &
  Readonly<{
    readonly id: string;
    readonly accountId: string;
    readonly owner: string;
    readonly chainId: Eip155ChainId;
    readonly operationId: string | null;
    readonly transactionHash: string;
  }>;

export type TokenAllowance =
  | Readonly<{ phase: "unchecked" | "unavailable" | "network-off" }>
  | Readonly<{
      phase: "current";
      amount: bigint;
      checkedAt: number;
      configFingerprint: string;
      permit2?: Readonly<{
        expired: boolean;
        availableAmount: bigint;
      }>;
    }>;

const erc20 = new Interface([
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
]);
const nft = new Interface([
  "function supportsInterface(bytes4 id) view returns (bool)",
  "function ownerOf(uint256 tokenId) view returns (address)",
  "function getApproved(uint256 tokenId) view returns (address)",
  "function isApprovedForAll(address owner, address operator) view returns (bool)",
  "function setApprovalForAll(address operator, bool approved)",
]);

function approvalObservation(
  account: Account,
  chainId: Eip155ChainId,
  permission: ApprovalPermission,
  transactionHash: string,
  operationId: string | null,
): ObservedTokenApproval {
  const id = keccak256(
    toUtf8Bytes(
      `${account.address.toLowerCase()}/${chainId}/${permissionKey(permission)}`,
    ),
  );
  return Object.freeze({
    ...permission,
    id,
    chainId,
    transactionHash,
    operationId,
    accountId: account.id,
    owner: account.address.toLowerCase(),
  });
}

export function canReviewTokenApproval(entry: ObservedTokenApproval): boolean {
  return (
    ["eip155:1", "eip155:8453", "eip155:11155111"].includes(entry.chainId) &&
    (entry.operationId === null ||
      Boolean(findReviewedTokenCatalogEntry(entry.chainId, entry.token)))
  );
}

export function approvalRevocationCall(entry: ApprovalPermission) {
  if (entry.kind === "permit2")
    return {
      to: PERMIT2_ADDRESS,
      data: permit2.encodeFunctionData("lockdown", [
        [[entry.token, entry.spender]],
      ]),
    };
  if (entry.kind === "nft-operator")
    return {
      to: entry.token,
      data: nft.encodeFunctionData("setApprovalForAll", [entry.spender, false]),
    };
  const args =
    entry.kind === "nft-token"
      ? [ZERO_ADDRESS, entry.tokenId]
      : [entry.spender, 0n];
  return { to: entry.token, data: erc20.encodeFunctionData("approve", args) };
}

export function approvalRevocationIntentIdentity(
  entry: Pick<ObservedTokenApproval, "kind" | "spender" | "id">,
): string {
  const observation = entry.id.slice(2);
  return entry.kind === "nft-token"
    ? `token-approval-revoke:erc721:${entry.spender.slice(2)}:${observation}`
    : `token-approval-revoke:${observation}`;
}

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
  return approvalObservation(
    account,
    operation.chainId,
    {
      kind: "erc20",
      token: transaction.to.toLowerCase(),
      spender: call.spender.toLowerCase(),
    },
    operation.hash,
    operation.operationId,
  );
}

export async function listObservedTokenApprovals(
  database: SQLiteDatabase,
  range?: Pick<OnchainHistoryPage, "contract" | "from" | "to">,
): Promise<
  Readonly<{
    account: Account | undefined;
    chains: readonly EvmChainConfig[];
    selectedChainId: string;
    contract: string | undefined;
    entries: readonly ObservedTokenApproval[];
    customTokens: ReadonlyMap<string, Erc20AssetDefinition>;
    spenderLabels: ReadonlyMap<string, string>;
  }>
> {
  const { selected: account } = await readAccountRegistry(database);
  const registry = await readEvmChainRegistry(database);
  const contract = range?.contract;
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
    const observations = await listOnchainObservations(
      database,
      account.id,
      contract ? [registry.selected] : registry.chains,
    );
    const inRange = ({ blockNumber }: (typeof observations)[number]) =>
      range !== undefined &&
      blockNumber >= range.from &&
      blockNumber <= range.to;
    const ordered = contract
      ? [...observations].sort(
          (a, b) => Number(inRange(b)) - Number(inRange(a)),
        )
      : observations;
    for (const observation of ordered) {
      if (!observation.success) continue;
      for (const permission of observation.approvals) {
        if (entries.size >= MAX_OBSERVED_TOKEN_APPROVALS) break;
        if (contract && permission.token !== contract) continue;
        const entry = approvalObservation(
          account,
          observation.chainId,
          permission,
          observation.transactionHash,
          null,
        );
        if (!entries.has(entry.id)) entries.set(entry.id, entry);
      }
      if (entries.size >= MAX_OBSERVED_TOKEN_APPROVALS) break;
    }
    const operations = [...(await listTransactionOperations(database))].sort(
      (a, b) =>
        b.createdAt - a.createdAt || a.operationId.localeCompare(b.operationId),
    );
    for (const operation of operations) {
      if (entries.size >= MAX_OBSERVED_TOKEN_APPROVALS) break;
      const entry = observedTokenApproval(account, operation);
      // ERC721 approve has the same ABI selector. Admit only token identities
      // already known as ERC20; custom metadata remains unverified/read-only.
      if (
        entry &&
        (!contract ||
          (entry.chainId === registry.selected.id &&
            entry.token === contract)) &&
        !entries.has(entry.id) &&
        (findReviewedTokenCatalogEntry(entry.chainId, entry.token) ||
          customTokens.has(`${entry.chainId}/${entry.token.toLowerCase()}`))
      )
        entries.set(entry.id, entry);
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
    contract,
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
  if (!account || account.id !== candidate.accountId)
    throw new Error("Approval unavailable");
  const registry = await readEvmChainRegistry(database);
  const chain = registry.chains.find((chain) => chain.id === candidate.chainId);
  if (!chain) throw new Error("Approval network unavailable");
  let entry: ObservedTokenApproval | undefined;
  if (candidate.operationId === null) {
    const observation = await readOnchainObservation(
      database,
      account.id,
      chain,
      candidate.transactionHash,
    );
    const permission = observation?.success
      ? observation.approvals.find(
          (permission) =>
            permissionKey(permission) === permissionKey(candidate),
        )
      : undefined;
    if (permission && observation)
      entry = approvalObservation(
        account,
        chain.id,
        permission,
        observation.transactionHash,
        null,
      );
  } else {
    const operation = await readTransactionOperationForObservation(
      database,
      candidate.operationId,
    );
    if (operation) entry = observedTokenApproval(account, operation);
  }
  if (!entry || JSON.stringify(entry) !== JSON.stringify(candidate))
    throw new Error("Approval changed");
  return Object.freeze({
    account,
    entry,
    chain,
    selectedChainId: registry.selected.id,
  });
}

export const allowanceConfigFingerprint = onchainConfigFingerprint;

const UINT256 = /^0x[0-9a-f]{64}$/iu;
const ADDRESS_WORD = /^0x0{24}[0-9a-f]{40}$/iu;

function readUint256(result: unknown): bigint {
  if (typeof result !== "string" || !UINT256.test(result))
    throw new Error("Invalid allowance result");
  return BigInt(result);
}

function readAddress(result: unknown): string {
  if (typeof result !== "string" || !ADDRESS_WORD.test(result))
    throw new Error("Invalid approval address");
  return `0x${result.slice(-40).toLowerCase()}`;
}

function readBool(result: unknown): boolean {
  const value = readUint256(result);
  if (value > 1n) throw new Error("Invalid boolean allowance");
  return value === 1n;
}

export async function readCurrentApproval(
  session: Pick<RpcReadSession, "request">,
  entry: ApprovalPermission & {
    readonly chainId: Eip155ChainId;
    readonly owner: string;
  },
  blockHash: string,
  timestamp: unknown,
): Promise<
  Pick<Extract<TokenAllowance, { phase: "current" }>, "amount" | "permit2">
> {
  const block = anchoredStateSelector(blockHash);
  const call = (to: string, data: string) =>
    session.request("eth_call", [{ to, data }, block]);
  const tokenAllowance = async (spender: string) =>
    readUint256(
      await call(
        entry.token,
        erc20.encodeFunctionData("allowance", [entry.owner, spender]),
      ),
    );
  if (entry.kind === "erc20")
    return { amount: await tokenAllowance(entry.spender) };
  if (entry.kind === "permit2") {
    const deployment = permit2CodeHash(entry.chainId);
    const seconds = parseRpcQuantity(timestamp);
    const code = await session.request("eth_getCode", [PERMIT2_ADDRESS, block]);
    if (
      !deployment ||
      typeof code !== "string" ||
      !/^0x(?:[0-9a-f]{2}){1,24576}$/iu.test(code) ||
      keccak256(code) !== deployment
    )
      throw new Error("Unknown Permit2 deployment");
    const result = await call(
      PERMIT2_ADDRESS,
      permit2.encodeFunctionData("allowance", [
        entry.owner,
        entry.token,
        entry.spender,
      ]),
    );
    if (typeof result !== "string" || !/^0x[0-9a-f]{192}$/iu.test(result))
      throw new Error("Invalid Permit2 allowance");
    const amount = BigInt(`0x${result.slice(2, 66)}`);
    const expiration = BigInt(`0x${result.slice(66, 130)}`);
    const nonce = BigInt(`0x${result.slice(130)}`);
    if (amount >= 1n << 160n || expiration >= 1n << 48n || nonce >= 1n << 48n)
      throw new Error("Invalid Permit2 allowance values");
    const expired = amount > 0n && seconds > expiration;
    const tokenAmount =
      amount > 0n && !expired ? await tokenAllowance(PERMIT2_ADDRESS) : 0n;
    return {
      amount,
      permit2: {
        expired,
        availableAmount: amount < tokenAmount ? amount : tokenAmount,
      },
    };
  }
  const invoke = (method: string, args: readonly unknown[]) =>
    call(entry.token, nft.encodeFunctionData(method, args));
  const supports = async (id: string) =>
    readBool(await invoke("supportsInterface", [id]));
  if (
    !(await supports("0x01ffc9a7")) ||
    (await supports("0xffffffff")) ||
    (!(await supports("0x80ac58cd")) &&
      (entry.kind !== "nft-operator" || !(await supports("0xd9b67a26"))))
  )
    throw new Error("Unknown NFT contract");
  if (entry.kind === "nft-operator") {
    const approved = await invoke("isApprovedForAll", [
      entry.owner,
      entry.spender,
    ]);
    return { amount: readBool(approved) ? 1n : 0n };
  }
  const owner = readAddress(await invoke("ownerOf", [entry.tokenId]));
  if (owner !== entry.owner) return { amount: 0n };
  const spender = readAddress(await invoke("getApproved", [entry.tokenId]));
  return { amount: spender === entry.spender ? 1n : 0n };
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
      "eth_getCode",
    ]);
    active();
    const header = captureRpcRecord(
      await session.request("eth_getBlockByNumber", ["latest", false]),
    );
    const anchor = parseRpcBlockAnchor(header);
    active();
    const authority = await readCurrentApproval(
      session,
      initial.entry,
      anchor.hash,
      header.timestamp,
    );
    active();
    const reread = parseRpcBlockAnchor(
      await session.request("eth_getBlockByNumber", [anchor.numberText, false]),
    );
    const chainId = await session.request("eth_chainId", []);
    active();
    if (
      reread.hash !== anchor.hash ||
      reread.number !== anchor.number ||
      `eip155:${parseRpcQuantity(chainId)}` !== entry.chainId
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
      ...authority,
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
