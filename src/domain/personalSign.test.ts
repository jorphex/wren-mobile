import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { toUtf8String } from "ethers";

import {
  createPersonalSignReview,
  MAX_PERSONAL_SIGN_MESSAGE_BYTES,
  PersonalSignReviewError,
  type PersonalSignReviewInput,
} from "./personalSign";

const now = 1_800_000_000;
const account = "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2";
const otherAccount = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
const input: PersonalSignReviewInput = Object.freeze({
  identity: "a".repeat(64) + ":7",
  chainId: "eip155:1",
  selectedAddress: account,
  params: Object.freeze(["hello", account]),
  requester: Object.freeze({
    label: " Example dapp ",
    url: "HTTPS://Example.COM",
  }),
  expiresAt: now + 60,
});

function siweMessage({
  domain = "example.com",
  messageAddress = account,
  chainId = "1",
  issuedAt = "2025-01-01T00:00:00Z",
  optionalFields = "",
} = {}) {
  return `${domain} wants you to sign in with your Ethereum account:
${messageAddress}

I accept the Example Terms.

URI: https://${domain}/login
Version: 1
Chain ID: ${chainId}
Nonce: 32891756
Issued At: ${issuedAt}${optionalFields}`;
}

function review(update: Partial<PersonalSignReviewInput> = {}) {
  return createPersonalSignReview({ ...input, ...update }, now);
}

function expectFailure(
  code: PersonalSignReviewError["code"],
  update: Partial<PersonalSignReviewInput>,
  nowSeconds = now,
) {
  assert.throws(
    () => createPersonalSignReview({ ...input, ...update }, nowSeconds),
    (error) => error instanceof PersonalSignReviewError && error.code === code,
  );
}

