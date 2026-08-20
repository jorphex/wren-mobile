import assert from "node:assert/strict";
import test from "node:test";

import type { WalletConnectSessionView } from "../../adapters/walletConnect/client";
import { DEFAULT_EVM_CHAINS } from "../../domain/chain";
import {
  formatWalletConnectSessionExpiry,
  presentWalletConnectSessionPermissions,
} from "./sessionPresentation";

const session: WalletConnectSessionView = {
  id: "opaque-session-id",
  name: "Example app",
  url: "https://example.test",
  accountAddress: "0x0000000000000000000000000000000000000001",
  accountAvailability: "single",
  permissionsAvailable: true,
  chains: ["eip155:1", "eip155:999999"],
  methods: ["eth_accounts", "eth_requestAccounts"],
  expiresAt: 1_800_000_000,
};

test("presents session permissions without exposing its opaque session id", () => {
  assert.deepEqual(
    presentWalletConnectSessionPermissions(session, DEFAULT_EVM_CHAINS),
    {
      account: "0x0000000000000000000000000000000000000001",
      expires: formatWalletConnectSessionExpiry(session.expiresAt),
      methods: "eth_accounts, eth_requestAccounts",
      networks: "Ethereum, eip155:999999",
    },
  );
});

test("withdraws incomplete permission projection without implying empty grants", () => {
  assert.deepEqual(
    presentWalletConnectSessionPermissions(
      { ...session, permissionsAvailable: false },
      DEFAULT_EVM_CHAINS,
    ),
    {
      account: "Not reported",
      expires: formatWalletConnectSessionExpiry(session.expiresAt),
      methods: "Not reported",
      networks: "Not reported",
    },
  );
});

test("uses explicit unavailable values for missing session evidence", () => {
  assert.equal(formatWalletConnectSessionExpiry(null), "Not reported");
  assert.equal(formatWalletConnectSessionExpiry(0), "Not reported");
  assert.deepEqual(
    presentWalletConnectSessionPermissions(
      {
        ...session,
        accountAddress: null,
        accountAvailability: "not-reported",
        chains: [],
        methods: [],
        expiresAt: null,
      },
      [],
    ),
    {
      account: "Not reported",
      expires: "Not reported",
      methods: "None",
      networks: "None",
    },
  );
});

test("distinguishes multiple granted accounts from missing account evidence", () => {
  assert.equal(
    presentWalletConnectSessionPermissions(
      {
        ...session,
        accountAddress: null,
        accountAvailability: "multiple",
      },
      [],
    ).account,
    "Multiple accounts",
  );
});
