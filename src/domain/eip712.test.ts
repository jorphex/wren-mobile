import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  concat,
  hexlify,
  keccak256,
  toUtf8Bytes,
  TypedDataEncoder,
} from "ethers";

import {
  createEip712Review,
  Eip712ReviewError,
  MAX_EIP712_ARRAY_LENGTH,
  MAX_EIP712_IDENTITY_LENGTH,
  MAX_EIP712_JSON_DEPTH,
  MAX_EIP712_JSON_NODES,
  MAX_EIP712_PAYLOAD_BYTES,
  MAX_EIP712_REQUESTER_LABEL_LENGTH,
  MAX_EIP712_STRING_BYTES,
  MAX_EIP712_TTL_SECONDS,
  type Eip712ReviewInput,
} from "./eip712";

const now = 1_800_000_000;
const account = "0xCD2a3d9F938E13CD947Ec05AbC7FE734Df8DD826";
const otherAccount = "0xbBbBBBBbbBBBbbbBbbBbbbbBBbBbbbbBbBbbBBbB";
const verifyingContract = "0xCcCCccccCCCCcCCCCCCcCcCccCcCCCcCcccccccC";

function mailData() {
  return {
    types: {
      EIP712Domain: [
        { name: "name", type: "string" },
        { name: "version", type: "string" },
        { name: "chainId", type: "uint256" },
        { name: "verifyingContract", type: "address" },
      ],
      Person: [
        { name: "name", type: "string" },
        { name: "wallet", type: "address" },
      ],
      Mail: [
        { name: "from", type: "Person" },
        { name: "to", type: "Person" },
        { name: "contents", type: "string" },
      ],
    },
    primaryType: "Mail",
    domain: {
      name: "Ether Mail",
      version: "1",
      chainId: 1,
      verifyingContract,
    },
    message: {
      from: { name: "Cow", wallet: account },
      to: { name: "Bob", wallet: otherAccount },
      contents: "Hello, Bob!",
    },
  };
}

const input: Eip712ReviewInput = Object.freeze({
  identity: `${"a".repeat(64)}:7`,
  chainId: "eip155:1",
  selectedAddress: account,
  params: Object.freeze([account, JSON.stringify(mailData())]),
  requester: Object.freeze({
    label: " Example dapp ",
    url: "HTTPS://Example.COM",
  }),
  expiresAt: now + 60,
});

function review(
  data: unknown = mailData(),
  update: Partial<Eip712ReviewInput> = {},
) {
  const payload = typeof data === "string" ? data : JSON.stringify(data);
  return createEip712Review(
    { ...input, params: [account, payload], ...update },
    now,
  );
}

function expectFailure(
  code: Eip712ReviewError["code"],
  data: unknown = mailData(),
  update: Partial<Eip712ReviewInput> = {},
  nowSeconds = now,
) {
  const payload = typeof data === "string" ? data : JSON.stringify(data);
  assert.throws(
    () =>
      createEip712Review(
        { ...input, params: [account, payload], ...update },
        nowSeconds,
      ),
    (error) => error instanceof Eip712ReviewError && error.code === code,
  );
}

