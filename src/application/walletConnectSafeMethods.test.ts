import assert from "node:assert/strict";
import test from "node:test";

import { createEvmChain } from "../domain/chain";
import { createDappGuardrailSessionScopeId } from "../domain/dappGuardrail";
import {
  createWalletConnectSafePermissionGrant,
  type WalletConnectSafePermissionGrant,
} from "../domain/walletConnectSafeMethods";
import {
  createWalletConnectSafeMethodsService,
  WalletConnectSafeMethodFailure,
  type WalletConnectSafeMethodsDependencies,
} from "./walletConnectSafeMethods";

const TOPIC = "a".repeat(64);
const CHECKSUMMED = "0xBfa641051Ba0a0Ad1b0AcF549a89536A0D76472E";
const ACCOUNT = CHECKSUMMED.toLowerCase();
const SESSION_SCOPE = createDappGuardrailSessionScopeId(TOPIC);
const CHAIN = createEvmChain({
  id: "eip155:1",
  name: "Ethereum",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcEndpoints: [
    { id: "rpc-1", url: "https://rpc.example.test", enabled: true },
  ],
  source: "builtin",
  enabled: true,
  testnet: false,
});

function context(
  method: Parameters<
    WalletConnectSafeMethodsDependencies["authority"]["reAdmit"]
  >[0]["method"],
) {
  return {
    topic: TOPIC,
    requestId: 7,
    chainId: "eip155:1",
    method,
    expiresAt: 1_100,
  } as const;
}

function dependencies() {
  let now = 1_000;
  let liveMethods = [
    "eth_accounts",
    "wallet_getPermissions",
    "wallet_requestPermissions",
    "wallet_getAssets",
    "wallet_watchAsset",
    "wallet_addEthereumChain",
  ];
  const saved: WalletConnectSafePermissionGrant[] = [];
  const tokenCommits: { reviewId: string; fingerprint: string }[] = [];
  const savedChains: string[] = [];
  const value: WalletConnectSafeMethodsDependencies = {
    nowSeconds: () => now,
    randomBytes: async () =>
      Uint8Array.from({ length: 16 }, (_, index) => index),
    authority: {
      async reAdmit() {
        return {
          account: ACCOUNT,
          chains: ["eip155:1"],
          methods: liveMethods,
          sessionExpiresAt: 2_000,
        };
      },
    },
    chains: {
      async findConfigured(chainId) {
        return chainId === "eip155:1" ? CHAIN : undefined;
      },
      async saveUserApprovedCustomChain(request) {
        savedChains.push(request.chainId);
        return createEvmChain({
          ...CHAIN,
          id: request.chainId,
          name: request.chainName,
          nativeCurrency: request.nativeCurrency,
          rpcEndpoints: [
            { id: "rpc-1", url: request.rpcUrls[0]!, enabled: true },
          ],
          source: "custom",
        });
      },
    },
    tokens: {
      async prepareUserReview(input) {
        return {
          reviewId: "token-review:one",
          fingerprint:
            "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          expiresAt: 1_500,
          chainId: input.chainId,
          address: input.address,
          state: "review-required" as const,
        };
      },
      async commitUserApprovedReview(input) {
        tokenCommits.push({
          reviewId: input.reviewId,
          fingerprint: input.fingerprint,
        });
      },
      cancelUserReview() {},
      async listAccepted() {
        return [];
      },
    },
    permissions: {
      async read() {
        return saved.at(-1);
      },
      async saveUserApproved(grant) {
        saved.push(grant);
        return grant;
      },
    },
    assets: {
      async readKnownAssets() {
        return [
          {
            chainId: "eip155:1",
            address: "native" as const,
            type: "native" as const,
            balance: "0x1" as const,
            metadata: { name: "Ether", symbol: "ETH", decimals: 18 },
          },
          {
            chainId: "eip155:1",
            address: ACCOUNT,
            type: "erc20" as const,
            balance: "0x2" as const,
            metadata: { name: "Token", symbol: "TOK", decimals: 18 },
          },
        ];
      },
    },
  };
  return {
    value,
    saved,
    tokenCommits,
    savedChains,
    setNow(value: number) {
      now = value;
    },
    setLiveMethods(value: string[]) {
      liveMethods = value;
    },
  };
}

