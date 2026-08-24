import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

import { createSecretAccount } from "../domain/account";
import type { WalletConnectAuthorityWithdrawal } from "../adapters/walletConnect/client";
import {
  createAccountRemovalAuthority,
  type AccountRemovalAuthorityRuntime,
} from "./accountRemovalAuthority";

const productionRuntime = readFileSync(
  "src/application/accountRemovalRuntime.native.ts",
  "utf8",
);
const nativeBoundary = readFileSync(
  "src/application/accountRemovalNativeBoundary.native.ts",
  "utf8",
);

const account = createSecretAccount({
  type: "seed",
  address: "0x0000000000000000000000000000000000000001",
  vaultId: "0123456789abcdef0123456789abcdef",
  derivationPath: "m/44'/60'/0'/0/0",
});

function fixture(options: { readonly selected?: typeof account | null } = {}) {
  const calls: string[] = [];
  const selected = options.selected === undefined ? account : options.selected;
  const withdrawal: WalletConnectAuthorityWithdrawal = Object.freeze({
    accountId: account.id,
    localAuthorityDenied: true,
    topics: Object.freeze(["a".repeat(64)]),
    remoteDisconnect: "scheduled",
  });
  const runtime: AccountRemovalAuthorityRuntime = {
    projectId: "1".repeat(32),
    async readRegistry() {
      calls.push("registry");
      return Object.freeze({
        accounts: selected ? Object.freeze([selected]) : Object.freeze([]),
        selected,
      });
    },
    async readEnabledChainIds() {
      calls.push("chains");
      return Object.freeze(["eip155:1", "eip155:11155111"]);
    },
    async getTransport(projectId) {
      calls.push(`transport:${projectId}`);
      return {
        async withdrawAllSessionsForCurrentAccount(expectedAccountId) {
          calls.push(`withdraw:${expectedAccountId}`);
          return withdrawal;
        },
        setAccount(selectedAccount, handler, chains) {
          calls.push(
            `restore:${selectedAccount?.id ?? "none"}:${handler === undefined}:${chains.join(",")}`,
          );
        },
      };
    },
  };
  return { authority: createAccountRemovalAuthority(runtime), calls };
}

describe("production account-removal WalletConnect authority", () => {
  test("uses the native build identity for the cached transport", () => {
    assert.match(
      productionRuntime,
      /const qualificationBuild = WrenVaultModule\.qualificationBuild === true;/u,
    );
    assert.match(
      productionRuntime,
      /getWalletConnectTransport\(\s*candidateProjectId,\s*qualificationBuild,?\s*\)/u,
    );
    assert.doesNotMatch(
      productionRuntime,
      /getWalletConnectTransport\(\s*candidateProjectId\s*\)/u,
    );
    assert.match(
      productionRuntime,
      /options\.deferNativeStatusPublication === true/u,
    );
    assert.match(
      nativeBoundary,
      /beginLockedTransition\(\s*\{\s*publishStatus: !deferStatusPublication,?\s*\},?\s*\)/u,
    );
  });

  test("withdraws the exact selected account and returns coordinator proof", async () => {
    const { authority, calls } = fixture();
    assert.equal(await authority.readSelectedAccountId(), account.id);
    assert.deepEqual(await authority.withdrawAccount(account), {
      scope: "account",
      accountId: account.id,
      withdrawn: true,
    });
    assert.deepEqual(calls, [
      "registry",
      `transport:${"1".repeat(32)}`,
      `withdraw:${account.id}`,
    ]);
  });

  test("restores only the unchanged selected account as read-only", async () => {
    const { authority, calls } = fixture();
    await authority.restoreAccount(account);
    assert.deepEqual(calls, [
      "registry",
      "chains",
      `transport:${"1".repeat(32)}`,
      `restore:${account.id}:true:eip155:1,eip155:11155111`,
    ]);
  });

  test("rejects restoration after selected authority changes", async () => {
    const { authority, calls } = fixture({ selected: null });
    await assert.rejects(
      () => authority.restoreAccount(account),
      /Selected account authority changed/u,
    );
    assert.deepEqual(calls, ["registry"]);
  });

  test("needs no transport when WalletConnect is not configured", async () => {
    const calls: string[] = [];
    const authority = createAccountRemovalAuthority({
      projectId: undefined,
      async readRegistry() {
        return Object.freeze({
          accounts: Object.freeze([account]),
          selected: account,
        });
      },
      async readEnabledChainIds() {
        calls.push("chains");
        return Object.freeze(["eip155:1"]);
      },
      async getTransport() {
        calls.push("transport");
        throw new Error("must not run");
      },
    });

    await authority.withdrawAccount(account);
    await authority.restoreAccount(account);
    assert.deepEqual(calls, []);
  });
});
