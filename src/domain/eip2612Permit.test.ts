import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { createEip712Review, type Eip712ReviewInput } from "./eip712";
import {
  createEip712PermitAnalysis,
  Eip2612PermitError,
} from "./eip2612Permit";

const now = 1_800_000_000;
const owner = "0xCD2a3d9F938E13CD947Ec05AbC7FE734Df8DD826";
const otherOwner = "0xbBbBBBBbbBBBbbbBbbBbbbbBBbBbbbbBbBbbBBbB";
const spender = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
const verifyingContract = "0xCcCCccccCCCCcCCCCCCcCcCccCcCCCcCcccccccC";
const zeroAddress = `0x${"0".repeat(40)}`;
const maxUint256 = ((1n << 256n) - 1n).toString(10);

function permitData(
  message: Partial<{
    owner: unknown;
    spender: unknown;
    value: unknown;
    nonce: unknown;
    deadline: unknown;
  }> = {},
) {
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
      name: "Example Token",
      version: "1",
      chainId: 1,
      verifyingContract,
    },
    message: {
      owner,
      spender,
      value: "42",
      nonce: "7",
      deadline: String(now + 60),
      ...message,
    },
  };
}

function reviewInput(
  data: unknown = permitData(),
  update: Partial<Eip712ReviewInput> = {},
): Eip712ReviewInput {
  return {
    identity: `${"a".repeat(64)}:9`,
    chainId: "eip155:1",
    selectedAddress: owner,
    params: [owner, JSON.stringify(data)],
    requester: { label: "Example dapp", url: "https://example.com" },
    expiresAt: now + 120,
    ...update,
  };
}

function analyze(
  data: unknown = permitData(),
  nowSeconds = now,
  update: Partial<Eip712ReviewInput> = {},
) {
  return createEip712PermitAnalysis(reviewInput(data, update), nowSeconds);
}

function expectFailure(
  code: Eip2612PermitError["code"],
  callback: () => unknown,
) {
  assert.throws(
    callback,
    (error) => error instanceof Eip2612PermitError && error.code === code,
  );
}

function exactPermit2(primaryType: string) {
  const batch = primaryType.includes("Batch");
  const allowance =
    primaryType === "PermitSingle" || primaryType === "PermitBatch";
  const witness = primaryType.includes("Witness");
  const types: Record<string, { name: string; type: string }[]> = {
    EIP712Domain: [
      { name: "name", type: "string" },
      { name: "chainId", type: "uint256" },
      { name: "verifyingContract", type: "address" },
    ],
  };
  let message: Record<string, unknown>;
  if (allowance) {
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
    const details = {
      token: verifyingContract,
      amount: "1",
      expiration: String(now + 60),
      nonce: "0",
    };
    message = {
      details: batch ? [details] : details,
      spender,
      sigDeadline: String(now + 60),
    };
  } else {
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
    const permitted = { token: verifyingContract, amount: "1" };
    message = {
      permitted: batch ? [permitted] : permitted,
      spender,
      nonce: "0",
      deadline: String(now + 60),
      ...(witness ? { witness: { salt: `0x${"11".repeat(32)}` } } : {}),
    };
  }
  return {
    types,
    primaryType,
    domain: {
      name: "Permit2",
      chainId: 1,
      verifyingContract: "0x000000000022D473030F116dDEE9F6B43aC78BA3",
    },
    message,
  };
}

