import assert from "node:assert/strict";
import { test } from "node:test";
import { Interface, toBeHex } from "ethers";

import {
  addressTopic,
  approvalEvent,
  namedActivityCall,
  PERMIT2_ADDRESS,
  permit2,
  ZERO_ADDRESS,
} from "../domain/onchainActivity";
import {
  approvalRevocationCall,
  approvalRevocationIntentIdentity,
  readCurrentApproval,
} from "./tokenApprovals";

const owner = "0x" + "1".repeat(40);
const spender = "0x" + "2".repeat(40);
const token = "0x" + "3".repeat(40);
const hash = "0x" + "4".repeat(64);
const nft = new Interface([
  "function supportsInterface(bytes4) returns (bool)",
  "function ownerOf(uint256) returns (address)",
  "function getApproved(uint256) returns (address)",
  "function isApprovedForAll(address,address) returns (bool)",
  "function setApprovalForAll(address,bool)",
  "function approve(address,uint256)",
]);

test("uses the canonical live NFT owner and exact spender, and encodes the scoped NFT revocation", async () => {
  const entry = {
    chainId: "eip155:1",
    kind: "nft-token",
    owner,
    token,
    spender,
    tokenId: "0x1234",
  } as const;
  for (const [liveOwner, approved, expected] of [
    [owner, spender, 1n],
    [owner, token, 0n],
    [token, spender, 0n],
  ] as const) {
    let readSpender = false;
    const state = await readCurrentApproval(
      {
        async request(method, params) {
          assert.equal(method, "eth_call");
          const [call, block] = params as [
            { to: string; data: string },
            unknown,
          ];
          assert.deepEqual(block, { blockHash: hash, requireCanonical: true });
          assert.equal(call.to, token);
          const parsed = nft.parseTransaction({ data: call.data });
          assert.ok(parsed);
          if (parsed.name === "supportsInterface")
            return toBeHex(parsed.args[0] === "0xffffffff" ? 0 : 1, 32);
          if (parsed.name === "ownerOf") return toBeHex(BigInt(liveOwner), 32);
          if (parsed.name === "getApproved") {
            readSpender = true;
            return toBeHex(BigInt(approved), 32);
          }
          assert.fail(parsed.name);
        },
      },
      entry,
      hash,
      null,
    );
    assert.equal(state.amount, expected);
    assert.equal(readSpender, liveOwner === owner);
  }
  const call = approvalRevocationCall(entry);
  assert.equal(call.to, token);
  assert.deepEqual(Array.from(nft.decodeFunctionData("approve", call.data)), [
    ZERO_ADDRESS,
    4660n,
  ]);
  assert.equal(
    approvalRevocationIntentIdentity({ ...entry, id: hash }),
    `token-approval-revoke:erc721:${spender.slice(2)}:${hash.slice(2)}`,
  );

  const operator = approvalRevocationCall({
    kind: "nft-operator",
    token,
    spender,
  });
  assert.deepEqual(
    Array.from(nft.decodeFunctionData("setApprovalForAll", operator.data)),
    [spender, false],
  );
});

test("recognizes only canonical Permit2 standing events and builds a single-pair lockdown", async () => {
  const event = permit2.encodeEventLog(permit2.getEvent("Permit")!, [
    owner,
    token,
    spender,
    42n,
    100n,
    0n,
  ]);
  assert.equal(event.topics[1], addressTopic(owner));
  const log = { ...event, address: PERMIT2_ADDRESS };
  assert.equal(approvalEvent(log, owner, false), undefined);
  assert.equal(
    approvalEvent({ ...log, data: `${log.data}00` }, owner, true),
    undefined,
  );
  assert.deepEqual(approvalEvent(log, owner, true), {
    action: "Approve via Permit2",
    permission: { kind: "permit2", token, spender },
  });
  const call = approvalRevocationCall({ kind: "permit2", token, spender });
  assert.equal(call.to, PERMIT2_ADDRESS);
  assert.deepEqual(
    JSON.parse(
      JSON.stringify(permit2.decodeFunctionData("lockdown", call.data)),
    ),
    [[[token, spender]]],
  );
  await assert.rejects(
    readCurrentApproval(
      {
        async request(method) {
          assert.equal(method, "eth_getCode");
          return "0x6000";
        },
      },
      { kind: "permit2", owner, chainId: "eip155:1", token, spender },
      hash,
      "0x1",
    ),
    /Unknown Permit2 deployment/,
  );
});

test("recognizes WETH9 by network, destination and exact calldata", () => {
  const weth = "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2";
  const withdraw = `0x2e1a7d4d${"0".repeat(63)}1`;
  assert.equal(
    namedActivityCall("eip155:1", weth, withdraw, 0n),
    "Unwrap WETH",
  );
  assert.equal(namedActivityCall("eip155:1", weth, withdraw, 1n), undefined);
  assert.equal(namedActivityCall("eip155:1", token, withdraw, 0n), undefined);
  assert.equal(
    namedActivityCall("eip155:1", weth, `${withdraw}00`, 0n),
    undefined,
  );
});

test("reads ERC-1155 operator permission as an exact boolean at the canonical block", async () => {
  const entry = {
    chainId: "eip155:1",
    kind: "nft-operator",
    owner,
    token,
    spender,
  } as const;
  for (const raw of [0n, 1n, 2n]) {
    const read = readCurrentApproval(
      {
        async request(method, params) {
          assert.equal(method, "eth_call");
          const [call, reference] = params as [
            { to: string; data: string },
            unknown,
          ];
          assert.deepEqual(reference, {
            blockHash: hash,
            requireCanonical: true,
          });
          assert.equal(call.to, token);
          const decoded = nft.parseTransaction({ data: call.data });
          assert.ok(decoded);
          if (decoded.name === "supportsInterface")
            return toBeHex(
              ["0x01ffc9a7", "0xd9b67a26"].includes(decoded.args[0]) ? 1 : 0,
              32,
            );
          assert.equal(decoded.name, "isApprovedForAll");
          assert.deepEqual(Array.from(decoded.args), [owner, spender]);
          return toBeHex(raw, 32);
        },
      },
      entry,
      hash,
      null,
    );
    if (raw > 1n) await assert.rejects(read, /Invalid boolean allowance/);
    else assert.deepEqual(await read, { amount: raw });
  }
});