test("permission requests persist only on matching explicit approval", async () => {
  const fixture = dependencies();
  const service = createWalletConnectSafeMethodsService(fixture.value);
  const initial = await service.resolve({
    context: context("wallet_requestPermissions"),
    params: [{ eth_accounts: { requiredMethods: ["wallet_getAssets"] } }],
  });
  assert.equal(initial.state, "review-required");
  if (initial.state !== "review-required") assert.fail();
  assert.equal(fixture.saved.length, 0);
  const result = await service.approve({
    reviewId: initial.review.reviewId,
    fingerprint: initial.review.fingerprint,
  });
  assert.equal(fixture.saved.length, 1);
  assert.deepEqual(fixture.saved[0]?.methods, [
    "eth_accounts",
    "wallet_getAssets",
  ]);
  assert.equal(Array.isArray(result), true);
  if (!Array.isArray(result)) assert.fail();
  assert.equal(result[0]?.parentCapability, "eth_accounts");
  const permissions = await service.resolve({
    context: context("wallet_getPermissions"),
    params: [],
  });
  assert.deepEqual(permissions, { state: "result", value: result });
});

test("permission requests reject unsafe methods instead of silently widening", async () => {
  const fixture = dependencies();
  const service = createWalletConnectSafeMethodsService(fixture.value);
  await assert.rejects(
    service.resolve({
      context: context("wallet_requestPermissions"),
      params: [
        {
          eth_accounts: {
            requiredMethods: ["eth_sendTransaction"],
          },
        },
      ],
    }),
    (error: unknown) =>
      error instanceof WalletConnectSafeMethodFailure &&
      error.code === "required-method-unsupported",
  );
  assert.equal(fixture.saved.length, 0);
});

test("permission-store results must retain exact canonical grant authority", async () => {
  const fixture = dependencies();
  const valid = createWalletConnectSafePermissionGrant({
    sessionScope: SESSION_SCOPE,
    account: ACCOUNT,
    chains: ["eip155:1"],
    methods: ["eth_accounts", "wallet_getAssets"],
    expiresAt: 2_000,
  });
  const service = createWalletConnectSafeMethodsService({
    ...fixture.value,
    permissions: {
      async read() {
        return {
          ...valid,
          methods: ["eth_accounts", "wallet_getAssets", "wallet_getAssets"],
        };
      },
      async saveUserApproved() {
        return createWalletConnectSafePermissionGrant({
          ...valid,
          methods: ["eth_accounts", "wallet_getAssets", "wallet_watchAsset"],
        });
      },
    },
  });
  await assert.rejects(
    service.resolve({
      context: context("wallet_getAssets"),
      params: [{ account: ACCOUNT }],
    }),
    (error: unknown) =>
      error instanceof WalletConnectSafeMethodFailure &&
      error.code === "permission-required",
  );

  const pending = await service.resolve({
    context: context("wallet_requestPermissions"),
    params: [{ eth_accounts: { requiredMethods: ["wallet_getAssets"] } }],
  });
  assert.equal(pending.state, "review-required");
  if (pending.state !== "review-required") assert.fail();
  await assert.rejects(
    service.approve({
      reviewId: pending.review.reviewId,
      fingerprint: pending.review.fingerprint,
    }),
    (error: unknown) =>
      error instanceof WalletConnectSafeMethodFailure &&
      error.code === "registry-unavailable",
  );
});

