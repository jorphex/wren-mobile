import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  defaultSeedAccountNumber,
  deriveSeedAccount,
  seedAccountDerivationFromIndex,
  seedAccountDerivationFromPath,
} from "./seedAccountDerivation";

describe("seed account derivation", () => {
  test("maps account numbers 1 through 100 exactly to indexes 0 through 99", () => {
    assert.deepEqual(deriveSeedAccount(1), {
      accountNumber: 1,
      index: 0,
      derivationPath: "m/44'/60'/0'/0/0",
    });
    assert.deepEqual(deriveSeedAccount(100), {
      accountNumber: 100,
      index: 99,
      derivationPath: "m/44'/60'/0'/0/99",
    });
    assert.deepEqual(seedAccountDerivationFromIndex(0), deriveSeedAccount(1));
    assert.deepEqual(
      seedAccountDerivationFromIndex(99),
      deriveSeedAccount(100),
    );
    assert.throws(() => deriveSeedAccount(0));
    assert.throws(() => deriveSeedAccount(101));
    assert.throws(() => seedAccountDerivationFromIndex(100));
  });

  test("accepts only the exact supported EVM BIP-44 path", () => {
    assert.deepEqual(
      seedAccountDerivationFromPath("m/44'/60'/0'/0/9"),
      deriveSeedAccount(10),
    );
    assert.throws(() => seedAccountDerivationFromPath("m/44'/60'/0'/0/00"));
    assert.throws(() => seedAccountDerivationFromPath("m/44'/60'/0'/1/0"));
    assert.throws(() => seedAccountDerivationFromPath("m/44'/60'/0'/0/100"));
  });

  test("chooses the lowest unused number with numeric ordering and gaps", () => {
    assert.equal(defaultSeedAccountNumber([]), 1);
    assert.equal(defaultSeedAccountNumber([1, 2, 10]), 3);
    assert.equal(defaultSeedAccountNumber([2, 3, 10]), 1);
    assert.throws(() => defaultSeedAccountNumber([1, 1]));
  });
});
