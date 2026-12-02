import { keccak256 } from "ethers";
import { z } from "zod";

import type { Eip155ChainId } from "../../domain/chain";
import {
  addressTopic,
  approvalEvent,
  APPROVAL_TOPIC,
  MAX_HISTORY_INCOMING_ERC20_CONTRACTS,
  MAX_HISTORY_PERMISSIONS,
  MULTI_TRANSFER_TOPICS,
  namedActivityCall,
  OPERATOR_TOPIC,
  PERMIT2_ADDRESS,
  PERMIT2_INDEXED_TOKEN_TOPICS,
  PERMIT2_TOPICS,
  permissionKey,
  permit2CodeHash,
  topicAddress,
  TRANSFER_TOPIC,
  ZERO_ADDRESS,
  type HistoryEvent,
  type OnchainAction,
  type OnchainObservation,
} from "../../domain/onchainActivity";
import { parseRpcQuantity } from "../../domain/rpcEvidence";
import type { RpcPort } from "../../ports/rpc";

export const HISTORY_BLOCKS = { activity: 20, approvals: 1_000 } as const;
export type HistorySearchMode = keyof typeof HISTORY_BLOCKS;
const CONFIRMATION_DEPTH = 2;
const MAX_MATCHES = 100;
const MAX_BLOCK_TRANSACTIONS = 5_000;
const ZERO_WORD = `0x${"0".repeat(64)}`;
const hash = z.string().regex(/^0x[0-9a-f]{64}$/u);
const address = z.string().regex(/^0x[0-9a-f]{40}$/u);
const quantity = z.string().regex(/^0x(?:0|[1-9a-f][0-9a-f]{0,63})$/u);
const data = z.string().regex(/^0x(?:[0-9a-f]{2})*$/u);
const headerSchema = z.object({
  number: quantity,
  hash,
  parentHash: hash,
  timestamp: quantity,
  logsBloom: z
    .string()
    .regex(/^0x[0-9a-f]{512}$/u)
    .optional(),
});
const transactionSchema = z.object({
  hash,
  blockHash: hash,
  blockNumber: quantity,
  transactionIndex: quantity,
  from: address,
  to: address.nullable(),
  input: data,
  value: quantity,
});
const blockSchema = headerSchema.extend({
  transactions: z
    .array(z.union([hash, transactionSchema]))
    .max(MAX_BLOCK_TRANSACTIONS),
});
const logSchema = z.object({
  address,
  topics: z.array(hash).max(4),
  data,
  blockHash: hash,
  blockNumber: quantity,
  transactionHash: hash,
  transactionIndex: quantity,
  logIndex: quantity,
  removed: z.literal(false).optional(),
});
const receiptSchema = z.object({
  transactionHash: hash,
  transactionIndex: quantity,
  blockHash: hash,
  blockNumber: quantity,
  from: address,
  to: address.nullable(),
  status: z.enum(["0x0", "0x1"]),
  logs: z.array(logSchema).max(512),
});

type Transaction = z.infer<typeof transactionSchema>;
type Log = z.infer<typeof logSchema>;
type Receipt = z.infer<typeof receiptSchema>;
type EventFilter = {
  readonly address?: string;
  readonly topics: readonly (string | readonly string[] | null)[];
};
type Block = z.infer<typeof headerSchema> & {
  hashes: string[];
};

export type OnchainHistoryPage = {
  readonly from: number;
  readonly to: number;
  readonly mode: HistorySearchMode;
  readonly contract?: string;
  readonly partial: boolean;
  readonly observations: readonly OnchainObservation[];
};

const hex = (value: number) => `0x${value.toString(16)}`;
function height(value: unknown): number {
  const block = Number(parseRpcQuantity(value));
  if (!Number.isSafeInteger(block))
    throw new Error("Invalid history block number");
  return block;
}

function eventMatches(log: Log, filter: EventFilter): boolean {
  return (
    (!filter.address || filter.address === log.address) &&
    filter.topics.every((topic, index) => {
      const actual = log.topics[index];
      if (topic === null) return actual !== undefined;
      return typeof topic === "string"
        ? topic === actual
        : actual !== undefined && topic.includes(actual);
    })
  );
}

