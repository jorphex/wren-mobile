import assert from "node:assert/strict";
import { test } from "node:test";

import { computeRpcConfigFingerprint } from "../adapters/rpc/router";
import { createWatchOnlyAccount } from "../domain/account";
import { DEFAULT_EVM_CHAINS } from "../domain/chain";
import type { RpcEndpointHealth, RpcPort, RpcReadSession } from "../ports/rpc";
import {
  nativeBalanceRequestIdentity,
  readNativeBalance,
  selectVisibleNativeBalanceState,
} from "./nativeBalance";

class FakeRpc implements RpcPort {
  readonly calls: { readonly method: string; readonly params: unknown }[] = [];

  constructor(
    private readonly result: unknown,
    private readonly chainId = "eip155:1",
    private readonly configFingerprint = computeRpcConfigFingerprint({
      chainId: "eip155:1",
      endpoints: DEFAULT_EVM_CHAINS[0]!.rpcEndpoints,
    }),
  ) {}

  getChainId(): string {
    return this.chainId;
  }

  getConfigFingerprint(): string {
    return this.configFingerprint;
  }

  probe(): Promise<readonly RpcEndpointHealth[]> {
    return Promise.resolve([]);
  }

  getHealth(): readonly RpcEndpointHealth[] {
    return [];
  }

  getActiveEndpointId(): string | null {
    return "fake";
  }

  cancelPending(): void {}

  openReadSession(_allowedMethods: readonly string[]): Promise<RpcReadSession> {
    return Promise.reject(new Error("not used by native balance tests"));
  }

  request(method: string, params?: unknown): Promise<unknown> {
    this.calls.push({ method, params });
    return Promise.resolve(this.result);
  }
}

test("reads and binds a native balance to the exact account and chain", async () => {
  const account = createWatchOnlyAccount(
    "0x000000000000000000000000000000000000dEaD",
  );
  const chain = DEFAULT_EVM_CHAINS[0];
  assert.ok(chain);
  const rpc = new FakeRpc("0xde0b6b3a7640000");

  const snapshot = await readNativeBalance(rpc, account, chain, () => 1234);
  assert.deepEqual(rpc.calls, [
    {
      method: "eth_getBalance",
      params: [account.address, "latest"],
    },
  ]);
  assert.equal(snapshot.baseUnits, 1_000_000_000_000_000_000n);
  assert.equal(snapshot.address, account.address);
  assert.equal(snapshot.chainId, "eip155:1");
  assert.equal(snapshot.retrievedAtMs, 1234);
  assert.ok(Object.isFrozen(snapshot));
});

test("fails closed when RPC returns a noncanonical balance", async () => {
  const account = createWatchOnlyAccount(
    "0x000000000000000000000000000000000000dEaD",
  );
  const chain = DEFAULT_EVM_CHAINS[0];
  assert.ok(chain);
  await assert.rejects(() =>
    readNativeBalance(new FakeRpc("0x00"), account, chain),
  );
});

test("rejects an RPC port configured for another chain before reading", async () => {
  const account = createWatchOnlyAccount(
    "0x000000000000000000000000000000000000dEaD",
  );
  const chain = DEFAULT_EVM_CHAINS[0];
  assert.ok(chain);
  const rpc = new FakeRpc("0x1", "eip155:10");

  await assert.rejects(() => readNativeBalance(rpc, account, chain));
  assert.equal(rpc.calls.length, 0);
});

test("rejects an RPC port built from another endpoint configuration", async () => {
  const account = createWatchOnlyAccount(
    "0x000000000000000000000000000000000000dEaD",
  );
  const chain = DEFAULT_EVM_CHAINS[0];
  assert.ok(chain);
  const rpc = new FakeRpc(
    "0x1",
    chain.id,
    computeRpcConfigFingerprint({
      chainId: chain.id,
      endpoints: [
        { id: "other", url: "https://example.com/rpc", enabled: true },
      ],
    }),
  );

  await assert.rejects(() => readNativeBalance(rpc, account, chain));
  assert.equal(rpc.calls.length, 0);
});

test("hides a prior balance synchronously when its account or chain identity changes", async () => {
  const account = createWatchOnlyAccount(
    "0x000000000000000000000000000000000000dEaD",
  );
  const chain = DEFAULT_EVM_CHAINS[0];
  const otherChain = DEFAULT_EVM_CHAINS[1];
  assert.ok(chain && otherChain);
  const identity = nativeBalanceRequestIdentity(account, chain, true);
  const otherIdentity = nativeBalanceRequestIdentity(account, otherChain, true);
  assert.ok(identity && otherIdentity);
  const balance = await readNativeBalance(
    new FakeRpc("0x0"),
    account,
    chain,
    () => 1234,
  );

  assert.equal(
    selectVisibleNativeBalanceState(
      { phase: "ready", identity, balance },
      otherIdentity,
    ).phase,
    "idle",
  );
  assert.equal(
    selectVisibleNativeBalanceState(
      { phase: "ready", identity, balance },
      identity,
    ).phase,
    "ready",
  );
});
