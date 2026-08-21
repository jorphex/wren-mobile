import assert from "node:assert/strict";
import test from "node:test";

import {
  createWalletConnectSafePermissionGrant,
  parseWalletConnectSafeMethod,
  presentWalletConnectSafePermission,
  walletConnectSafePermissionCovers,
} from "./walletConnectSafeMethods";

const CHECKSUMMED = "0xBfa641051Ba0a0Ad1b0AcF549a89536A0D76472E";

test("bounds add-chain metadata and retains it only as a review subject", () => {
  const parsed = parseWalletConnectSafeMethod("wallet_addEthereumChain", [
    {
      chainId: "0x2105",
      chainName: "Base",
      nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
      rpcUrls: ["https://mainnet.base.org"],
      blockExplorerUrls: ["https://base.blockscout.com"],
      iconUrls: ["https://cdn.example/icon.svg"],
    },
  ]);
  assert.deepEqual(parsed, {
    method: "wallet_addEthereumChain",
    chainId: "eip155:8453",
    rpcChainId: "0x2105",
    chainName: "Base",
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: ["https://mainnet.base.org/"],
    blockExplorerUrls: ["https://base.blockscout.com/"],
    iconUrls: ["https://cdn.example/icon.svg"],
  });
  assert.throws(
    () =>
      parseWalletConnectSafeMethod("wallet_addEthereumChain", [
        {
          chainId: "0x02105",
          chainName: "Base",
          nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
          rpcUrls: ["https://mainnet.base.org"],
        },
      ]),
    /invalid-params/u,
  );
});

test("keeps Desktop-compatible watch-asset envelope but discards dapp metadata", () => {
  const parsed = parseWalletConnectSafeMethod("wallet_watchAsset", {
    type: "ERC20",
    options: {
      address: CHECKSUMMED,
      chainId: 8453,
      symbol: "spoof",
      name: "Spoof token",
      decimals: 2,
      image: "http://not-fetched.example/token.png",
    },
  });
  assert.deepEqual(parsed, {
    method: "wallet_watchAsset",
    type: "ERC20",
    address: CHECKSUMMED,
    chainId: "eip155:8453",
  });
  assert.throws(
    () =>
      parseWalletConnectSafeMethod("wallet_watchAsset", {
        type: "ERC20",
        options: { address: CHECKSUMMED.toLowerCase(), chainId: 8453 },
      }),
    /invalid-params/u,
  );
  assert.throws(
    () =>
      parseWalletConnectSafeMethod("wallet_watchAsset", {
        type: "ERC20",
        options: { address: CHECKSUMMED, chainId: "0x2105" },
      }),
    /invalid-params/u,
  );
});

test("parses only bounded native/ERC20 local asset queries", () => {
  const parsed = parseWalletConnectSafeMethod("wallet_getAssets", [
    {
      account: CHECKSUMMED.toLowerCase(),
      assetFilter: {
        "0x1": [
          { address: "native", type: "native" },
          { address: CHECKSUMMED.toLowerCase(), type: "erc20" },
        ],
      },
      assetTypeFilter: ["native", "erc20"],
      chainFilter: ["0x1"],
    },
  ]);
  assert.deepEqual(parsed, {
    method: "wallet_getAssets",
    mode: "erc7811",
    account: CHECKSUMMED.toLowerCase(),
    assetFilter: {
      "eip155:1": [
        { address: "native", type: "native" },
        { address: CHECKSUMMED.toLowerCase(), type: "erc20" },
      ],
    },
    assetTypeFilter: ["native", "erc20"],
    chainFilter: ["eip155:1"],
  });
  assert.throws(
    () =>
      parseWalletConnectSafeMethod("wallet_getAssets", [
        {
          account: CHECKSUMMED,
          assetTypeFilter: ["erc721"],
        },
      ]),
    /invalid-params/u,
  );
});

test("presents only a local session-scoped EIP-2255 caveat", () => {
  const grant = createWalletConnectSafePermissionGrant({
    sessionScope:
      "wc-session-v1:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    account: CHECKSUMMED,
    chains: ["eip155:1", "eip155:8453"],
    methods: ["eth_accounts", "wallet_getAssets"],
    expiresAt: 10_000,
  });
  assert.equal(
    walletConnectSafePermissionCovers(grant, {
      sessionScope: grant.sessionScope,
      account: CHECKSUMMED.toLowerCase(),
      chainId: "eip155:1",
      method: "wallet_getAssets",
      nowSeconds: 9_999,
    }),
    true,
  );
  assert.equal(
    walletConnectSafePermissionCovers(grant, {
      sessionScope: grant.sessionScope,
      account: CHECKSUMMED.toLowerCase(),
      chainId: "eip155:10",
      method: "wallet_getAssets",
      nowSeconds: 9_999,
    }),
    false,
  );
  assert.deepEqual(presentWalletConnectSafePermission(grant), {
    parentCapability: "eth_accounts",
    caveats: [
      {
        type: "wren:walletConnectSessionScope",
        value: {
          account: CHECKSUMMED.toLowerCase(),
          chains: ["0x1", "0x2105"],
          methods: ["eth_accounts", "wallet_getAssets"],
          expiresAt: 10_000,
        },
      },
    ],
  });
});