function bloomMask(value: string): bigint {
  const digest = keccak256(value);
  let mask = 0n;
  for (let index = 2; index < 14; index += 4) {
    const position = BigInt(
      parseInt(digest.slice(index, index + 4), 16) & 2047,
    );
    mask |= 1n << position;
  }
  return mask;
}

function possibleFilters(
  bloom: string | undefined,
  filters: readonly EventFilter[],
): EventFilter[] {
  if (!bloom) return [...filters];
  const bits = BigInt(bloom);
  const contains = (value: string) => {
    const mask = bloomMask(value);
    return (bits & mask) === mask;
  };
  return filters.filter(
    (filter) =>
      (!filter.address || contains(filter.address)) &&
      filter.topics.every(
        (topic) =>
          topic === null ||
          (typeof topic === "string" ? contains(topic) : topic.some(contains)),
      ),
  );
}

function transferAction(
  event: HistoryEvent,
  ownerTopic: string,
): OnchainAction | undefined {
  const { topics, data: value } = event;
  const transfer = topics[0] === TRANSFER_TOPIC;
  const multi = MULTI_TRANSFER_TOPICS.indexOf(topics[0] ?? "");
  if (transfer) {
    if (
      !(topics.length === 3 && value.length === 66) &&
      !(topics.length === 4 && value === "0x")
    )
      return;
  } else {
    if (multi === -1 || topics.length !== 4) return;
    if (multi === 0 && value.length !== 130) return;
    if (multi === 1) {
      if (value.length < 258 || (value.length - 2) % 64 !== 0) return;
      const word = (index: number) =>
        BigInt(`0x${value.slice(2 + index * 64, 66 + index * 64)}`);
      const ids = word(2);
      if (
        word(0) !== 64n ||
        ids > 512n ||
        word(1) !== 96n + ids * 32n ||
        BigInt((value.length - 2) / 64) !== 4n + ids * 2n ||
        word(3 + Number(ids)) !== ids
      )
        return;
    }
  }
  const sender = topics[transfer ? 1 : 2];
  const recipient = topics[transfer ? 2 : 3];
  if (
    !sender?.startsWith("0x" + "0".repeat(24)) ||
    !recipient?.startsWith("0x" + "0".repeat(24))
  )
    return;
  if (sender === ownerTopic && recipient === ownerTopic)
    return "Token transfer";
  if (sender === ownerTopic) return "Send tokens";
  if (recipient === ownerTopic) return "Receive tokens";
  return;
}

function matchingTransaction(tx: Transaction, block: Block): boolean {
  return (
    tx.blockHash === block.hash &&
    tx.blockNumber === block.number &&
    block.hashes[height(tx.transactionIndex)] === tx.hash
  );
}

function matchingLog(log: Log, tx: Transaction): boolean {
  return (
    log.blockHash === tx.blockHash &&
    log.blockNumber === tx.blockNumber &&
    log.transactionHash === tx.hash &&
    log.transactionIndex === tx.transactionIndex
  );
}

function validateReceiptBlock(receipt: Receipt, block: Block): void {
  if (
    receipt.blockHash !== block.hash ||
    receipt.blockNumber !== block.number ||
    block.hashes[height(receipt.transactionIndex)] !==
      receipt.transactionHash ||
    receipt.logs.some(
      (log) =>
        log.blockHash !== receipt.blockHash ||
        log.blockNumber !== receipt.blockNumber ||
        log.transactionHash !== receipt.transactionHash ||
        log.transactionIndex !== receipt.transactionIndex,
    ) ||
    new Set(receipt.logs.map((log) => log.logIndex)).size !==
      receipt.logs.length ||
    (receipt.status === "0x0" && receipt.logs.length !== 0)
  )
    throw new Error("History receipt block mismatch");
}

function sameLog(a: Log, b: Log): boolean {
  return (
    a.logIndex === b.logIndex &&
    a.address === b.address &&
    a.data === b.data &&
    a.topics.join("/") === b.topics.join("/")
  );
}

