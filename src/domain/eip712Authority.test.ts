import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { createEip712Review } from "./eip712";
import {
  PERMIT2_CANONICAL_ADDRESS,
  recognizeDaiPermit,
  recognizeEip2612Permit,
  recognizeEip712Authority,
  recognizeErc3009,
  recognizePermit2,
} from "./eip712Authority";

const now = 1_800_000_000;
const owner = "0xCD2a3d9F938E13CD947Ec05AbC7FE734Df8DD826";
const otherOwner = "0xbBbBBBBbbBBBbbbBbbBbbbbBBbBbbbbBbBbbBBbB";
const spender = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
const token = "0xCcCCccccCCCCcCCCCCCcCcCccCcCCCcCcccccccC";
const otherToken = "0x0000000000000000000000000000000000000001";
const maxUint160 = ((1n << 160n) - 1n).toString();
const maxUint256 = ((1n << 256n) - 1n).toString();

function input(data: unknown) {
  return {
    identity: `${"a".repeat(64)}:1`,
    chainId: "eip155:1",
    selectedAddress: owner,
    params: [owner, JSON.stringify(data)],
    requester: { label: "Example", url: "https://example.test" },
    expiresAt: now + 60,
  } as const;
}

function review(data: unknown) {
  return createEip712Review(input(data), now);
}

function forgedReview(
  source: ReturnType<typeof review>,
  signedData: Partial<typeof source.signedData>,
) {
  return {
    ...source,
    signedData: { ...source.signedData, ...signedData },
  };
}

function eip2612() {
  return {
    types: {
      EIP712Domain: [
        { name: "name", type: "string" },
        { name: "version", type: "string" },
        { name: "chainId", type: "uint256" },
        { name: "verifyingContract", type: "address" },
      ],
      Permit: [
        { name: "owner", type: "address" },
        { name: "spender", type: "address" },
        { name: "value", type: "uint256" },
        { name: "nonce", type: "uint256" },
        { name: "deadline", type: "uint256" },
      ],
    },
    primaryType: "Permit",
    domain: {
      name: "Token",
      version: "1",
      chainId: 1,
      verifyingContract: token,
    },
    message: {
      owner,
      spender,
      value: "42",
      nonce: "7",
      deadline: String(now + 1),
    },
  };
}

function daiPermit() {
  const data = eip2612();
  return {
    ...data,
    types: {
      ...data.types,
      Permit: [
        { name: "holder", type: "address" },
        { name: "spender", type: "address" },
        { name: "nonce", type: "uint256" },
        { name: "expiry", type: "uint256" },
        { name: "allowed", type: "bool" },
      ],
    },
    message: {
      holder: owner,
      spender,
      nonce: "7",
      expiry: String(now + 1),
      allowed: true,
    },
  };
}