test("asset reads require the session grant and use the bounded local asset port", async () => {
  const fixture = dependencies();
  const service = createWalletConnectSafeMethodsService(fixture.value);
  await assert.rejects(
    service.resolve({
      context: context("wallet_getAssets"),
      params: [{ account: ACCOUNT, chainFilter: ["0x1"] }],
    }),
    (error: unknown) =>
      error instanceof WalletConnectSafeMethodFailure &&
      error.code === "permission-required",
  );
  fixture.saved.push(
    createWalletConnectSafePermissionGrant({
      sessionScope: SESSION_SCOPE,
      account: ACCOUNT,
      chains: ["eip155:1"],
      methods: ["eth_accounts", "wallet_getAssets"],
      expiresAt: 2_000,
    }),
  );
  const result = await service.resolve({
    context: context("wallet_getAssets"),
    params: [{ account: ACCOUNT, chainFilter: ["0x1", "0x2"] }],
  });
  assert.deepEqual(result, {
    state: "result",
    value: {
      mode: "erc7811",
      value: {
        "0x1": [
          {
            address: "native",
            balance: "0x1",
            type: "native",
            metadata: { name: "Ether", symbol: "ETH", decimals: 18 },
          },
          {
            address: ACCOUNT,
            balance: "0x2",
            type: "erc20",
            metadata: { name: "Token", symbol: "TOK", decimals: 18 },
          },
        ],
      },
    },
  });
});

