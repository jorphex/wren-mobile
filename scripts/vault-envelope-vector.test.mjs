import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { createCipheriv, createDecipheriv } from "node:crypto";
import { describe, it } from "node:test";

const EXPECTED_ENVELOPE_HEX =
  "5752454e564c5400000101003333333333333333333333333333333344444444444444444444444400000040c55ce020e322f382b5a55a2022ddd7c11189f317caa6bd703b5e220a32c27b77f641b29bec2ada24c387aa94ee1234837cf9d1cb8deb9be856fa2e195d74432ddb04b2ba5cdd233700aec34628dd97c9";

const key = Buffer.alloc(32, 0x22);
const nonce = Buffer.alloc(12, 0x44);
const header = Buffer.concat([
  Buffer.from("WRENVLT\0", "binary"),
  Buffer.from([0, 1, 1, 0]),
  Buffer.alloc(16, 0x33),
  nonce,
  Buffer.from([0, 0, 0, 64]),
]);
const plaintext = Buffer.alloc(64);
Buffer.from("WSEC").copy(plaintext);
plaintext.set([1, 1, 16, 0], 4);

function decrypt(envelope) {
  const decipher = createDecipheriv(
    "aes-256-gcm",
    key,
    envelope.subarray(28, 40),
  );
  decipher.setAAD(envelope.subarray(0, 44), { plaintextLength: 64 });
  decipher.setAuthTag(envelope.subarray(108, 124));
  return Buffer.concat([
    decipher.update(envelope.subarray(44, 108)),
    decipher.final(),
  ]);
}

describe("vault envelope cross-implementation vector", () => {
  it("matches the Rust AES-256-GCM known answer", () => {
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(header, { plaintextLength: plaintext.length });
    const ciphertext = Buffer.concat([
      cipher.update(plaintext),
      cipher.final(),
    ]);
    const envelope = Buffer.concat([header, ciphertext, cipher.getAuthTag()]);

    assert.equal(envelope.toString("hex"), EXPECTED_ENVELOPE_HEX);
    assert.deepEqual(decrypt(envelope), plaintext);
  });

  it("rejects authenticated header, ciphertext, and tag modification", () => {
    const expected = Buffer.from(EXPECTED_ENVELOPE_HEX, "hex");
    for (const index of [12, 28, 44, 123]) {
      const tampered = Buffer.from(expected);
      tampered[index] ^= 1;
      assert.throws(() => decrypt(tampered));
    }
  });
});
