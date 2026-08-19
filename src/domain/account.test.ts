import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  canAccountSign,
  createSecretAccount,
  createWatchOnlyAccount,
} from "./account";

describe("accounts", () => {
  test("normalizes a valid EVM address and derives a stable public identifier", () => {
    const account = createWatchOnlyAccount(
      " 0x000000000000000000000000000000000000dEaD ",
    );

    assert.deepEqual(account, {
      id: "watch:0x000000000000000000000000000000000000dead",
      type: "watch",
      address: "0x000000000000000000000000000000000000dEaD",
    });
    assert.equal(canAccountSign(account), false);
    assert.equal(Object.isFrozen(account), true);
  });

  test("rejects malformed addresses", () => {
    assert.throws(() => createWatchOnlyAccount("0x1234"));
    assert.throws(() => createWatchOnlyAccount("not an address"));
  });

  test("creates revalidated seed and private-key account metadata", () => {
    const seed = createSecretAccount({
      type: "seed",
      address: "0x000000000000000000000000000000000000dEaD",
      vaultId: "0123456789abcdef0123456789abcdef",
      derivationPath: "m/44'/60'/0'/0/0",
    });
    assert.equal(
      seed.id,
      "local:0123456789abcdef0123456789abcdef:0x000000000000000000000000000000000000dead",
    );
    assert.equal(canAccountSign(seed), true);
    assert.equal(Object.isFrozen(seed), true);

    const privateKey = createSecretAccount({
      type: "private-key",
      address: "0x000000000000000000000000000000000000dEaD",
      vaultId: "fedcba9876543210fedcba9876543210",
      derivationPath: null,
    });
    assert.equal(canAccountSign(privateKey), true);
  });

  test("rejects inconsistent or noncanonical secret-account metadata", () => {
    assert.throws(() =>
      createSecretAccount({
        type: "seed",
        address: "0x000000000000000000000000000000000000dEaD",
        vaultId: "not-a-vault",
        derivationPath: "m/44'/60'/0'/0/0",
      }),
    );
    assert.throws(() =>
      createSecretAccount({
        type: "seed",
        address: "0x000000000000000000000000000000000000dEaD",
        vaultId: "0123456789abcdef0123456789abcdef",
        derivationPath: "44'/60'/0'/0/0",
      }),
    );
    assert.throws(() =>
      createSecretAccount({
        type: "private-key",
        address: "0x000000000000000000000000000000000000dEaD",
        vaultId: "0123456789abcdef0123456789abcdef",
        derivationPath: "m/0",
      }),
    );
    assert.throws(() =>
      createSecretAccount({
        type: "unknown",
        address: "0x000000000000000000000000000000000000dEaD",
        vaultId: "0123456789abcdef0123456789abcdef",
        derivationPath: null,
      } as unknown as Parameters<typeof createSecretAccount>[0]),
    );
  });

  test("rejects a mixed-case address with an invalid checksum", () => {
    assert.throws(() =>
      createWatchOnlyAccount("0x000000000000000000000000000000000000DeaD"),
    );
  });
});