describe("EIP-712 V4 review", () => {
  test("matches the EIP-712 Mail vector exactly", () => {
    const result = review();

    assert.equal(result.version, "V4");
    assert.equal(
      result.domainSeparator,
      "0xf2cee375fa42b42143804025fc449deafd50cc031ca257e0b194a650a912090f",
    );
    assert.equal(
      result.messageHash,
      "0xc52c0ee5d84264471806290a3f2c4cecfc5490626bf912d01f240d7a274b371e",
    );
    assert.equal(
      result.digest,
      "0xbe609aee343fb3c4b28e1df9e632fca64fcfaede20f02e86244efddf30957bd2",
    );
    assert.equal(result.address, account.toLowerCase());
    assert.deepEqual(result.requester, {
      label: "Example dapp",
      url: "https://example.com/",
      verified: false,
    });
    assert.deepEqual(result.risks, ["unverified-requester"]);
  });

  test("binds the exact admitted JSON bytes separately from canonical semantics", () => {
    const raw = JSON.stringify(mailData(), null, 2).replace(
      "Hello, Bob!",
      "Hello, \\u0042ob!",
    );
    const result = review(raw);
    const compact = review();

    assert.equal(result.typedDataHex, hexlify(toUtf8Bytes(raw)));
    assert.equal(result.byteLength, toUtf8Bytes(raw).length);
    assert.notEqual(result.typedDataHex, compact.typedDataHex);
    assert.equal(result.canonicalPayload, compact.canonicalPayload);
    assert.equal(result.digest, compact.digest);
  });

  test("canonicalizes values and preserves the supplied domain field order", () => {
    const data = mailData();
    const result = review(data);

    assert.deepEqual(result.signedData.types.EIP712Domain, [
      { name: "name", type: "string" },
      { name: "version", type: "string" },
      { name: "chainId", type: "uint256" },
      { name: "verifyingContract", type: "address" },
    ]);
    assert.equal(result.signedData.domain.chainId, "1");
    assert.equal(
      result.signedData.domain.verifyingContract,
      verifyingContract.toLowerCase(),
    );
    assert.equal(result.digest, review().digest);

    data.types.EIP712Domain.reverse();
    const reversed = review(data);
    const expectedDomainSeparator = TypedDataEncoder.hashStruct(
      "EIP712Domain",
      { EIP712Domain: data.types.EIP712Domain },
      data.domain,
    );
    const expectedDigest = keccak256(
      concat(["0x1901", expectedDomainSeparator, reversed.messageHash]),
    );
    assert.deepEqual(
      reversed.signedData.types.EIP712Domain,
      data.types.EIP712Domain,
    );
    assert.equal(reversed.domainSeparator, expectedDomainSeparator);
    assert.equal(reversed.digest, expectedDigest);
    assert.notEqual(reversed.digest, result.digest);
  });

  test("hashes nested structs with fixed and dynamic arrays", () => {
    const data = {
      types: {
        EIP712Domain: [{ name: "chainId", type: "uint256" }],
        Line: [
          { name: "asset", type: "address" },
          { name: "amount", type: "uint128" },
        ],
        Batch: [
          { name: "lines", type: "Line[2][]" },
          { name: "labels", type: "string[]" },
          { name: "flags", type: "bool[2]" },
        ],
      },
      primaryType: "Batch",
      domain: { chainId: "1" },
      message: {
        lines: [
          [
            { asset: account, amount: 12 },
            {
              asset: otherAccount,
              amount: "340282366920938463463374607431768211455",
            },
          ],
          [
            { asset: otherAccount, amount: 0 },
            { asset: account, amount: 4 },
          ],
        ],
        labels: ["first", "second"],
        flags: [true, false],
      },
    };
    const result = review(data);
    const { EIP712Domain: _domainType, ...userTypes } = data.types;

    assert.equal(
      result.digest,
      TypedDataEncoder.hash(data.domain, userTypes, data.message),
    );
    assert.equal(
      (
        result.signedData.message.lines as readonly (readonly Readonly<
          Record<string, unknown>
        >[])[]
      )[0]?.[1]?.amount,
      "340282366920938463463374607431768211455",
    );
  });

  test("detects duplicate keys after JSON escape decoding and rejects ambiguous access keys", () => {
    expectFailure(
      "duplicate-json-key",
      '{"types":{},"types":{},"primaryType":"Mail","domain":{},"message":{}}',
    );
    expectFailure(
      "duplicate-json-key",
      '{"types":{},"t\\u0079pes":{},"primaryType":"Mail","domain":{},"message":{}}',
    );
    expectFailure(
      "invalid-json",
      '{"types":{},"primaryType":"Mail","domain":{},"message":{"__proto__":{}}}',
    );
  });

  test("decodes every JSON string escape exactly once", () => {
    const raw = JSON.stringify(mailData()).replace(
      '"Hello, Bob!"',
      '"quote\\\" slash\\\\ solidus\\/ back\\b form\\f line\\n return\\r tab\\t snow\\u2603"',
    );
    const result = review(raw);

    assert.equal(
      result.signedData.message.contents,
      'quote" slash\\ solidus/ back\b form\f line\n return\r tab\t snow☃',
    );
  });

  test("rejects unsafe, fractional, and out-of-range integer values", () => {
    const unsafe = JSON.stringify(mailData()).replace(
      '"chainId":1',
      '"chainId":9007199254740992',
    );
    expectFailure("invalid-json", unsafe);

    const fractional = JSON.stringify(mailData()).replace(
      '"chainId":1',
      '"chainId":1.5',
    );
    expectFailure("invalid-json", fractional);

    const trailingFraction = JSON.stringify(mailData()).replace(
      '"chainId":1',
      '"chainId":1.0',
    );
    expectFailure("invalid-json", trailingFraction);

    const exponent = JSON.stringify(mailData()).replace(
      '"chainId":1',
      '"chainId":1e0',
    );
    expectFailure("invalid-json", exponent);

    const negativeZero = JSON.stringify(mailData()).replace(
      '"chainId":1',
      '"chainId":-0',
    );
    expectFailure("invalid-json", negativeZero);

    const stringNegativeZero = mailData();
    (stringNegativeZero.domain as Record<string, unknown>).chainId = "-0";
    expectFailure("invalid-message", stringNegativeZero);

    const overflow = mailData();
    overflow.domain.chainId = 1;
    (overflow.domain as Record<string, unknown>).chainId = (
      1n << 256n
    ).toString();
    expectFailure("invalid-message", overflow);
  });

  test("rejects boolean coercion, integer aliases, and malformed atomic values", () => {
    const boolData = {
      types: {
        EIP712Domain: [{ name: "name", type: "string" }],
        Action: [
          { name: "ok", type: "bool" },
          { name: "count", type: "uint8" },
          { name: "tag", type: "bytes2" },
        ],
      },
      primaryType: "Action",
      domain: { name: "test" },
      message: { ok: 1, count: 1, tag: "0x0102" },
    };
    expectFailure("invalid-message", boolData);

    boolData.message.ok = true as unknown as number;
    boolData.message.tag = "0X0102";
    const uppercaseBytes = review(boolData);
    assert.equal(uppercaseBytes.signedData.message.tag, "0x0102");

    boolData.types.Action[1]!.type = "uint";
    expectFailure("invalid-types", boolData);

    boolData.types.Action[1]!.type = "uint8";
    boolData.message.count = 256;
    expectFailure("invalid-message", boolData);

    boolData.message.count = 1;
    boolData.message.tag = "0x01";
    expectFailure("invalid-message", boolData);
  });

  test("rejects extra or missing top-level, declaration, domain, and message fields", () => {
    const extraTop = { ...mailData(), extra: true };
    expectFailure("invalid-typed-data", extraTop);

    const missingTop = mailData() as Partial<ReturnType<typeof mailData>>;
    delete missingTop.message;
    expectFailure("invalid-typed-data", missingTop);

    const extraDescriptor = mailData();
    (extraDescriptor.types.Mail[0] as Record<string, unknown>).label = "hidden";
    expectFailure("invalid-types", extraDescriptor);

    const extraDomain = mailData();
    (extraDomain.domain as Record<string, unknown>).salt =
      `0x${"00".repeat(32)}`;
    expectFailure("invalid-domain", extraDomain);

    const missingMessage = mailData();
    delete (missingMessage.message as Partial<typeof missingMessage.message>)
      .contents;
    expectFailure("invalid-message", missingMessage);

    const extraMessage = mailData();
    (extraMessage.message as Record<string, unknown>).hidden = "not signed";
    expectFailure("invalid-message", extraMessage);
  });

  test("rejects undeclared, unreachable, and recursive struct graphs", () => {
    const undeclared = mailData();
    undeclared.types.Mail[0]!.type = "Unknown";
    expectFailure("invalid-types", undeclared);

    const unreachable = mailData();
    (unreachable.types as Record<string, unknown>).Unused = [
      { name: "value", type: "uint256" },
    ];
    expectFailure("invalid-types", unreachable);

    const recursive = {
      types: {
        EIP712Domain: [{ name: "name", type: "string" }],
        Node: [
          { name: "value", type: "uint256" },
          { name: "next", type: "Node" },
        ],
      },
      primaryType: "Node",
      domain: { name: "List" },
      message: { value: 1, next: { value: 2, next: null } },
    };
    expectFailure("invalid-types", recursive);
  });

  test("accepts Solidity-compatible dollar identifiers", () => {
    const data = {
      types: {
        EIP712Domain: [{ name: "name", type: "string" }],
        $Permit: [{ name: "value$", type: "uint256" }],
      },
      primaryType: "$Permit",
      domain: { name: "Dollar" },
      message: { value$: 1 },
    };

    const result = review(data);
    assert.equal(result.signedData.primaryType, "$Permit");
    assert.equal(result.signedData.message.value$, "1");
  });

  test("rejects an empty domain declaration under EIP-712's one-field minimum", () => {
    const data = mailData();
    data.types.EIP712Domain = [];
    data.domain = {} as typeof data.domain;
    expectFailure("invalid-domain", data);
  });

  test("keeps signed Unicode intact while control-escaping display data", () => {
    const data = mailData();
    data.domain.name = "Ether\u202EMail";
    data.message.contents = "approve\u0000this\nnow";
    const result = review(data);

    assert.equal(result.signedData.domain.name, "Ether\u202EMail");
    assert.equal(result.signedData.message.contents, "approve\u0000this\nnow");
    assert.equal(result.displayData.domain.name, "Ether\\u{202E}Mail");
    assert.equal(
      result.displayData.message.contents,
      "approve\\u{0}this\\u{A}now",
    );
    assert.deepEqual(result.risks, [
      "unverified-requester",
      "non-printing-characters",
    ]);

    const invalidUnicode = JSON.stringify(mailData()).replace(
      "Hello, Bob!",
      "bad\\ud800",
    );
    expectFailure("invalid-json", invalidUnicode);
  });

  test("keeps control escapes injective and flags Unicode line separators", () => {
    const first = mailData();
    first.message.contents = "\u0000\\u{1}";
    const second = mailData();
    second.message.contents = "\\u{0}\u0001";
    const lineSeparator = mailData();
    lineSeparator.message.contents = "line\u2028paragraph\u2029end";

    const firstReview = review(first);
    const secondReview = review(second);
    const separatorReview = review(lineSeparator);

    assert.notEqual(firstReview.digest, secondReview.digest);
    assert.notEqual(
      firstReview.displayData.message.contents,
      secondReview.displayData.message.contents,
    );
    assert.equal(firstReview.displayData.message.contents, "\\u{0}\\\\u{1}");
    assert.equal(secondReview.displayData.message.contents, "\\\\u{0}\\u{1}");
    assert.equal(
      separatorReview.displayData.message.contents,
      "line\\u{2028}paragraph\\u{2029}end",
    );
    assert.equal(
      separatorReview.risks.includes("non-printing-characters"),
      true,
    );
  });

  test("orders missing, mismatched, zero-contract, and display risks deterministically", () => {
    const missing = mailData();
    missing.types.EIP712Domain = [{ name: "name", type: "string" }];
    missing.domain = { name: "Ether Mail" } as typeof missing.domain;
    assert.deepEqual(review(missing).risks, [
      "unverified-requester",
      "domain-chain-missing",
      "verifying-contract-missing",
    ]);

    const mismatch = mailData();
    mismatch.domain.chainId = 5;
    mismatch.domain.verifyingContract = `0x${"0".repeat(40)}`;
    assert.deepEqual(review(mismatch).risks, [
      "unverified-requester",
      "domain-chain-mismatch",
      "verifying-contract-zero",
    ]);
  });

  test("requires exact V4 parameter order and selected account binding", () => {
    expectFailure("invalid-params", mailData(), {
      params: [JSON.stringify(mailData()), account],
    });
    expectFailure("invalid-params", mailData(), {
      params: [otherAccount, JSON.stringify(mailData())],
    });
    expectFailure("invalid-params", mailData(), {
      params: [account, JSON.stringify(mailData()), "extra"],
    });
    expectFailure("invalid-params", mailData(), { params: mailData() });
    expectFailure("invalid-params", mailData(), {
      params: [
        "0xCd2a3d9F938E13CD947Ec05AbC7FE734Df8DD826",
        JSON.stringify(mailData()),
      ],
    });
  });

  test("bounds account, chain, identity, requester, and expiry admission", () => {
    expectFailure("invalid-address", mailData(), {
      selectedAddress: "0xnot-an-address",
    });
    expectFailure("invalid-chain", mailData(), { chainId: "eip155:01" });
    expectFailure("invalid-chain", mailData(), {
      chainId: `eip155:${"9".repeat(79)}`,
    });
    expectFailure("invalid-identity", mailData(), {
      identity: "x".repeat(MAX_EIP712_IDENTITY_LENGTH + 1),
    });
    expectFailure("invalid-identity", mailData(), { identity: "bad identity" });
    expectFailure("invalid-requester", mailData(), {
      requester: { label: "x".repeat(MAX_EIP712_REQUESTER_LABEL_LENGTH + 1) },
    });
    expectFailure("invalid-requester", mailData(), {
      requester: { label: "Dapp", url: "ftp://example.com" },
    });
    let getterRead = false;
    const getterRequester = Object.create(Object.prototype, {
      label: {
        enumerable: true,
        get() {
          getterRead = true;
          return "Dapp";
        },
      },
    });
    expectFailure("invalid-requester", mailData(), {
      requester: getterRequester,
    });
    assert.equal(getterRead, false);

    const symbolRequester = { label: "Dapp" } as Record<
      string | symbol,
      unknown
    >;
    symbolRequester[Symbol("hidden")] = true;
    expectFailure("invalid-requester", mailData(), {
      requester: symbolRequester,
    });
    expectFailure("invalid-expiry", mailData(), { expiresAt: now });
    expectFailure("invalid-expiry", mailData(), {
      expiresAt: now + MAX_EIP712_TTL_SECONDS + 1,
    });
    expectFailure("invalid-expiry", mailData(), {}, Number.NaN);
  });

  test("snapshots requester descriptors once without ordinary reads", () => {
    const target = { label: " Dapp ", url: "HTTPS://Example.COM" };
    let ownKeysCalls = 0;
    let ordinaryReads = 0;
    const descriptorCalls = new Map<PropertyKey, number>();
    const requester = new Proxy(target, {
      get() {
        ordinaryReads += 1;
        throw new Error("ordinary reads are forbidden");
      },
      ownKeys(subject) {
        ownKeysCalls += 1;
        return Reflect.ownKeys(subject);
      },
      getOwnPropertyDescriptor(subject, key) {
        descriptorCalls.set(key, (descriptorCalls.get(key) ?? 0) + 1);
        return Reflect.getOwnPropertyDescriptor(subject, key);
      },
    });

    const result = review(mailData(), { requester });
    assert.deepEqual(result.requester, {
      label: "Dapp",
      url: "https://example.com/",
      verified: false,
    });
    assert.equal(ordinaryReads, 0);
    assert.equal(ownKeysCalls, 1);
    assert.equal(descriptorCalls.get("label"), 1);
    assert.equal(descriptorCalls.get("url"), 1);
  });

  test("rejects changing, revoked, and hidden requester shapes", () => {
    const changingTarget = { label: "Dapp", hidden: true };
    let ownKeysCalls = 0;
    const changing = new Proxy(changingTarget, {
      get() {
        throw new Error("ordinary reads are forbidden");
      },
      ownKeys() {
        ownKeysCalls += 1;
        return ownKeysCalls === 1 ? ["label", "hidden"] : ["label"];
      },
    });
    expectFailure("invalid-requester", mailData(), { requester: changing });
    assert.equal(ownKeysCalls, 1);

    const hidden = { label: "Dapp" };
    Object.defineProperty(hidden, "hidden", {
      configurable: true,
      value: true,
    });
    expectFailure("invalid-requester", mailData(), { requester: hidden });

    const revocable = Proxy.revocable({ label: "Dapp" }, {});
    revocable.revoke();
    expectFailure("invalid-requester", mailData(), {
      requester: revocable.proxy,
    });

    const spoofed = new Proxy(
      { label: "Dapp" },
      {
        ownKeys() {
          throw new Eip712ReviewError("invalid-json");
        },
      },
    );
    expectFailure("invalid-requester", mailData(), { requester: spoofed });
  });

  test("bounds payload bytes, JSON depth and node count", () => {
    expectFailure(
      "payload-too-large",
      " ".repeat(MAX_EIP712_PAYLOAD_BYTES + 1),
    );
    expectFailure(
      "payload-too-large",
      "é".repeat(Math.floor(MAX_EIP712_PAYLOAD_BYTES / 2) + 1),
    );
    expectFailure("payload-too-large", `\ud800${"x".repeat(1_000_000)}`);

    const tooDeep = `${"[".repeat(MAX_EIP712_JSON_DEPTH + 2)}null${"]".repeat(
      MAX_EIP712_JSON_DEPTH + 2,
    )}`;
    expectFailure("json-too-deep", tooDeep);

    const tooComplex = `[${Array.from(
      { length: MAX_EIP712_JSON_NODES + 1 },
      () => "null",
    ).join(",")}]`;
    expectFailure("json-too-complex", tooComplex);
  });

  test("bounds strings, arrays, and array dimensions", () => {
    const longString = mailData();
    longString.message.contents = "x".repeat(MAX_EIP712_STRING_BYTES + 1);
    expectFailure("invalid-message", longString);

    const arrayData = {
      types: {
        EIP712Domain: [{ name: "name", type: "string" }],
        Items: [{ name: "values", type: "uint8[]" }],
      },
      primaryType: "Items",
      domain: { name: "Items" },
      message: {
        values: Array.from({ length: MAX_EIP712_ARRAY_LENGTH + 1 }, () => 1),
      },
    };
    expectFailure("invalid-message", arrayData);

    arrayData.types.Items[0]!.type = "uint8[][][][][]";
    arrayData.message.values = [];
    expectFailure("invalid-types", arrayData);
  });

  test("produces a deeply immutable canonical review", () => {
    const result = review();

    assert.equal(Object.isFrozen(result), true);
    assert.equal(Object.isFrozen(result.signedData), true);
    assert.equal(Object.isFrozen(result.signedData.types), true);
    assert.equal(Object.isFrozen(result.signedData.types.Mail), true);
    assert.equal(Object.isFrozen(result.signedData.types.Mail?.[0]), true);
    assert.equal(Object.isFrozen(result.signedData.message), true);
    assert.equal(Object.isFrozen(result.displayData), true);
    assert.equal(Object.isFrozen(result.requester), true);
    assert.equal(Object.isFrozen(result.risks), true);
    assert.throws(() =>
      (result.signedData.types.Mail as unknown as Eip712ReviewError[]).push(
        new Eip712ReviewError("invalid-types"),
      ),
    );
    assert.equal(result.canonicalPayload, review(mailData()).canonicalPayload);
  });
});