describe("EIP-2612 permit analysis", () => {
  test("projects exact normalized authority without changing signed evidence", () => {
    const input = reviewInput();
    const rawReview = createEip712Review(input, now);
    const result = createEip712PermitAnalysis(input, now);

    assert.equal(result.permit.recognized, true);
    if (!result.permit.recognized) assert.fail("permit was not recognized");
    assert.deepEqual(result.permit.authority, {
      kind: "eip2612-permit",
      version: 1,
      owner: owner.toLowerCase(),
      spender: spender.toLowerCase(),
      value: "42",
      nonce: "7",
      deadline: String(now + 60),
      verifyingContract: verifyingContract.toLowerCase(),
      domainChainId: "1",
      grantsAuthority: true,
      maximumAmount: false,
      expired: false,
      risks: ["token-spend-authority"],
    });
    assert.equal(result.review.typedDataHex, rawReview.typedDataHex);
    assert.equal(result.review.digest, rawReview.digest);
    assert.deepEqual(result.review.signedData, rawReview.signedData);
  });

  test("distinguishes zero, finite, and maximum authority", () => {
    const zero = analyze(permitData({ value: "0" })).permit;
    const maximum = analyze(permitData({ value: maxUint256 })).permit;
    assert.equal(zero.recognized, true);
    assert.equal(maximum.recognized, true);
    if (!zero.recognized || !maximum.recognized) assert.fail();
    assert.equal(zero.authority.grantsAuthority, false);
    assert.deepEqual(zero.authority.risks, []);
    assert.equal(maximum.authority.grantsAuthority, true);
    assert.equal(maximum.authority.maximumAmount, true);
    assert.deepEqual(maximum.authority.risks, [
      "token-spend-authority",
      "maximum-amount",
    ]);
  });

  test("uses an inclusive deadline", () => {
    const expired = analyze(permitData({ deadline: String(now - 1) })).permit;
    const equal = analyze(permitData({ deadline: String(now) })).permit;
    const future = analyze(permitData({ deadline: String(now + 1) })).permit;
    if (!expired.recognized || !equal.recognized || !future.recognized) {
      assert.fail();
    }
    assert.equal(expired.authority.expired, true);
    assert.deepEqual(expired.authority.risks, [
      "token-spend-authority",
      "expired",
    ]);
    assert.equal(equal.authority.expired, false);
    assert.equal(future.authority.expired, false);
  });

  test("flags a zero spender independently", () => {
    const permit = analyze(permitData({ spender: zeroAddress })).permit;
    if (!permit.recognized) assert.fail();
    assert.deepEqual(permit.authority.risks, [
      "token-spend-authority",
      "zero-spender",
    ]);
  });

  test("hard-fails when an exact permit owner is not the selected signer", () => {
    expectFailure("owner-mismatch", () =>
      analyze(permitData({ owner: otherOwner })),
    );
  });

  test("requires the exact ordered Permit schema", () => {
    const reordered = permitData();
    [reordered.types.Permit[0], reordered.types.Permit[1]] = [
      reordered.types.Permit[1]!,
      reordered.types.Permit[0]!,
    ];
    const extra = permitData() as ReturnType<typeof permitData> & {
      message: Record<string, unknown>;
    };
    extra.types.Permit.push({ name: "memo", type: "string" });
    extra.message.memo = "hello";
    const renamed = permitData() as ReturnType<typeof permitData> & {
      message: Record<string, unknown>;
    };
    renamed.types.Permit[0] = { name: "holder", type: "address" };
    renamed.message.holder = renamed.message.owner;
    delete renamed.message.owner;
    const narrowed = permitData();
    narrowed.types.Permit[2] = { name: "value", type: "uint160" };

    for (const data of [reordered, extra, renamed, narrowed]) {
      assert.deepEqual(analyze(data).permit, { recognized: false });
    }
  });

  test("requires the exact ordered four-field domain schema", () => {
    const reordered = permitData();
    [reordered.types.EIP712Domain[0], reordered.types.EIP712Domain[1]] = [
      reordered.types.EIP712Domain[1]!,
      reordered.types.EIP712Domain[0]!,
    ];
    const salted = permitData() as ReturnType<typeof permitData> & {
      domain: Record<string, unknown>;
    };
    salted.types.EIP712Domain.push({ name: "salt", type: "bytes32" });
    salted.domain.salt = `0x${"22".repeat(32)}`;
    const narrowed = permitData();
    narrowed.types.EIP712Domain[2] = {
      name: "chainId",
      type: "uint64",
    };

    assert.deepEqual(analyze(reordered).permit, { recognized: false });
    assert.deepEqual(analyze(salted).permit, { recognized: false });
    expectFailure("invalid-review", () => analyze(narrowed));
  });

  test("leaves DAI-style permits generic", () => {
    const base = permitData();
    const data = {
      ...base,
      types: {
        ...base.types,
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
        nonce: "0",
        expiry: String(now + 60),
        allowed: true,
      },
    };
    assert.deepEqual(analyze(data).permit, { recognized: false });
  });

  test("leaves every supported Permit2 primary type generic", () => {
    for (const primaryType of [
      "PermitSingle",
      "PermitBatch",
      "PermitTransferFrom",
      "PermitBatchTransferFrom",
      "PermitWitnessTransferFrom",
      "PermitBatchWitnessTransferFrom",
    ]) {
      assert.deepEqual(analyze(exactPermit2(primaryType)).permit, {
        recognized: false,
      });
    }
  });

  test("maps malformed and oversized typed values to invalid-review", () => {
    for (const value of [
      "-1",
      "01",
      "0x1",
      (1n << 256n).toString(10),
      "9".repeat(1_000_000),
    ]) {
      expectFailure("invalid-review", () => analyze(permitData({ value })));
    }
    expectFailure("invalid-review", () =>
      createEip712PermitAnalysis(
        reviewInput(undefined, {
          params: [owner, " ".repeat(1_000_000)],
        }),
        now,
      ),
    );
  });

  test("rejects unsafe clocks before inspecting the request", () => {
    let inspected = false;
    const request = new Proxy({} as Eip712ReviewInput, {
      getPrototypeOf() {
        inspected = true;
        throw new Error("must not inspect");
      },
    });
    for (const clock of [-1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) {
      expectFailure("invalid-clock", () =>
        createEip712PermitAnalysis(request, clock),
      );
    }
    assert.equal(inspected, false);
  });

  test("strictly snapshots the outer input without invoking ordinary getters", () => {
    let reads = 0;
    const proxy = new Proxy(reviewInput(), {
      get() {
        reads += 1;
        throw new Error("ordinary reads are forbidden");
      },
    });
    assert.equal(
      createEip712PermitAnalysis(proxy, now).permit.recognized,
      true,
    );
    assert.equal(reads, 0);

    const accessor = reviewInput();
    Object.defineProperty(accessor, "identity", {
      enumerable: true,
      get: () => `${"a".repeat(64)}:9`,
    });
    expectFailure("invalid-review", () =>
      createEip712PermitAnalysis(accessor, now),
    );
    expectFailure("invalid-review", () =>
      createEip712PermitAnalysis(
        { ...reviewInput(), extra: true } as unknown as Eip712ReviewInput,
        now,
      ),
    );
    const symbol = reviewInput() as Eip712ReviewInput & Record<symbol, unknown>;
    symbol[Symbol("extra")] = true;
    expectFailure("invalid-review", () =>
      createEip712PermitAnalysis(symbol, now),
    );
    class RequestInput {
      identity = reviewInput().identity;
      chainId = reviewInput().chainId;
      selectedAddress = reviewInput().selectedAddress;
      params = reviewInput().params;
      requester = reviewInput().requester;
      expiresAt = reviewInput().expiresAt;
    }
    expectFailure("invalid-review", () =>
      createEip712PermitAnalysis(new RequestInput(), now),
    );
  });

  test("strictly snapshots ordinary two-element params without getters", () => {
    const target = reviewInput().params as unknown[];
    let reads = 0;
    const params = new Proxy(target, {
      get() {
        reads += 1;
        throw new Error("ordinary reads are forbidden");
      },
    });
    assert.equal(
      createEip712PermitAnalysis(reviewInput(undefined, { params }), now).permit
        .recognized,
      true,
    );
    assert.equal(reads, 0);

    const accessor = [owner, JSON.stringify(permitData())];
    Object.defineProperty(accessor, "1", {
      enumerable: true,
      get: () => JSON.stringify(permitData()),
    });
    const symbol = [owner, JSON.stringify(permitData())] as unknown[] &
      Record<symbol, unknown>;
    symbol[Symbol("extra")] = true;
    const inherited = [owner, JSON.stringify(permitData())];
    Object.setPrototypeOf(inherited, Object.create(Array.prototype));

    for (const invalid of [
      accessor,
      [owner],
      [owner, JSON.stringify(permitData()), "extra"],
      symbol,
      inherited,
    ]) {
      expectFailure("invalid-review", () =>
        createEip712PermitAnalysis(
          reviewInput(undefined, { params: invalid }),
          now,
        ),
      );
    }
  });

  test("captures each descriptor once and is immune to changing Proxy reads", () => {
    const inputTarget = reviewInput();
    const counts = new Map<PropertyKey, number>();
    const input = new Proxy(inputTarget, {
      get() {
        throw new Error("ordinary reads are forbidden");
      },
      getOwnPropertyDescriptor(target, key) {
        const count = (counts.get(key) ?? 0) + 1;
        counts.set(key, count);
        if (key === "params" && count > 1) {
          return {
            configurable: true,
            enumerable: true,
            writable: true,
            value: [owner, "malformed"],
          };
        }
        return Reflect.getOwnPropertyDescriptor(target, key);
      },
    });
    const result = createEip712PermitAnalysis(input, now);
    assert.equal(result.permit.recognized, true);
    for (const key of [
      "identity",
      "chainId",
      "selectedAddress",
      "params",
      "requester",
      "expiresAt",
    ]) {
      assert.equal(counts.get(key), 1);
    }
  });

  test("maps revoked and domain-error-spoofing Proxies to invalid-review", () => {
    const revokedInput = Proxy.revocable(reviewInput(), {});
    revokedInput.revoke();
    expectFailure("invalid-review", () =>
      createEip712PermitAnalysis(revokedInput.proxy, now),
    );

    const paramsTarget = reviewInput().params as unknown[];
    const revokedParams = Proxy.revocable(paramsTarget, {});
    revokedParams.revoke();
    expectFailure("invalid-review", () =>
      createEip712PermitAnalysis(
        reviewInput(undefined, { params: revokedParams.proxy }),
        now,
      ),
    );

    const spoofedInput = new Proxy(reviewInput(), {
      ownKeys() {
        throw new Eip2612PermitError("owner-mismatch");
      },
    });
    expectFailure("invalid-review", () =>
      createEip712PermitAnalysis(spoofedInput, now),
    );

    const spoofedParams = new Proxy(paramsTarget, {
      getPrototypeOf() {
        throw new Eip2612PermitError("invalid-clock");
      },
    });
    expectFailure("invalid-review", () =>
      createEip712PermitAnalysis(
        reviewInput(undefined, { params: spoofedParams }),
        now,
      ),
    );
  });

  test("returns deeply frozen, newly owned evidence", () => {
    const input = reviewInput();
    const result = createEip712PermitAnalysis(input, now);
    if (!result.permit.recognized) assert.fail();
    const authority = result.permit.authority;
    assert.equal(Object.isFrozen(result), true);
    assert.equal(Object.isFrozen(result.review), true);
    assert.equal(Object.isFrozen(result.review.signedData), true);
    assert.equal(Object.isFrozen(result.permit), true);
    assert.equal(Object.isFrozen(authority), true);
    assert.equal(Object.isFrozen(authority.risks), true);

    (input.params as unknown[])[1] = JSON.stringify(permitData({ value: "0" }));
    assert.equal(authority.value, "42");
    assert.throws(() => (authority.risks as string[]).push("expired"));
  });
});
