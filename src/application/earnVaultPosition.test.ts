import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { computeRpcConfigFingerprint } from "../adapters/rpc/router";
import {
  createSecretAccount,
  createWatchOnlyAccount,
  type Account,
} from "../domain/account";
import { DEFAULT_EVM_CHAINS, type EvmChainConfig } from "../domain/chain";
import { getEarnVariants, getEarnVault } from "../domain/earn";
import type { RpcEndpointHealth, RpcPort, RpcReadSession } from "../ports/rpc";
import {
  EarnVaultPositionError,
  readEarnVaultPosition,
} from "./earnVaultPosition";

const mainnet = DEFAULT_EVM_CHAINS[0]!;
const watchAccount = createWatchOnlyAccount(
  "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045",
);
const secretAccount = createSecretAccount({
  type: "private-key",
  address: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
  vaultId: "ab".repeat(16),
  derivationPath: null,
});
const blockHash = `0x${"11".repeat(32)}`;
const otherBlockHash = `0x${"22".repeat(32)}`;
const BALANCE_OF_SELECTOR = "70a08231";
const CONVERT_TO_ASSETS_SELECTOR = "07a2d13a";
const COOLDOWN_DURATION_CALLDATA = "0x35269315";
const WITHDRAWAL_WINDOW_CALLDATA = "0xd19bd0a7";
const GET_COOLDOWN_STATUS_SELECTOR = "c4c53a42";

type Reply = (
  method: string,
  params: unknown,
  call: number,
) => Promise<unknown> | unknown;

class FakeRpc implements RpcPort {
  readonly calls: { readonly method: string; readonly params: unknown }[] = [];
  allowedMethods: readonly string[] | null = null;
  openCalls = 0;
  closeCalls = 0;
  cancelCalls = 0;

  constructor(
    private readonly reply: Reply,
    chain: EvmChainConfig = mainnet,
    private readonly claimedChainId = chain.id,
    private readonly fingerprint = computeRpcConfigFingerprint({
      chainId: chain.id,
      endpoints: chain.rpcEndpoints,
    }),
    private readonly cleanupThrows = false,
    private readonly onClose?: () => void,
  ) {}

  getChainId(): string {
    return this.claimedChainId;
  }
  getConfigFingerprint(): string {
    return this.fingerprint;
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
  cancelPending(): void {
    this.cancelCalls += 1;
    if (this.cleanupThrows) throw new Error("cleanup secret");
  }
  openReadSession(allowedMethods: readonly string[]): Promise<RpcReadSession> {
    this.openCalls += 1;
    this.allowedMethods = Object.freeze([...allowedMethods]);
    return Promise.resolve({
      request: async (method, params) => {
        const call = this.calls.length;
        this.calls.push({ method, params });
        return this.reply(method, params, call);
      },
      close: () => {
        this.closeCalls += 1;
        this.onClose?.();
        if (this.cleanupThrows) throw new Error("cleanup secret");
      },
    });
  }
  request(): Promise<unknown> {
    throw new Error("unpinned request must not be used");
  }
}

class PendingOpenRpc extends FakeRpc {
  private resolveOpen: ((session: RpcReadSession) => void) | undefined;

  override openReadSession(
    allowedMethods: readonly string[],
  ): Promise<RpcReadSession> {
    this.openCalls += 1;
    this.allowedMethods = Object.freeze([...allowedMethods]);
    return new Promise<RpcReadSession>((resolve) => {
      this.resolveOpen = resolve;
    });
  }