function permit2(primaryType = "PermitSingle") {
  const batch = primaryType.includes("Batch");
  const transfer = primaryType.includes("Transfer");
  const witness = primaryType.includes("Witness");
  const types: Record<string, { name: string; type: string }[]> = {
    EIP712Domain: [
      { name: "name", type: "string" },
      { name: "chainId", type: "uint256" },
      { name: "verifyingContract", type: "address" },
    ],
  };
  if (!transfer) {
    types.PermitDetails = [
      { name: "token", type: "address" },
      { name: "amount", type: "uint160" },
      { name: "expiration", type: "uint48" },
      { name: "nonce", type: "uint48" },
    ];
    types[primaryType] = [
      { name: "details", type: batch ? "PermitDetails[]" : "PermitDetails" },
      { name: "spender", type: "address" },
      { name: "sigDeadline", type: "uint256" },
    ];
    return {
      types,
      primaryType,
      domain: {
        name: "Permit2",
        chainId: 1,
        verifyingContract: PERMIT2_CANONICAL_ADDRESS,
      },
      message: {
        details: batch
          ? [
              { token, amount: "1", expiration: String(now + 1), nonce: "0" },
              {
                token: otherToken,
                amount: maxUint160,
                expiration: String(now + 1),
                nonce: "1",
              },
            ]
          : { token, amount: "1", expiration: String(now + 1), nonce: "0" },
        spender,
        sigDeadline: String(now + 1),
      },
    };
  }
  types.TokenPermissions = [
    { name: "token", type: "address" },
    { name: "amount", type: "uint256" },
  ];
  types[primaryType] = [
    {
      name: "permitted",
      type: batch ? "TokenPermissions[]" : "TokenPermissions",
    },
    { name: "spender", type: "address" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint256" },
    ...(witness ? [{ name: "witness", type: "Witness" }] : []),
  ];
  if (witness) types.Witness = [{ name: "salt", type: "bytes32" }];
  return {
    types,
    primaryType,
    domain: {
      name: "Permit2",
      chainId: 1,
      verifyingContract: PERMIT2_CANONICAL_ADDRESS,
    },
    message: {
      permitted: batch
        ? [
            { token, amount: "2" },
            { token: otherToken, amount: maxUint256 },
          ]
        : { token, amount: "2" },
      spender,
      nonce: "9",
      deadline: String(now + 1),
      ...(witness && { witness: { salt: `0x${"11".repeat(32)}` } }),
    },
  };
}

function erc3009(primaryType = "TransferWithAuthorization") {
  const cancel = primaryType === "CancelAuthorization";
  return {
    types: {
      EIP712Domain: [
        { name: "name", type: "string" },
        { name: "version", type: "string" },
        { name: "chainId", type: "uint256" },
        { name: "verifyingContract", type: "address" },
      ],
      [primaryType]: cancel
        ? [
            { name: "authorizer", type: "address" },
            { name: "nonce", type: "bytes32" },
          ]
        : [
            { name: "from", type: "address" },
            { name: "to", type: "address" },
            { name: "value", type: "uint256" },
            { name: "validAfter", type: "uint256" },
            { name: "validBefore", type: "uint256" },
            { name: "nonce", type: "bytes32" },
          ],
    },
    primaryType,
    domain: {
      name: "USD Coin",
      version: "2",
      chainId: 1,
      verifyingContract: token,
    },
    message: cancel
      ? { authorizer: owner, nonce: `0x${"ab".repeat(32)}` }
      : {
          from: owner,
          to: spender,
          value: "11",
          validAfter: "0",
          validBefore: String(now + 1),
          nonce: `0x${"ab".repeat(32)}`,
        },
  };
}

describe("EIP-712 authority presentation", () => {
  test("recognizes exact EIP-2612 without changing the canonical V4 tree or bytes", () => {
    const source = review(eip2612());
    const result = recognizeEip2612Permit(source, now);
    assert.equal(result.recognized, true);
    if (!result.recognized) assert.fail();
    assert.deepEqual(result.authority, {
      kind: "eip2612-permit",
      owner: owner.toLowerCase(),
      spender: spender.toLowerCase(),
      value: "42",
      nonce: "7",
      deadline: String(now + 1),
      verifyingContract: token.toLowerCase(),
      domainChainId: "1",
      signerMatchesOwner: true,
      grantsAuthority: true,
      maximumAmount: false,
      expired: false,
      risks: ["token-spend-authority"],
    });
    assert.equal(source.typedDataHex, review(eip2612()).typedDataHex);
    assert.equal(source.digest, review(eip2612()).digest);
    assert.equal(Object.isFrozen(result.authority), true);
  });

  test("projects DAI permit authority and describes mismatched, expired unlimited approval", () => {
    const data = daiPermit();
    data.message.holder = otherOwner;
    data.message.expiry = String(now - 1);
    const result = recognizeDaiPermit(review(data), now);
    assert.equal(result.recognized, true);
    if (!result.recognized) assert.fail();
    assert.equal(result.authority.kind, "dai-permit");
    if (result.authority.kind !== "dai-permit") assert.fail();
    assert.equal(result.authority.grantsAuthority, true);
    assert.deepEqual(result.authority.risks, [
      "token-spend-authority",
      "unlimited-allowance",
      "expired",
      "signer-mismatch",
    ]);
  });

  test("treats a zero DAI expiry as unbounded rather than already expired", () => {
    const data = daiPermit();
    data.message.expiry = "0";
    const result = recognizeDaiPermit(review(data), now);
    assert.equal(result.recognized, true);
    if (!result.recognized || result.authority.kind !== "dai-permit") {
      assert.fail();
    }
    assert.equal(result.authority.expired, false);
    assert.equal(result.authority.risks.includes("expired"), false);
  });

  test("recognizes all bounded Permit2 forms, including witness, and flags risky presentation", () => {
    for (const primaryType of [
      "PermitSingle",
      "PermitBatch",
      "PermitTransferFrom",
      "PermitBatchTransferFrom",
      "PermitWitnessTransferFrom",
      "PermitBatchWitnessTransferFrom",
    ]) {
      const result = recognizePermit2(review(permit2(primaryType)), now);
      assert.equal(result.recognized, true, primaryType);
      if (
        !result.recognized ||
        (result.authority.kind !== "permit2-allowance" &&
          result.authority.kind !== "permit2-transfer")
      ) {
        assert.fail(primaryType);
      }
      assert.equal(result.authority.primaryType, primaryType);
      assert.equal(result.authority.witness, primaryType.includes("Witness"));
      assert.equal(result.authority.batch, primaryType.includes("Batch"));
    }
    const max = recognizePermit2(
      review(permit2("PermitBatchTransferFrom")),
      now,
    );
    assert.equal(max.recognized, true);
    if (!max.recognized || !max.authority.kind.startsWith("permit2"))
      assert.fail();
    assert.deepEqual(max.authority.risks, [
      "token-transfer-authority",
      "maximum-amount",
    ]);

    const allowance = recognizePermit2(review(permit2("PermitSingle")), now);
    assert.equal(allowance.recognized, true);
    if (
      !allowance.recognized ||
      allowance.authority.kind !== "permit2-allowance"
    )
      assert.fail();
    assert.equal(allowance.authority.domainChainId, "1");
    assert.equal(allowance.authority.nonce, undefined);
    assert.deepEqual(allowance.authority.permissions[0], {
      token: token.toLowerCase(),
      amount: "1",
      expiration: String(now + 1),
      nonce: "0",
    });

    const transfer = recognizePermit2(
      review(permit2("PermitTransferFrom")),
      now,
    );
    assert.equal(transfer.recognized, true);
    if (!transfer.recognized || transfer.authority.kind !== "permit2-transfer")
      assert.fail();
    assert.equal(transfer.authority.nonce, "9");
    assert.equal(transfer.authority.permissions[0]?.nonce, undefined);

    const witness = recognizePermit2(
      review(permit2("PermitWitnessTransferFrom")),
      now,
    );
    assert.equal(witness.recognized, true);
    if (!witness.recognized || witness.authority.kind !== "permit2-transfer")
      assert.fail();
    assert.equal(
      witness.authority.witnessHash,
      "0x926f830226d4fdac95fc6b99e4011c5390305491e95ba1d3ab07d615099123a7",
    );
    assert.equal("salt" in witness.authority, false);

    const nestedWitness = permit2("PermitWitnessTransferFrom");
    const witnessPrimary = nestedWitness.types.PermitWitnessTransferFrom;
    assert.ok(witnessPrimary);
    witnessPrimary[4] = { name: "witness", type: "Order" };
    delete nestedWitness.types.Witness;
    nestedWitness.types.Order = [
      { name: "maker", type: "address" },
      { name: "conditions", type: "Condition[]" },
    ];
    nestedWitness.types.Condition = [{ name: "salt", type: "bytes32" }];
    (nestedWitness.message as Record<string, unknown>).witness = {
      maker: owner,
      conditions: [{ salt: `0x${"22".repeat(32)}` }],
    };
    const nested = recognizePermit2(review(nestedWitness), now);
    assert.equal(nested.recognized, true);
    if (!nested.recognized || nested.authority.kind !== "permit2-transfer")
      assert.fail();
    assert.equal(
      nested.authority.witnessHash,
      "0xbf3979282a84f87bd2619c7e0e4fcda3615791cb80147b5f37b5c461c08f4c3d",
    );
  });

  test("rejects malformed, ambiguous, recursive, extra, and oversized Permit2 witness declarations", () => {
    const source = review(permit2("PermitWitnessTransferFrom"));
    const originalTypes = source.signedData.types;
    const primary = originalTypes.PermitWitnessTransferFrom;
    assert.ok(primary);

    const reordered = forgedReview(source, {
      types: {
        ...originalTypes,
        PermitWitnessTransferFrom: [
          primary[1]!,
          primary[0]!,
          ...primary.slice(2),
        ],
      },
    });
    assert.deepEqual(recognizePermit2(reordered, now), { recognized: false });

    const extra = forgedReview(source, {
      types: { ...originalTypes, UnusedWitnessType: [] },
    });
    assert.deepEqual(recognizePermit2(extra, now), { recognized: false });

    const recursive = forgedReview(source, {
      types: {
        ...originalTypes,
        Witness: [{ name: "next", type: "Witness" }],
      },
    });
    assert.deepEqual(recognizePermit2(recursive, now), { recognized: false });

    const ambiguous = forgedReview(source, {
      types: {
        ...originalTypes,
        PermitWitnessTransferFrom: [
          ...primary.slice(0, 4),
          { name: "witness", type: "TokenPermissions" },
        ],
      },
      message: {
        ...source.signedData.message,
        witness: { token, amount: "1" },
      },
    });
    assert.deepEqual(recognizePermit2(ambiguous, now), { recognized: false });

    const batch = review(permit2("PermitBatchTransferFrom"));
    const permitted = batch.signedData.message.permitted;
    assert.ok(Array.isArray(permitted));
    const oversized = forgedReview(batch, {
      message: {
        ...batch.signedData.message,
        permitted: Array.from({ length: 257 }, () => permitted[0]!),
      },
    });
    assert.deepEqual(recognizePermit2(oversized, now), { recognized: false });
  });

  test("rejects Permit2 lookalikes and keeps them generic", () => {
    const data = permit2();
    data.types.PermitSingle!.reverse();
    assert.deepEqual(recognizePermit2(review(data), now), {
      recognized: false,
    });
    const noncanonical = permit2();
    noncanonical.domain.verifyingContract = token;
    const result = recognizeEip712Authority(review(noncanonical), now);
    assert.equal(result.recognized, true);
    if (
      !result.recognized ||
      (result.authority.kind !== "permit2-allowance" &&
        result.authority.kind !== "permit2-transfer")
    ) {
      assert.fail();
    }
    assert.equal(result.authority.canonicalContract, false);
    assert.ok(result.authority.risks.includes("noncanonical-permit2-contract"));
  });

  test("recognizes ERC-3009 transfer, receive, and cancellation without inferring token support", () => {
    for (const primaryType of [
      "TransferWithAuthorization",
      "ReceiveWithAuthorization",
      "CancelAuthorization",
    ]) {
      const result = recognizeErc3009(review(erc3009(primaryType)), now);
      assert.equal(result.recognized, true, primaryType);
      if (
        !result.recognized ||
        (result.authority.kind !== "erc3009-transfer" &&
          result.authority.kind !== "erc3009-receive" &&
          result.authority.kind !== "erc3009-cancel")
      ) {
        assert.fail();
      }
      assert.equal(result.authority.primaryType, primaryType);
      assert.equal(result.authority.verifyingContract, token.toLowerCase());
      assert.equal(result.authority.domainChainId, "1");
    }
    const malformed = erc3009();
    malformed.types.TransferWithAuthorization!.reverse();
    assert.deepEqual(recognizeErc3009(review(malformed), now), {
      recognized: false,
    });
    const closedWindow = erc3009();
    closedWindow.message.validAfter = String(now);
    closedWindow.message.validBefore = String(now);
    const result = recognizeErc3009(review(closedWindow), now);
    assert.equal(result.recognized, true);
    if (!result.recognized || result.authority.kind !== "erc3009-transfer") {
      assert.fail();
    }
    assert.deepEqual(result.authority.risks, [
      "token-transfer-authority",
      "expired",
      "not-yet-valid",
    ]);
  });

  test("rejects ERC-3009 type, graph, and domain near-misses rather than loosely matching fields", () => {
    const reordered = erc3009();
    reordered.types.EIP712Domain!.reverse();
    assert.deepEqual(recognizeErc3009(review(reordered), now), {
      recognized: false,
    });

    const extended = erc3009();
    extended.types.EIP712Domain!.push({ name: "salt", type: "bytes32" });
    (extended.domain as Record<string, unknown>).salt = `0x${"00".repeat(32)}`;
    assert.deepEqual(recognizeErc3009(review(extended), now), {
      recognized: false,
    });

    const source = review(erc3009());
    const extra = forgedReview(source, {
      types: { ...source.signedData.types, UnusedAuthorization: [] },
    });
    assert.deepEqual(recognizeErc3009(extra, now), { recognized: false });
  });

  test("has no recognition for near misses and no recognizer result is signing authority", () => {
    const data = eip2612();
    data.types.Permit[2] = { name: "value", type: "uint160" };
    assert.deepEqual(recognizeEip712Authority(review(data), now), {
      recognized: false,
    });
    const result = recognizeEip712Authority(review(eip2612()), now);
    assert.equal(result.recognized, true);
    if (!result.recognized) assert.fail();
    assert.equal("digest" in result.authority, false);
    assert.equal("signature" in result.authority, false);
  });
});
