import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { createSecretAccount, createWatchOnlyAccount } from "../domain/account";
import { DEFAULT_EVM_CHAINS } from "../domain/chain";
import {
  revalidatePublicReadAccount,
  revalidatePublicReadChain,
} from "./publicReadAuthority";

const account = createWatchOnlyAccount(
  "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045",
);
const chain = DEFAULT_EVM_CHAINS[0]!;

describe("public read authority", () => {
  test("rebuilds exact watch, secret, and full-chain public authority", () => {
    const watch = revalidatePublicReadAccount(account);
    const secretInput = createSecretAccount({
      type: "private-key",
      address: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
      vaultId: "ab".repeat(16),
      derivationPath: null,
    });
    const secret = revalidatePublicReadAccount(secretInput);
    const rebuiltChain = revalidatePublicReadChain(chain);

    assert.deepEqual(watch, account);
    assert.notEqual(watch, account);
    assert.deepEqual(secret, secretInput);
    assert.notEqual(secret, secretInput);
    assert.deepEqual(rebuiltChain, chain);
    assert.notEqual(rebuiltChain, chain);
    assert.notEqual(rebuiltChain.rpcEndpoints, chain.rpcEndpoints);
    assert.equal(Object.isFrozen(watch), true);
    assert.equal(Object.isFrozen(rebuiltChain), true);
  });

  test("captures nested proxies without ordinary value reads", () => {
    let reads = 0;
    const forbidRead = () => {
      reads += 1;
      throw new Error("ordinary reads are forbidden");
    };
    const endpoint = new Proxy(chain.rpcEndpoints[0]!, { get: forbidRead });
    const endpoints = new Proxy([endpoint], { get: forbidRead });
    const currency = new Proxy(chain.nativeCurrency, { get: forbidRead });
    const chainProxy = new Proxy(
      { ...chain, nativeCurrency: currency, rpcEndpoints: endpoints },
      { get: forbidRead },
    );
    const accountProxy = new Proxy(account, { get: forbidRead });

    assert.equal(revalidatePublicReadAccount(accountProxy).id, account.id);
    assert.equal(revalidatePublicReadChain(chainProxy).id, chain.id);
    assert.equal(reads, 0);
  });

  test("rejects forged accounts and nonordinary endpoint arrays", () => {
    assert.throws(() =>
      revalidatePublicReadAccount({ ...account, extra: true }),
    );
    assert.throws(() =>
      revalidatePublicReadAccount({
        ...account,
        address: "0x0000000000000000000000000000000000000000",
        id: "watch:0x0000000000000000000000000000000000000000",
      }),
    );

    class EndpointArray extends Array<(typeof chain.rpcEndpoints)[number]> {}
    const subclass = new EndpointArray(...chain.rpcEndpoints);
    assert.throws(() =>
      revalidatePublicReadChain({ ...chain, rpcEndpoints: subclass }),
    );
    const nullPrototype = [...chain.rpcEndpoints];
    Object.setPrototypeOf(nullPrototype, null);
    assert.throws(() =>
      revalidatePublicReadChain({ ...chain, rpcEndpoints: nullPrototype }),
    );
    assert.throws(() =>
      revalidatePublicReadChain({ ...chain, enabled: false }),
    );
  });

  test("rejects accessors without invoking them", () => {
    let invoked = false;
    const accessor = { ...account };
    Object.defineProperty(accessor, "address", {
      enumerable: true,
      get() {
        invoked = true;
        return account.address;
      },
    });
    assert.throws(() => revalidatePublicReadAccount(accessor));
    assert.equal(invoked, false);
  });
});