describe("personal_sign review", () => {
  test("normalizes standard and legacy parameter order exactly", () => {
    const standard = review({ params: ["hello", account, "ignored-password"] });
    const legacy = review({ params: [account, "hello"] });

    assert.equal(standard.messageHex, "0x68656c6c6f");
    assert.equal(standard.display.value, "hello");
    assert.equal(legacy.messageHex, standard.messageHex);
    assert.equal(standard.address, account.toLowerCase());
  });

  test("accepts an exact-shape address parameter despite its invalid mixed-case checksum", () => {
    const invalidChecksum = `0x${account.slice(2).replace("C", "c")}`;
    const result = review({ params: ["hello", invalidChecksum] });

    assert.equal(invalidChecksum.toLowerCase(), account.toLowerCase());
    assert.equal(result.messageHex, "0x68656c6c6f");
  });

  test("treats an address-like message as the message and prefers standard order", () => {
    const addressMessage = review({ params: [otherAccount, account] });
    const sameValue = review({ params: [account, account] });

    assert.equal(addressMessage.messageHex, otherAccount.toLowerCase());
    assert.equal(addressMessage.encoding, "hex");
    assert.equal(sameValue.messageHex, account.toLowerCase());
  });

  test("preserves line breaks and distinguishes empty, 32-byte, and invalid UTF-8 messages", () => {
    const lineBreaks = "first line\n\nthird line\r\n";
    const text = review({ params: [lineBreaks, account] });
    const empty = review({ params: ["", account] });
    const exactly32 = review({ params: [`0x${"ab".repeat(32)}`, account] });
    const invalidUtf8 = review({ params: ["0xff", account] });

    assert.equal(text.display.value, lineBreaks);
    assert.equal(toUtf8String(hexBytes(text.messageHex)), lineBreaks);
    assert.deepEqual(empty.display, { format: "utf8", value: "" });
    assert.equal(exactly32.encoding, "hex");
    assert.equal(invalidUtf8.encoding, "hex");
    assert.deepEqual(exactly32.risks, [
      "unverified-requester",
      "opaque-message",
    ]);
  });

  test("escapes non-printing display controls without changing signed bytes", () => {
    const result = review({ params: ["approve\u0000this", account] });

    assert.equal(result.display.value, "approve\\u{0}this");
    assert.equal(result.messageHex, "0x617070726f76650074686973");
    assert.deepEqual(result.risks, [
      "unverified-requester",
      "non-printing-characters",
    ]);

    const formatControl = review({ params: ["approve\u200Ethis", account] });
    assert.equal(formatControl.display.value, "approve\\u{200E}this");
    assert.equal(formatControl.messageHex, "0x617070726f7665e2808e74686973");
  });

  test("uses ethers strict UTF-8 handling rather than platform TextDecoder options", () => {
    const descriptor = Object.getOwnPropertyDescriptor(
      globalThis,
      "TextDecoder",
    );
    Object.defineProperty(globalThis, "TextDecoder", {
      configurable: true,
      value: class TextDecoderUnavailable {
        constructor() {
          throw new Error("fatal mode unavailable");
        }
      },
    });

    try {
      const text = review({ params: ["still UTF-8", account] });
      const invalidUtf8 = review({ params: ["0xff", account] });
      assert.equal(text.encoding, "utf8");
      assert.equal(invalidUtf8.encoding, "hex");
    } finally {
      if (descriptor)
        Object.defineProperty(globalThis, "TextDecoder", descriptor);
      else Reflect.deleteProperty(globalThis, "TextDecoder");
    }
  });

  test("normalizes explicitly unverified requester metadata", () => {
    const result = review();
    const unnamed = review({ requester: { label: "", url: "" } });

    assert.deepEqual(result.requester, {
      label: "Example dapp",
      url: "https://example.com/",
      verified: false,
    });
    assert.deepEqual(unnamed.requester, {
      label: "Unknown requester",
      verified: false,
    });
  });

  test("ports SIWE review fields while keeping requester origin unverified", () => {
    const result = review({ params: [siweMessage(), account] });

    assert.deepEqual(result.risks, [
      "unverified-requester",
      "siwe-origin-unverified",
    ]);
    assert.deepEqual(result.siwe, {
      domain: "example.com",
      address: account,
      statement: "I accept the Example Terms.",
      uri: "https://example.com/login",
      version: "1",
      chainId: "1",
      nonce: "32891756",
      issuedAt: "2025-01-01T00:00:00Z",
    });
    assert.equal(Object.isFrozen(result.siwe), true);
  });

  test("reports SIWE origin, account, chain, and time mismatches", () => {
    const result = review({
      params: [
        siweMessage({
          domain: "evil.example",
          messageAddress: otherAccount,
          chainId: "5",
          issuedAt: "2030-01-01T00:00:00Z",
          optionalFields:
            "\nExpiration Time: 2020-01-01T00:00:00Z\nNot Before: 2030-01-01T00:00:00Z",
        }),
        account,
      ],
    });

    assert.deepEqual(result.risks, [
      "unverified-requester",
      "siwe-origin-unverified",
      "siwe-origin-mismatch",
      "siwe-address-mismatch",
      "siwe-chain-mismatch",
      "siwe-expired",
      "siwe-not-yet-valid",
      "siwe-issued-in-future",
    ]);
  });

  test("marks SIWE-looking malformed text", () => {
    const result = review({
      params: [
        "example.com wants you to sign in with your Ethereum account: malformed",
        account,
      ],
    });
    assert.equal(result.siwe, undefined);
    assert.deepEqual(result.risks, ["unverified-requester", "siwe-malformed"]);
  });

  test("returns a deeply immutable bounded snapshot", () => {
    const result = review();

    assert.equal(Object.isFrozen(result), true);
    assert.equal(Object.isFrozen(result.requester), true);
    assert.equal(Object.isFrozen(result.display), true);
    assert.equal(Object.isFrozen(result.risks), true);
    assert.throws(() =>
      (result.risks as unknown as PersonalSignReviewError["code"][]).push(
        "invalid-chain",
      ),
    );
  });

  test("rejects malformed identities, chain, addresses, expiry, params, and Unicode", () => {
    expectFailure("invalid-identity", { identity: "bad identity" });
    expectFailure("invalid-chain", { chainId: "eip155:01" });
    expectFailure("invalid-chain", { chainId: "eip155:1" + "0".repeat(78) });
    expectFailure("invalid-address", { selectedAddress: "0xnot-an-address" });
    expectFailure("invalid-address", {
      selectedAddress: "XE50HB6HD2R8OTCAYYJ25LH3EUQ6LDNQG6D0LLV",
    });
    expectFailure("invalid-expiry", { expiresAt: now });
    expectFailure("invalid-expiry", { expiresAt: now + 901 });
    expectFailure("invalid-params", { params: ["hello"] });
    expectFailure("invalid-params", { params: ["hello", otherAccount] });
    expectFailure("invalid-params", {
      params: ["hello", account, "", "extra"],
    });
    expectFailure("invalid-message", { params: ["0x0", account] });
    expectFailure("invalid-message", { params: ["0xzz", account] });
    expectFailure("invalid-message", { params: ["bad\ud800", account] });
  });

  test("rejects inputs exceeding review bounds or malformed requester metadata", () => {
    expectFailure("message-too-large", {
      params: ["a".repeat(MAX_PERSONAL_SIGN_MESSAGE_BYTES + 1), account],
    });
    expectFailure("message-too-large", {
      params: [
        `0x${"aa".repeat(MAX_PERSONAL_SIGN_MESSAGE_BYTES + 1)}`,
        account,
      ],
    });
    expectFailure("invalid-requester", {
      requester: { label: "x".repeat(81) },
    });
    expectFailure("invalid-requester", {
      requester: { label: "Dapp", url: "ftp://example.com" },
    });
    expectFailure("invalid-requester", { requester: null });
    expectFailure("invalid-requester", {
      requester: { label: "Dapp", extra: "not admitted" },
    });
    expectFailure("invalid-requester", {
      requester: { label: "Safe\u202Eevil", url: "https://example.com" },
    });
  });
});

function hexBytes(value: string) {
  const bytes = new Uint8Array((value.length - 2) / 2);
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Number.parseInt(
      value.slice(2 + index * 2, 4 + index * 2),
      16,
    );
  }
  return bytes;
}
