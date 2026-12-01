import assert from "node:assert/strict";
import { test } from "node:test";

import {
  addressTopic,
  APPROVAL_TOPIC,
  OPERATOR_TOPIC,
  TRANSFER_TOPIC,
} from "../../domain/onchainActivity";
import { readOnchainHistoryPage } from "./onchainActivity";

const owner = "0x" + "1".repeat(40);
const relayer = "0x" + "2".repeat(40);
const token = "0x" + "3".repeat(40);
const spender = "0x" + "4".repeat(40);
const wrap = "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2";
const word = (value: number) => `0x${value.toString(16).padStart(64, "0")}`;
const hex = (value: number) => `0x${value.toString(16)}`;
const header = (block: number) => ({
  number: hex(block),
  hash: word(block + 10_000),
  parentHash: word(block + 9_999),
  timestamp: "0x12345",
});

function transaction(
  block: number,
  from = relayer,
  to = token,
  input = "0x",
  value = "0x0",
) {
  return {
    hash: word(block),
    blockHash: header(block).hash,
    blockNumber: hex(block),
    transactionIndex: "0x0",
    from,
    to,
    input,
    value,
  };
}

function log(
  tx: ReturnType<typeof transaction>,
  index: number,
  topics: string[],
  data: string,
) {
  return {
    transactionHash: tx.hash,
    blockHash: tx.blockHash,
    blockNumber: tx.blockNumber,
    transactionIndex: tx.transactionIndex,
    logIndex: hex(index),
    address: token,
    topics,
    data,
  };
}

function receipt(
  tx: ReturnType<typeof transaction>,
  logs: ReturnType<typeof log>[],
) {
  return {
    transactionHash: tx.hash,
    blockHash: tx.blockHash,
    blockNumber: tx.blockNumber,
    transactionIndex: tx.transactionIndex,
    from: tx.from,
    to: tx.to,
    status: "0x1",
    logs,
  };
}

test("discovers relayed standing approvals over an earlier 1,000-block range and discards receipt mismatches", async () => {
  const tx = transaction(780);
  const approvals = [
    log(
      tx,
      0,
      [APPROVAL_TOPIC, addressTopic(owner), addressTopic(spender)],
      word(42),
    ),
    log(
      tx,
      1,
      [APPROVAL_TOPIC, addressTopic(owner), addressTopic(spender), word(0)],
      "0x",
    ),
    log(
      tx,
      2,
      [OPERATOR_TOPIC, addressTopic(owner), addressTopic(spender)],
      word(1),
    ),
  ];
  const spoof = transaction(779);
  const fakeLog = log(
    spoof,
    0,
    [APPROVAL_TOPIC, addressTopic(owner), addressTopic(spender)],
    word(90),
  );
  const requested: unknown[] = [];
  const page = await readOnchainHistoryPage(
    {
      async request(method, params) {
        const args = params as readonly unknown[];
        if (method === "eth_chainId") return "0x1";
        if (method === "eth_blockNumber") return hex(1_500);
        if (method === "eth_getLogs") {
          const filter = args[0] as { address?: string };
          requested.push(filter);
          return filter.address ? [] : [...approvals, fakeLog];
        }
        if (method === "eth_getBlockByNumber") {
          assert.equal(args[1], false);
          const block = Number(args[0]);
          return {
            ...header(block),
            transactions: [tx, spoof]
              .filter((item) => item.blockNumber === args[0])
              .map((item) => item.hash),
          };
        }
        if (method === "eth_getTransactionByHash")
          return args[0] === tx.hash ? tx : spoof;
        if (method === "eth_getTransactionReceipt") {
          return args[0] === tx.hash
            ? receipt(tx, approvals)
            : receipt(spoof, []);
        }
        assert.fail(method);
      },
    },
    "eip155:1",
    owner,
    1_200,
    new AbortController().signal,
    "approvals",
  );
  assert.ok(page);
  assert.equal(page.from, 200);
  assert.equal(page.to, 1_199);
  assert.equal(page.partial, true);
  assert.equal(requested.length, 2);
  assert.deepEqual(
    page.observations.map((entry) => entry.transactionHash),
    [tx.hash],
  );
  assert.deepEqual(
    page.observations[0]?.approvals.map((entry) => entry.kind),
    ["erc20", "nft-token", "nft-operator"],
  );
});

test("uses complete block receipts when an RPC requires an emitter and names an exact WETH call", async () => {
  const wrapped = transaction(2, owner, wrap, "0xd0e30db0", "0x1");
  const received = transaction(1);
  const transfer = log(
    received,
    0,
    [TRANSFER_TOPIC, addressTopic(relayer), addressTopic(owner)],
    word(5),
  );
  const logs = [
    transfer,
    { ...transfer, logIndex: hex(1) },
    {
      ...transfer,
      logIndex: hex(2),
      address: spender,
      topics: [...transfer.topics, word(5)],
      data: "0x",
    },
    { ...transfer, logIndex: hex(3), address: relayer, data: word(0) },
    {
      ...transfer,
      logIndex: hex(4),
      address: relayer,
      topics: [TRANSFER_TOPIC, addressTopic(owner), addressTopic(relayer)],
    },
  ];
  const blocks = new Map([
    [1, received],
    [2, wrapped],
  ]);
  for (const incomplete of [false, true]) {
    const page = await readOnchainHistoryPage(
      {
        async request(method, params) {
          const args = params as readonly unknown[];
          if (method === "eth_chainId") return "0x1";
          if (method === "eth_blockNumber") return "0x4";
          if (method === "eth_getLogs") {
            if ((args[0] as { address?: string }).address) return [];
            throw new Error("Emitter address required");
          }
          if (method === "eth_getBlockByNumber") {
            const number = Number(args[0]);
            const tx = blocks.get(number);
            return {
              ...header(number),
              transactions: tx ? [args[1] ? tx : tx.hash] : [],
            };
          }
          if (method === "eth_getBlockReceipts") {
            const tx = blocks.get(Number(args[0]));
            assert.ok(tx);
            if (tx === received) return incomplete ? [] : [receipt(tx, logs)];
            return [receipt(tx, [])];
          }
          assert.fail(method);
        },
      },
      "eip155:1",
      owner,
      undefined,
      new AbortController().signal,
    );
    assert.ok(page);
    assert.equal(page.partial, incomplete);
    assert.deepEqual(
      page.observations.map((entry) => entry.action),
      incomplete ? ["Wrap ETH"] : ["Wrap ETH", "Receive tokens"],
    );
    assert.deepEqual(
      page.observations.flatMap((entry) => entry.incomingErc20Contracts ?? []),
      incomplete ? [] : [token],
    );
  }
});