  releaseOpen(): void {
    this.resolveOpen?.({
      request: () => Promise.reject(new Error("cancelled acquisition")),
      close: () => {
        this.closeCalls += 1;
      },
    });
  }
}

function word(value: bigint): string {
  return `0x${value.toString(16).padStart(64, "0")}`;
}

function statusWords(end: bigint, windowEnd: bigint, shares: bigint): string {
  return `0x${[end, windowEnd, shares]
    .map((value) => value.toString(16).padStart(64, "0"))
    .join("")}`;
}

function block(number = "0x10", hash = blockHash) {
  return { number, hash, transactions: [] };
}

function callData(params: unknown): string {
  return (params as readonly [Readonly<{ readonly data: string }>, unknown])[0]
    .data;
}

function successfulReply(cooldownShares = 0n, shares = 0n, assets = 0n): Reply {
  return (method, params) => {
    if (method === "eth_getBlockByNumber") return block();
    if (method === "eth_chainId") return "0x1";
    const data = callData(params);
    if (data.startsWith(`0x${BALANCE_OF_SELECTOR}`)) return word(shares);
    if (data.startsWith(`0x${CONVERT_TO_ASSETS_SELECTOR}`)) {
      return word(assets);
    }
    if (data === COOLDOWN_DURATION_CALLDATA) return word(120n);
    if (data === WITHDRAWAL_WINDOW_CALLDATA) return word(60n);
    if (data.startsWith(`0x${GET_COOLDOWN_STATUS_SELECTOR}`)) {
      return statusWords(2_000n, 2_060n, cooldownShares);
    }
    throw new Error("unexpected RPC call");
  };
}

function addressCalldata(selector: string, address: string): string {
  return `0x${selector}${"0".repeat(24)}${address.slice(2).toLowerCase()}`;
}

function anchoredCall(to: string, data: string) {
  return {
    method: "eth_call",
    params: [
      { to, data },
      { blockHash, requireCanonical: true },
    ],
  };
}

function expectedCalls(vaultId: string, account: Account) {
  const vault = getEarnVault(vaultId);
  const variants = getEarnVariants(vaultId);
  assert.ok(vault);
  assert.ok(variants);
  const calls: { readonly method: string; readonly params: unknown }[] = [
    { method: "eth_getBlockByNumber", params: ["latest", false] },
    anchoredCall(
      vault.asset.address,
      addressCalldata(BALANCE_OF_SELECTOR, account.address),
    ),
  ];
  for (const variant of variants) {
    calls.push(
      anchoredCall(
        variant.address,
        addressCalldata(BALANCE_OF_SELECTOR, account.address),
      ),
    );
  }
  for (const variant of variants) {
    calls.push(
      anchoredCall(
        variant.address,
        `0x${CONVERT_TO_ASSETS_SELECTOR}${word(0n).slice(2)}`,
      ),
    );
  }
  if (vault.kind === "yvUSD") {
    const locked = variants.find((variant) => variant.id === "locked");
    assert.ok(locked);
    calls.push(
      anchoredCall(locked.address, COOLDOWN_DURATION_CALLDATA),
      anchoredCall(locked.address, WITHDRAWAL_WINDOW_CALLDATA),
      anchoredCall(
        locked.address,
        addressCalldata(GET_COOLDOWN_STATUS_SELECTOR, account.address),
      ),
    );
  }
  calls.push(
    { method: "eth_getBlockByNumber", params: ["0x10", false] },
    { method: "eth_chainId", params: [] },
  );
  return calls;
}

function assertReaderError(code: EarnVaultPositionError["code"]) {
  return (error: unknown) => {
    assert.ok(error instanceof EarnVaultPositionError);
    assert.equal(error.code, code);
    assert.equal(error.message, `Earn vault position read failed: ${code}`);
    return true;
  };
}

describe("dormant Earn vault position reader", () => {
  test("uses exact pinned direct, yBOLD, and yvUSD catalog call sequences", async () => {
    for (const [vaultId, expectedCount] of [
      ["ethereum-yvusds-1", 6],
      ["ethereum-ybold", 8],
      ["ethereum-yvusd", 11],
    ] as const) {
      const rpc = new FakeRpc(successfulReply());
      const snapshot = await readEarnVaultPosition(
        rpc,
        watchAccount,
        mainnet,
        vaultId,
        { nowMs: () => 1_000_000 },
      );

      assert.deepEqual(rpc.allowedMethods, [
        "eth_getBlockByNumber",
        "eth_call",
        "eth_chainId",
      ]);
      assert.equal(rpc.calls.length, expectedCount);
      assert.deepEqual(rpc.calls, expectedCalls(vaultId, watchAccount));
      assert.equal(snapshot.vaultId, vaultId);
      assert.equal(snapshot.accountAddress, watchAccount.address);
      assert.deepEqual(snapshot.anchor, { number: 16n, hash: blockHash });
      assert.equal(snapshot.retrievedAtMs, 1_000_000);
      assert.equal(rpc.closeCalls, 1);
      assert.equal(rpc.cancelCalls, 0);
    }
  });

  test("always converts zero shares and derives a cooldown-only position", async () => {
    const zeroRpc = new FakeRpc(successfulReply());
    const direct = await readEarnVaultPosition(
      zeroRpc,
      secretAccount,
      mainnet,
      "ethereum-yvusds-1",
      { nowMs: () => 1_000_000 },
    );
    assert.equal(direct.variants[0]?.sharesBaseUnits, 0n);
    assert.equal(direct.variants[0]?.assetsBaseUnits, 0n);
    assert.equal(
      callData(zeroRpc.calls[3]?.params),
      `0x${CONVERT_TO_ASSETS_SELECTOR}${word(0n).slice(2)}`,
    );

    const cooldownRpc = new FakeRpc(successfulReply(7n));
    const yvUsd = await readEarnVaultPosition(
      cooldownRpc,
      watchAccount,
      mainnet,
      "ethereum-yvusd",
      { nowMs: () => 1_000_000 },
    );
    assert.equal(yvUsd.hasPosition, true);
    assert.equal(yvUsd.variants[1]?.sharesBaseUnits, 0n);
    assert.equal(yvUsd.variants[1]?.cooldown?.sharesBaseUnits, 7n);
    assert.equal(yvUsd.variants[1]?.cooldown?.status, "cooling-down");
  });

  test("rejects invalid authority, vault, chain, and provenance before RPC I/O", async () => {
    const rpc = new FakeRpc(successfulReply());
    for (const request of [
      () =>
        readEarnVaultPosition(
          rpc,
          { ...watchAccount, extra: true } as unknown as Account,
          mainnet,
          "ethereum-yvusds-1",
        ),
      () =>
        readEarnVaultPosition(rpc, watchAccount, mainnet, "ethereum-unknown"),
      () =>
        readEarnVaultPosition(
          rpc,
          watchAccount,
          mainnet,
          "x".repeat(1_000_000),
        ),
      () =>
        readEarnVaultPosition(
          rpc,
          watchAccount,
          DEFAULT_EVM_CHAINS.find(({ id }) => id === "eip155:8453")!,
          "ethereum-yvusds-1",
        ),
      () =>
        readEarnVaultPosition(
          rpc,
          watchAccount,
          { ...mainnet, enabled: false },
          "ethereum-yvusds-1",
        ),
    ]) {
      await assert.rejects(request, assertReaderError("invalid-request"));
    }
    assert.equal(rpc.openCalls, 0);
    assert.equal(rpc.cancelCalls, 0);

    const wrongChain = new FakeRpc(successfulReply(), mainnet, "eip155:10");
    await assert.rejects(
      () =>
        readEarnVaultPosition(
          wrongChain,
          watchAccount,
          mainnet,
          "ethereum-yvusds-1",
        ),
      assertReaderError("network-changed"),
    );
    assert.equal(wrongChain.openCalls, 0);
    assert.equal(wrongChain.cancelCalls, 0);

    const wrongFingerprint = new FakeRpc(
      successfulReply(),
      mainnet,
      mainnet.id,
      `0x${"99".repeat(32)}`,
    );
    await assert.rejects(
      () =>
        readEarnVaultPosition(
          wrongFingerprint,
          watchAccount,
          mainnet,
          "ethereum-yvusds-1",
        ),
      assertReaderError("network-changed"),
    );
    assert.equal(wrongFingerprint.openCalls, 0);
  });

  test("fails all-or-nothing on hostile, malformed, or reverted RPC evidence", async () => {
    const hostileReplies: readonly Reply[] = [
      (method, params) => {
        if (method === "eth_getBlockByNumber") return block();
        if (method === "eth_chainId") return "0x1";
        return callData(params).startsWith(`0x${BALANCE_OF_SELECTOR}`)
          ? "0x0"
          : word(0n);
      },
      (method, params) => {
        if (method === "eth_getBlockByNumber") return block();
        if (method === "eth_chainId") return "0x1";
        return callData(params).startsWith(`0x${BALANCE_OF_SELECTOR}`)
          ? `0x${"0".repeat(1_000_000)}`
          : word(0n);
      },
      () => Promise.reject(new Error("revert https://secret.example/rpc")),
      (method, params) => {
        if (method === "eth_getBlockByNumber") {
          const accessor = { number: "0x10", hash: blockHash };
          Object.defineProperty(accessor, "number", {
            enumerable: true,
            get: () => "0x10",
          });
          return accessor;
        }
        if (method === "eth_chainId") return "0x1";
        return callData(params).startsWith(`0x${BALANCE_OF_SELECTOR}`)
          ? word(0n)
          : word(0n);
      },
    ];

    for (const reply of hostileReplies) {
      const rpc = new FakeRpc(reply);
      let failure: unknown;
      try {
        await readEarnVaultPosition(
          rpc,
          watchAccount,
          mainnet,
          "ethereum-yvusds-1",
        );
      } catch (error) {
        failure = error;
      }
      assert.ok(failure instanceof EarnVaultPositionError);
      assert.equal(failure.code, "rpc-failed");
      assert.equal(String(failure).includes("secret.example"), false);
      assert.equal(rpc.closeCalls <= 1, true);
      assert.equal(rpc.cancelCalls, 0);
    }
  });

  test("rejects malformed asset, conversion, and cooldown group results", async () => {
    const cases: readonly {
      readonly vaultId: string;
      readonly malformedCall: number;
    }[] = [
      { vaultId: "ethereum-yvusds-1", malformedCall: 1 },
      { vaultId: "ethereum-yvusds-1", malformedCall: 3 },
      { vaultId: "ethereum-yvusd", malformedCall: 6 },
      { vaultId: "ethereum-yvusd", malformedCall: 8 },
    ];
    for (const { vaultId, malformedCall } of cases) {
      const rpc = new FakeRpc((method, params, call) => {
        if (method === "eth_getBlockByNumber") return block();
        if (method === "eth_chainId") return "0x1";
        if (call === malformedCall) return "0x0";
        const data = callData(params);
        if (data.startsWith(`0x${GET_COOLDOWN_STATUS_SELECTOR}`)) {
          return statusWords(0n, 0n, 0n);
        }
        return word(0n);
      });
      await assert.rejects(
        () => readEarnVaultPosition(rpc, watchAccount, mainnet, vaultId),
        assertReaderError("rpc-failed"),
      );
      assert.equal(rpc.closeCalls, 1);
      assert.equal(rpc.cancelCalls, 0);
    }
  });

  test("a malformed grouped result closes the session while a peer is stalled", async () => {
    let rejectPeer: ((reason?: unknown) => void) | undefined;
    let peerClosed = false;
    const rpc = new FakeRpc(
      (method, _params, call) => {
        if (method === "eth_getBlockByNumber") return block();
        if (call === 1) return "0x0";
        if (call === 2) {
          return new Promise<unknown>((_resolve, reject) => {
            rejectPeer = reject;
          });
        }
        return word(0n);
      },
      mainnet,
      mainnet.id,
      computeRpcConfigFingerprint({
        chainId: mainnet.id,
        endpoints: mainnet.rpcEndpoints,
      }),
      false,
      () => {
        peerClosed = true;
        rejectPeer?.(new Error("closed stalled peer"));
      },
    );
    await assert.rejects(
      () =>
        readEarnVaultPosition(rpc, watchAccount, mainnet, "ethereum-yvusds-1"),
      assertReaderError("rpc-failed"),
    );
    assert.equal(peerClosed, true);
    assert.equal(rpc.closeCalls, 1);
    assert.equal(rpc.cancelCalls, 0);
  });

  test("validates the complete share group before dispatching any conversions", async () => {
    const rpc = new FakeRpc((method, _params, call) => {
      if (method === "eth_getBlockByNumber") return block();
      if (method === "eth_chainId") return "0x1";
      return call === 3 ? "0x0" : word(0n);
    });
    await assert.rejects(
      () => readEarnVaultPosition(rpc, watchAccount, mainnet, "ethereum-ybold"),
      assertReaderError("rpc-failed"),
    );
    assert.equal(
      rpc.calls.some(
        ({ method, params }) =>
          method === "eth_call" &&
          callData(params).startsWith(`0x${CONVERT_TO_ASSETS_SELECTOR}`),
      ),
      false,
    );
    assert.equal(rpc.closeCalls, 1);
    assert.equal(rpc.cancelCalls, 0);
  });

  test("fails closed when the numbered anchor changes", async () => {
    const rpc = new FakeRpc((method, params, call) => {
      if (method === "eth_getBlockByNumber") {
        return call === 4 ? block("0x10", otherBlockHash) : block();
      }
      if (method === "eth_chainId") return "0x1";
      const data = callData(params);
      if (data.startsWith(`0x${BALANCE_OF_SELECTOR}`)) return word(0n);
      return word(0n);
    });
    await assert.rejects(
      () =>
        readEarnVaultPosition(rpc, watchAccount, mainnet, "ethereum-yvusds-1"),
      assertReaderError("anchor-changed"),
    );
    assert.equal(rpc.calls.at(-1)?.method, "eth_getBlockByNumber");
    assert.equal(rpc.closeCalls, 1);
    assert.equal(rpc.cancelCalls, 0);
  });

  test("rejects a final same-session chain mismatch", async () => {
    const rpc = new FakeRpc((method, params) => {
      if (method === "eth_getBlockByNumber") return block();
      if (method === "eth_chainId") return "0x2";
      const data = callData(params);
      if (data.startsWith(`0x${BALANCE_OF_SELECTOR}`)) return word(0n);
      return word(0n);
    });
    await assert.rejects(
      () =>
        readEarnVaultPosition(rpc, watchAccount, mainnet, "ethereum-yvusds-1"),
      assertReaderError("network-changed"),
    );
    assert.deepEqual(rpc.calls.at(-1), {
      method: "eth_chainId",
      params: [],
    });
    assert.equal(rpc.closeCalls, 1);
    assert.equal(rpc.cancelCalls, 0);
  });

  test("rejects an ignored-abort late result and cleans up", async () => {
    let resolvePending!: (value: unknown) => void;
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const rpc = new FakeRpc(() => {
      markStarted();
      return new Promise<unknown>((resolve) => {
        resolvePending = resolve;
      });
    });
    const controller = new AbortController();
    const pending = readEarnVaultPosition(
      rpc,
      watchAccount,
      mainnet,
      "ethereum-yvusds-1",
      { signal: controller.signal },
    );
    await started;
    controller.abort();
    resolvePending(block());
    await assert.rejects(() => pending, assertReaderError("cancelled"));
    assert.equal(rpc.closeCalls >= 1, true);
    assert.equal(rpc.cancelCalls, 0);
  });

  test("uses router-wide cancellation only while session acquisition is pending", async () => {
    const rpc = new PendingOpenRpc(successfulReply());
    const controller = new AbortController();
    const pending = readEarnVaultPosition(
      rpc,
      watchAccount,
      mainnet,
      "ethereum-yvusds-1",
      { signal: controller.signal },
    );
    await new Promise<void>((resolve) => queueMicrotask(resolve));
    assert.equal(rpc.openCalls, 1);
    controller.abort();
    assert.equal(rpc.cancelCalls, 1);
    rpc.releaseOpen();
    await assert.rejects(() => pending, assertReaderError("cancelled"));
    assert.equal(rpc.closeCalls, 1);
    assert.equal(rpc.cancelCalls, 1);
  });

  test("contains clock and cleanup failures without releasing partial evidence", async () => {
    const rpc = new FakeRpc(
      successfulReply(),
      mainnet,
      mainnet.id,
      computeRpcConfigFingerprint({
        chainId: mainnet.id,
        endpoints: mainnet.rpcEndpoints,
      }),
      true,
    );
    await assert.rejects(
      () =>
        readEarnVaultPosition(rpc, watchAccount, mainnet, "ethereum-yvusds-1", {
          nowMs: () => {
            throw new Error("clock secret");
          },
        }),
      assertReaderError("invalid-clock"),
    );
    assert.equal(rpc.closeCalls, 1);
    assert.equal(rpc.cancelCalls, 0);
  });
});
