import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { toUtf8Bytes } from "ethers";

import {
  createEip712V3CompatibilityReview,
  Eip712V3CompatibilityError,
} from "./eip712V3Compatibility";

const now = 1_800_000_000;
const address = "0xCD2a3d9F938E13CD947Ec05AbC7FE734Df8DD826";
const contract = "0xCcCCccccCCCCcCCCCCCcCcCccCcCCCcCcccccccC";

function typedData(message: Record<string, unknown> = { contents: "hello" }) {
  return {
    types: {
      EIP712Domain: [
        { name: "name", type: "string" },
        { name: "version", type: "string" },
        { name: "chainId", type: "uint256" },
        { name: "verifyingContract", type: "address" },
      ],
      Mail: [{ name: "contents", type: "string" }],
    },
    primaryType: "Mail",
    domain: {
      name: "Example",
      version: "1",
      chainId: 1,
      verifyingContract: contract,
    },
    message,
  };
}

function input(payload = JSON.stringify(typedData())) {
  return {
    identity: `${"a".repeat(64)}:1`,
    chainId: "eip155:1",
    selectedAddress: address,
    params: [address, payload],
    requester: { label: "Example", url: "https://example.test" },
    expiresAt: now + 60,
  } as const;
}

function expectFailure(
  code: Eip712V3CompatibilityError["code"],
  callback: () => unknown,
) {
  assert.throws(
    callback,
    (error) =>
      error instanceof Eip712V3CompatibilityError && error.code === code,
  );
}

describe("EIP-712 V3 compatibility presentation", () => {
  test("preserves exact source bytes while making a strict, non-signable V3 review", () => {
    const payload = JSON.stringify(typedData());
    const result = createEip712V3CompatibilityReview(input(payload), now);
    const expectedHex = `0x${[...toUtf8Bytes(payload)]
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("")}`;
    assert.equal(result.version, "V3");
    assert.equal(result.signable, false);
    assert.equal(result.typedDataHex, expectedHex);
    assert.equal(result.byteLength, toUtf8Bytes(payload).length);
    assert.equal("digest" in result, false);
    assert.equal("domainSeparator" in result, false);
    assert.deepEqual(result.risks, ["unverified-requester"]);
    assert.equal(Object.isFrozen(result.signedData), true);
  });

  test("allows only the no-array, nonrecursive strict V3 subset", () => {
    const array = typedData({ contents: ["hello"] });
    array.types.Mail[0] = { name: "contents", type: "string[]" };
    expectFailure("invalid-types", () =>
      createEip712V3CompatibilityReview(input(JSON.stringify(array)), now),
    );
    const recursive = typedData({ child: { value: "hello" } });
    recursive.types.Mail = [{ name: "child", type: "Child" }];
    (
      recursive.types as Record<string, { name: string; type: string }[]>
    ).Child = [
      { name: "value", type: "string" },
      { name: "parent", type: "Mail" },
    ];
    expectFailure("invalid-types", () =>
      createEip712V3CompatibilityReview(input(JSON.stringify(recursive)), now),
    );
    const missing = typedData({});
    expectFailure("invalid-message", () =>
      createEip712V3CompatibilityReview(input(JSON.stringify(missing)), now),
    );
  });

  test("rejects duplicate JSON keys and loose legacy shapes before display", () => {
    const duplicate = `{"types":{},"types":{},"primaryType":"Mail","domain":{},"message":{}}`;
    expectFailure("duplicate-json-key", () =>
      createEip712V3CompatibilityReview(input(duplicate), now),
    );
    expectFailure("invalid-params", () =>
      createEip712V3CompatibilityReview(
        {
          ...input(),
          params: ["0x0000000000000000000000000000000000000001", "{}"],
        },
        now,
      ),
    );
    expectFailure("invalid-typed-data", () =>
      createEip712V3CompatibilityReview(
        input(JSON.stringify({ ...typedData(), extra: true })),
        now,
      ),
    );
    expectFailure("payload-too-large", () =>
      createEip712V3CompatibilityReview(input(" ".repeat(32 * 1024 + 1)), now),
    );
  });

  test("escapes control characters for presentation without changing signed source bytes", () => {
    const payload = JSON.stringify(typedData({ contents: "pay\u202Eevil" }));
    const result = createEip712V3CompatibilityReview(input(payload), now);
    assert.equal(result.signedData.message.contents, "pay\u202Eevil");
    assert.equal(result.displayData.message.contents, "pay\\u{202E}evil");
    assert.ok(result.risks.includes("non-printing-characters"));
  });
});
