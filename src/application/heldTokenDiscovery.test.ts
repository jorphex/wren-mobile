import assert from "node:assert/strict";
import { test } from "node:test";

import { RpcRouter } from "../adapters/rpc/router";
import { createWatchOnlyAccount } from "../domain/account";
import { DEFAULT_EVM_CHAINS } from "../domain/chain";
import { tokenDiscoveryCandidatesForChain } from "../domain/tokenDiscovery";
import type { AssetPortfolioAuthority } from "./assetPortfolio";
import { checkHeldTokenPage, heldTokenCandidates } from "./heldTokenDiscovery";
import type { IncomingErc20ActivityEntry } from "./incomingErc20Activity";

const account = createWatchOnlyAccount(
  "0x8888888888888888888888888888888888888888",
);
const chain = DEFAULT_EVM_CHAINS.find(({ id }) => id === "eip155:1")!;
const authority: AssetPortfolioAuthority = {
  account,
  chain,
  catalog: [],
  records: [],
  identity: "test",
};
const unknown = "0x1111111111111111111111111111111111111111";
const other = "0x2222222222222222222222222222222222222222";
const zero = "0x3333333333333333333333333333333333333333";

function observation(
  contractAddress: string,
  overrides: Partial<IncomingErc20ActivityEntry> = {},
): IncomingErc20ActivityEntry {
  return {
    activityId: "inc20:test",
    accountId: account.id,
    accountAddress: account.address,
    chainId: chain.id,
    configFingerprint: "0x123",
    contractAddress,
    amountBaseUnits: 1n,
    transactionHash: "0x123",
    logIndex: 0n,
    blockNumber: 1n,
    blockHash: "0x123",
    observedAtMs: 0,
    ...overrides,
  };
}

test("prioritizes retained incoming contracts for the current account and chain, with bundled labels when present", () => {
  const [bundled] = tokenDiscoveryCandidatesForChain(chain.id);
  assert.ok(bundled);
  const candidates = heldTokenCandidates(authority, [
    observation(other, { accountId: "watch-2" }),
    observation(other, { chainId: "eip155:56" }),
    observation(other, { amountBaseUnits: 0n }),
    observation(unknown),
    observation(bundled.contractAddress),
    observation(unknown),
  ]);
  assert.deepEqual(candidates[0], {
    contractAddress: unknown,
    observedIncoming: true,
  });
  assert.equal(candidates[1]?.contractAddress, bundled.contractAddress);
  assert.equal(candidates[1]?.catalogLabel?.symbol, bundled.symbol);
  assert.equal(candidates[1]?.observedIncoming, true);
  assert.equal(
    candidates.filter(
      ({ contractAddress }) => contractAddress === bundled.contractAddress,
    ).length,
    1,
  );
  assert.equal(
    candidates.some(({ contractAddress }) => contractAddress === other),
    false,
  );
  assert.ok(candidates.length > 2);
});

test("checks current balances via configured RPC and isolates a reverted token from zero and positive results", async () => {
  const calls: string[] = [];
  const rpc = new RpcRouter({
    chainId: chain.id,
    endpoints: chain.rpcEndpoints,
    transport: async (url, init) => {
      assert.equal(url, chain.rpcEndpoints[0]?.url);
      const request = JSON.parse(String(init.body));
      const envelope = { jsonrpc: "2.0", id: request.id };
      if (request.method === "eth_chainId") {
        return Response.json({ ...envelope, result: "0x1" });
      }
      assert.equal(request.method, "eth_call");
      const [call, block] = request.params;
      assert.equal(block, "latest");
      assert.equal(
        call.data,
        `0x70a08231${account.address.slice(2).padStart(64, "0")}`,
      );
      calls.push(call.to);
      return call.to === other
        ? Response.json({
            ...envelope,
            error: { code: -32000, message: "revert" },
          })
        : Response.json({
            ...envelope,
            result: `0x${(call.to === unknown ? "7" : "0").padStart(64, "0")}`,
          });
    },
  });
  const page = [unknown, other, zero].map((contractAddress) => ({
    contractAddress,
    observedIncoming: true,
  }));
  const result = await checkHeldTokenPage(
    authority,
    page,
    new AbortController().signal,
    rpc,
  );
  assert.deepEqual(calls.sort(), [unknown, other, zero]);
  assert.deepEqual(result, { held: [page[0]], checked: 2 });
});