test("watch-asset preserves EIP-55 observation input and commits only after approval", async () => {
  const fixture = dependencies();
  const service = createWalletConnectSafeMethodsService(fixture.value);
  fixture.saved.push(
    createWalletConnectSafePermissionGrant({
      sessionScope: SESSION_SCOPE,
      account: ACCOUNT,
      chains: ["eip155:1"],
      methods: ["eth_accounts", "wallet_watchAsset"],
      expiresAt: 2_000,
    }),
  );
  const pending = await service.resolve({
    context: context("wallet_watchAsset"),
    params: {
      type: "ERC20",
      options: {
        address: CHECKSUMMED,
        chainId: 1,
        symbol: "spoof",
        decimals: 2,
      },
    },
  });
  assert.equal(pending.state, "review-required");
  if (pending.state !== "review-required") assert.fail();
  assert.equal(pending.review.tokenReview?.address, CHECKSUMMED);
  assert.equal(fixture.tokenCommits.length, 0);
  assert.equal(
    await service.approve({
      reviewId: pending.review.reviewId,
      fingerprint: pending.review.fingerprint,
    }),
    true,
  );
  assert.deepEqual(fixture.tokenCommits, [
    {
      reviewId: "token-review:one",
      fingerprint:
        "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    },
  ]);
});

test("new chains stay behind a user approval and custom-network policy handoff", async () => {
  const fixture = dependencies();
  const service = createWalletConnectSafeMethodsService(fixture.value);
  fixture.saved.push(
    createWalletConnectSafePermissionGrant({
      sessionScope: SESSION_SCOPE,
      account: ACCOUNT,
      chains: ["eip155:1"],
      methods: ["eth_accounts", "wallet_addEthereumChain"],
      expiresAt: 2_000,
    }),
  );
  const pending = await service.resolve({
    context: context("wallet_addEthereumChain"),
    params: [
      {
        chainId: "0x2105",
        chainName: "Base",
        nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
        rpcUrls: ["https://mainnet.base.org"],
      },
    ],
  });
  assert.equal(pending.state, "review-required");
  if (pending.state !== "review-required") assert.fail();
  assert.equal(pending.review.chainDisposition, "custom-policy-required");
  assert.deepEqual(fixture.savedChains, []);
  await service.approve({
    reviewId: pending.review.reviewId,
    fingerprint: pending.review.fingerprint,
  });
  assert.deepEqual(fixture.savedChains, ["eip155:8453"]);
});

test("approval fails closed after live authority changes", async () => {
  const fixture = dependencies();
  const service = createWalletConnectSafeMethodsService(fixture.value);
  const pending = await service.resolve({
    context: context("wallet_requestPermissions"),
    params: [{ eth_accounts: {} }],
  });
  assert.equal(pending.state, "review-required");
  if (pending.state !== "review-required") assert.fail();
  fixture.setLiveMethods([
    "eth_accounts",
    "wallet_getPermissions",
    "wallet_requestPermissions",
  ]);
  await assert.rejects(
    service.approve({
      reviewId: pending.review.reviewId,
      fingerprint: pending.review.fingerprint,
    }),
    (error: unknown) =>
      error instanceof WalletConnectSafeMethodFailure &&
      error.code === "session-unavailable",
  );
  assert.equal(fixture.saved.length, 0);
});

test("session cleanup retires a pending approval before a late UI result", async () => {
  const fixture = dependencies();
  const service = createWalletConnectSafeMethodsService(fixture.value);
  const pending = await service.resolve({
    context: context("wallet_requestPermissions"),
    params: [{ eth_accounts: {} }],
  });
  assert.equal(pending.state, "review-required");
  if (pending.state !== "review-required") assert.fail();
  assert.equal(await service.cancelForSessionScope(SESSION_SCOPE), 1);
  await assert.rejects(
    service.approve({
      reviewId: pending.review.reviewId,
      fingerprint: pending.review.fingerprint,
    }),
    (error: unknown) =>
      error instanceof WalletConnectSafeMethodFailure &&
      error.code === "review-unavailable",
  );
  assert.equal(fixture.saved.length, 0);
});

test("an abort fence rejects a late local-port result without persistence", async () => {
  const fixture = dependencies();
  let sawSignal = false;
  const service = createWalletConnectSafeMethodsService({
    ...fixture.value,
    authority: {
      async reAdmit(_context, options) {
        sawSignal = options.signal instanceof AbortSignal;
        return new Promise(() => undefined);
      },
    },
  });
  const controller = new AbortController();
  const resolution = service.resolve(
    { context: context("wallet_getPermissions"), params: [] },
    { signal: controller.signal },
  );
  controller.abort();
  await assert.rejects(
    resolution,
    (error: unknown) =>
      error instanceof WalletConnectSafeMethodFailure &&
      error.code === "cancelled",
  );
  assert.equal(sawSignal, true);
});

test("a configured but disabled add-chain target is honestly unavailable", async () => {
  const fixture = dependencies();
  fixture.saved.push(
    createWalletConnectSafePermissionGrant({
      sessionScope: SESSION_SCOPE,
      account: ACCOUNT,
      chains: ["eip155:1"],
      methods: ["eth_accounts", "wallet_addEthereumChain"],
      expiresAt: 2_000,
    }),
  );
  const service = createWalletConnectSafeMethodsService({
    ...fixture.value,
    chains: {
      ...fixture.value.chains,
      async findConfigured(chainId) {
        return chainId === "eip155:8453"
          ? { ...CHAIN, id: "eip155:8453", enabled: false }
          : CHAIN;
      },
    },
  });
  await assert.rejects(
    service.resolve({
      context: context("wallet_addEthereumChain"),
      params: [
        {
          chainId: "0x2105",
          chainName: "Base",
          nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
          rpcUrls: ["https://mainnet.base.org"],
        },
      ],
    }),
    (error: unknown) =>
      error instanceof WalletConnectSafeMethodFailure &&
      error.code === "chain-unavailable" &&
      error.jsonRpcCode === 4901,
  );
  assert.deepEqual(fixture.savedChains, []);
});

test("asset output rejects balances outside canonical uint256", async () => {
  const fixture = dependencies();
  fixture.saved.push(
    createWalletConnectSafePermissionGrant({
      sessionScope: SESSION_SCOPE,
      account: ACCOUNT,
      chains: ["eip155:1"],
      methods: ["eth_accounts", "wallet_getAssets"],
      expiresAt: 2_000,
    }),
  );
  const service = createWalletConnectSafeMethodsService({
    ...fixture.value,
    assets: {
      async readKnownAssets() {
        return [
          {
            chainId: "eip155:1",
            address: "native" as const,
            type: "native" as const,
            balance: `0x${"1".repeat(65)}` as `0x${string}`,
            metadata: { name: "Ether", symbol: "ETH", decimals: 18 },
          },
        ];
      },
    },
  });
  await assert.rejects(
    service.resolve({
      context: context("wallet_getAssets"),
      params: [{ account: ACCOUNT }],
    }),
    (error: unknown) =>
      error instanceof WalletConnectSafeMethodFailure &&
      error.code === "asset-read-unavailable",
  );
});