export async function readOnchainHistoryPage(
  rpc: Pick<RpcPort, "request">,
  chainId: Eip155ChainId,
  owner: string,
  before: number | undefined,
  signal: AbortSignal,
  mode: HistorySearchMode = "activity",
  contract?: string,
): Promise<OnchainHistoryPage | undefined> {
  const assertActive = () => {
    if (signal.aborted) throw new Error("History search interrupted");
  };
  const request = async (method: string, params: readonly unknown[]) => {
    assertActive();
    const reply = await rpc.request(method, params);
    assertActive();
    return reply;
  };
  const readChain = async () => {
    if (
      `eip155:${parseRpcQuantity(await request("eth_chainId", []))}` !== chainId
    )
      throw new Error("History network changed");
  };
  if (before !== undefined && (!Number.isSafeInteger(before) || before < 0))
    throw new Error("Invalid history range");
  const token = contract?.toLowerCase();
  if (
    token !== undefined &&
    (mode !== "approvals" || !address.safeParse(token).success)
  )
    throw new Error("Invalid approval history contract");
  await readChain();
  const head = height(await request("eth_blockNumber", []));
  const to = Math.min(head - CONFIRMATION_DEPTH, (before ?? head + 1) - 1);
  if (to < 0) return;
  let from = Math.max(0, to - HISTORY_BLOCKS[mode] + 1);
  const header = headerSchema.parse(
    await request("eth_getBlockByNumber", [hex(to), false]),
  );
  if (header.number !== hex(to)) throw new Error("History boundary mismatch");

  let partial = false;
  const ownerTopic = addressTopic(owner);
  const filters: EventFilter[] = [
    {
      ...(token && { address: token }),
      topics: [[APPROVAL_TOPIC, OPERATOR_TOPIC], ownerTopic],
    },
  ];
  if (mode === "activity") {
    filters.push(
      { topics: [TRANSFER_TOPIC, ownerTopic] },
      { topics: [TRANSFER_TOPIC, null, ownerTopic] },
      { topics: [MULTI_TRANSFER_TOPICS, null, ownerTopic] },
      { topics: [MULTI_TRANSFER_TOPICS, null, null, ownerTopic] },
    );
  }
  const deployment = permit2CodeHash(chainId);
  if (deployment)
    filters.push({
      address: PERMIT2_ADDRESS,
      // Lockdown has no indexed token.
      topics: token
        ? [PERMIT2_INDEXED_TOKEN_TOPICS, ownerTopic, addressTopic(token)]
        : [PERMIT2_TOPICS, ownerTopic],
    });

  const logs = new Map<string, Log[]>();
  const addLog = (log: Log) => {
    const known = logs.get(log.transactionHash) ?? [];
    if (
      !known.some(
        (entry) =>
          sameLog(entry, log) &&
          entry.blockHash === log.blockHash &&
          entry.blockNumber === log.blockNumber &&
          entry.transactionIndex === log.transactionIndex,
      )
    )
      known.push(log);
    logs.set(log.transactionHash, known);
  };
  const missing: EventFilter[] = [];
  for (const filter of filters) {
    try {
      const reply = await request("eth_getLogs", [
        { fromBlock: hex(from), toBlock: hex(to), ...filter },
      ]);
      const matches = z
        .array(logSchema)
        .max(MAX_MATCHES * 2)
        .parse(reply);
      for (const log of matches) {
        const block = height(log.blockNumber);
        if (block < from || block > to || !eventMatches(log, filter))
          throw new Error("Unexpected history log");
      }
      for (const log of matches) addLog(log);
    } catch {
      assertActive();
      missing.push(filter);
    }
  }
  if (token) {
    if (missing.length === filters.length)
      throw new Error("Targeted approval logs unavailable");
    partial = missing.length > 0;
  } else if (missing.length > 0) {
    // Some RPCs require an emitter address even with exact owner topics.
    // A shorter contiguous range bounds the cost of checking block receipts.
    from = Math.max(from, to - HISTORY_BLOCKS.activity + 1);
    for (const [hash, candidates] of logs) {
      const kept = candidates.filter((log) => height(log.blockNumber) >= from);
      if (kept.length) logs.set(hash, kept);
      else logs.delete(hash);
    }
  }

  const observations: OnchainObservation[] = [];
  let expectedHash = header.hash;
  let matches = 0;
  const permit2ByBlock = new Map<string, boolean>();
  const contiguous = mode === "activity" || (!token && missing.length > 0);
  const numbers = contiguous
    ? Array.from({ length: to - from + 1 }, (_, offset) => to - offset)
    : [
        ...new Set(
          [...logs.values()].flat().map((log) => height(log.blockNumber)),
        ),
      ].sort((a, b) => b - a);
  const readBlock = async (number: number) => {
    if (mode === "activity") {
      try {
        const full = blockSchema.parse(
          await request("eth_getBlockByNumber", [hex(number), true]),
        );
        if (!full.transactions.some((tx) => typeof tx === "string"))
          return full;
      } catch {
        assertActive();
      }
      partial = true;
    }
    return blockSchema.parse(
      await request("eth_getBlockByNumber", [hex(number), false]),
    );
  };
  for (let offset = 0; offset < numbers.length; offset += 3) {
    if (matches >= MAX_MATCHES) {
      partial = true;
      break;
    }
    const batch = await Promise.all(
      numbers.slice(offset, offset + 3).map(readBlock),
    );
    for (const [index, blockReply] of batch.entries()) {
      const number = height(blockReply.number);
      if (number !== numbers[offset + index])
        throw new Error("Unexpected history block number");
      const hashes = blockReply.transactions.map((tx) =>
        typeof tx === "string" ? tx : tx.hash,
      );
      if (
        blockReply.number !== hex(number) ||
        (contiguous && blockReply.hash !== expectedHash) ||
        new Set(hashes).size !== hashes.length
      )
        throw new Error("History range changed");
      expectedHash = blockReply.parentHash;
      const block: Block = { ...blockReply, hashes };
      const byHash = new Map<string, Transaction>();
      const direct = new Set<string>();
      for (const tx of blockReply.transactions) {
        if (typeof tx === "string") continue;
        if (!matchingTransaction(tx, block))
          throw new Error("History transaction block mismatch");
        byHash.set(tx.hash, tx);
        if (mode === "activity" && (tx.from === owner || tx.to === owner))
          direct.add(tx.hash);
      }
      const observationOffset = observations.length;
      const receipts = new Map<string, Receipt>();
      const needed = contiguous
        ? possibleFilters(block.logsBloom, missing)
        : [];
      if (needed.length > 0 && hashes.length > 0) {
        try {
          const found = z
            .array(receiptSchema)
            .max(MAX_BLOCK_TRANSACTIONS)
            .parse(await request("eth_getBlockReceipts", [block.number]));
          if (
            found.length !== hashes.length ||
            new Set(found.map((receipt) => receipt.transactionHash)).size !==
              hashes.length
          )
            throw new Error("Incomplete history block receipts");
          for (const receipt of found) validateReceiptBlock(receipt, block);
          for (const receipt of found) {
            for (const log of receipt.logs)
              if (needed.some((filter) => eventMatches(log, filter)))
                addLog(log);
            if (
              logs.has(receipt.transactionHash) ||
              direct.has(receipt.transactionHash)
            )
              receipts.set(receipt.transactionHash, receipt);
          }
        } catch {
          assertActive();
          partial = true;
        }
      }
      for (const transactionHash of [...hashes].reverse()) {
        const candidates = logs.get(transactionHash) ?? [];
        if (!direct.has(transactionHash) && candidates.length === 0) continue;
        if (++matches > MAX_MATCHES) {
          partial = true;
          break;
        }
        try {
          const tx =
            byHash.get(transactionHash) ??
            transactionSchema.parse(
              await request("eth_getTransactionByHash", [transactionHash]),
            );
          if (tx.hash !== transactionHash || !matchingTransaction(tx, block))
            throw new Error("Unexpected history transaction");
          const receipt =
            receipts.get(tx.hash) ??
            receiptSchema.parse(
              await request("eth_getTransactionReceipt", [tx.hash]),
            );
          validateReceiptBlock(receipt, block);
          if (
            receipt.transactionHash !== tx.hash ||
            receipt.transactionIndex !== tx.transactionIndex ||
            receipt.to !== tx.to ||
            receipt.from !== tx.from ||
            candidates.some(
              (candidate) =>
                !matchingLog(candidate, tx) ||
                !receipt.logs.some((log) => sameLog(log, candidate)),
            )
          )
            throw new Error("History receipt mismatch");
          logs.delete(transactionHash);
          const approvals = new Map<
            string,
            OnchainObservation["approvals"][number]
          >();
          const incomingErc20Contracts = new Set<string>();
          let matchedApproval = false;
          let effectAction: OnchainAction | undefined;
          let tokenAction: OnchainAction | undefined;
          for (const log of receipt.logs) {
            let verifiedPermit2 = false;
            if (
              deployment &&
              log.address === PERMIT2_ADDRESS &&
              log.topics[1] === ownerTopic &&
              PERMIT2_TOPICS.includes(log.topics[0] ?? "")
            ) {
              try {
                if (!permit2ByBlock.has(block.hash)) {
                  const code = await request("eth_getCode", [
                    PERMIT2_ADDRESS,
                    { blockHash: block.hash, requireCanonical: true },
                  ]);
                  permit2ByBlock.set(
                    block.hash,
                    typeof code === "string" &&
                      /^0x(?:[0-9a-f]{2}){1,24576}$/iu.test(code) &&
                      keccak256(code) === deployment,
                  );
                }
                verifiedPermit2 = permit2ByBlock.get(block.hash) === true;
                if (!verifiedPermit2) partial = true;
              } catch {
                assertActive();
                partial = true;
              }
            }
            const effect = approvalEvent(log, owner, verifiedPermit2);
            if (effect) {
              // Scope discovery while preserving the full receipt in the shared cache.
              matchedApproval ||=
                !token || filters.some((filter) => eventMatches(log, filter));
              effectAction ??= effect.action;
              if (effect.permission)
                approvals.set(
                  permissionKey(effect.permission),
                  effect.permission,
                );
            }
            tokenAction ??= transferAction(log, ownerTopic);
            if (
              log.topics[0] === TRANSFER_TOPIC &&
              log.topics.length === 3 &&
              log.topics[2] === ownerTopic &&
              topicAddress(log.topics[1]) &&
              log.data.length === 66 &&
              log.data !== ZERO_WORD &&
              log.address !== ZERO_ADDRESS
            )
              incomingErc20Contracts.add(log.address);
          }
          const direct = tx.from === owner || tx.to === owner;
          if (
            mode === "approvals"
              ? !matchedApproval
              : !direct && !effectAction && !tokenAction
          )
            continue;
          const action =
            (tx.from === owner
              ? namedActivityCall(chainId, tx.to, tx.input, BigInt(tx.value))
              : undefined) ??
            effectAction ??
            tokenAction ??
            (tx.to === null
              ? "Contract deployment"
              : tx.input !== "0x"
                ? "Contract call"
                : tx.from === owner
                  ? "Send"
                  : "Receive");
          const timestampMs = height(block.timestamp) * 1_000;
          if (timestampMs > 8_640_000_000_000_000)
            throw new Error("Invalid history timestamp");
          if (
            approvals.size > MAX_HISTORY_PERMISSIONS ||
            incomingErc20Contracts.size > MAX_HISTORY_INCOMING_ERC20_CONTRACTS
          )
            partial = true;
          const permissions = [...approvals.values()];
          if (token && permissions.length > MAX_HISTORY_PERMISSIONS) {
            permissions.sort(
              (left, right) =>
                Number(right.token === token) - Number(left.token === token),
            );
          }
          observations.push({
            transactionHash: tx.hash,
            blockHash: block.hash,
            blockNumber: number,
            timestampMs,
            from: tx.from,
            to: tx.to,
            value: tx.value,
            success: receipt.status === "0x1",
            action,
            approvals: permissions.slice(0, MAX_HISTORY_PERMISSIONS),
            ...(incomingErc20Contracts.size > 0 && {
              incomingErc20Contracts: [...incomingErc20Contracts].slice(
                0,
                MAX_HISTORY_INCOMING_ERC20_CONTRACTS,
              ),
            }),
          });
        } catch {
          assertActive();
          partial = true;
        }
      }
      if (!contiguous && observations.length > observationOffset) {
        const canonical = headerSchema.parse(
          await request("eth_getBlockByNumber", [hex(number), false]),
        );
        if (canonical.number !== block.number || canonical.hash !== block.hash)
          throw new Error("Approval history block changed");
      }
    }
  }
  const current = headerSchema.parse(
    await request("eth_getBlockByNumber", [hex(to), false]),
  );
  if (current.hash !== header.hash || current.number !== hex(to))
    throw new Error("History boundary changed");
  await readChain();
  return {
    from,
    to,
    mode,
    ...(token && { contract: token }),
    partial: partial || logs.size !== 0,
    observations,
  };
}
