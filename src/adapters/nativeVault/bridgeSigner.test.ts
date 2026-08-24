import assert from "node:assert/strict";
import test from "node:test";

import { encodeNativeBridgeSigner } from "./bridgeSigner";

test("private-key bridge signers omit derivationPath", () => {
  const encoded = encodeNativeBridgeSigner({
    id: "local:vault:0x0000000000000000000000000000000000000001",
    type: "private-key",
    address: "0x0000000000000000000000000000000000000001",
    vaultId: "vault",
    derivationPath: null,
  });

  assert.deepEqual(Object.keys(encoded).sort(), [
    "address",
    "id",
    "type",
    "vaultId",
  ]);
  assert.equal("derivationPath" in encoded, false);
});

test("seed bridge signers retain their exact derivationPath", () => {
  const encoded = encodeNativeBridgeSigner({
    id: "local:vault:0x0000000000000000000000000000000000000001",
    type: "seed",
    address: "0x0000000000000000000000000000000000000001",
    vaultId: "vault",
    derivationPath: "m/44'/60'/0'/0/0",
  });

  assert.equal(encoded.type, "seed");
  if (encoded.type !== "seed") assert.fail("Expected a seed signer");
  assert.equal(encoded.derivationPath, "m/44'/60'/0'/0/0");
});

test("bridge signer encoding rejects contradictory signer records", () => {
  assert.throws(() =>
    encodeNativeBridgeSigner({
      id: "local:vault:0x0000000000000000000000000000000000000001",
      type: "private-key",
      address: "0x0000000000000000000000000000000000000001",
      vaultId: "vault",
      derivationPath: "m/44'/60'/0'/0/0",
    }),
  );
});
