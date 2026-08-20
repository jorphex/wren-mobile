import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { AbiCoder, keccak256 } from "ethers";

import {
  createWalletCallIntent,
  MAX_WALLET_CALL_INTENT_CAPABILITIES,
  MAX_WALLET_CALL_INTENT_DATA_BYTES,
  MAX_WALLET_CALL_INTENT_ID_BYTES,
  WALLET_CALL_INTENT_FINGERPRINT_DOMAIN,
  WalletCallIntentError,
  type WalletCallIntent,
  type WalletCallIntentAuthority,
} from "./walletCallIntent";

const now = 1_800_000_000;
const account = "0xCD2a3d9F938E13CD947Ec05AbC7FE734Df8DD826";
const target = "0xbBbBBBBbbBBBbbbBbbBbbbbBBbBbbbbBbBbbBBbB";
const secondTarget = "0xCcCCccccCCCCcCCCCCCcCcCccCcCCCcCcccccccC";

function authority(
  update: Partial<WalletCallIntentAuthority> = {},
): WalletCallIntentAuthority {
  return {
    requestIdentity: `${"a".repeat(64)}:7`,
    approvedChainId: "eip155:1",
    approvedAccount: account,
    expiresAt: now + 60,
    ...update,
  };
}

function request(update: Record<string, unknown> = {}) {
  return {
    version: "2.0.0",
    from: account.toLowerCase(),
    chainId: "0x1",
    atomicRequired: false,
    calls: [{ to: target }],
    ...update,
  };
}

function intent(
  requestUpdate: Record<string, unknown> = {},
  authorityUpdate: Partial<WalletCallIntentAuthority> = {},
) {
  return createWalletCallIntent(
    authority(authorityUpdate),
    [request(requestUpdate)],
    now,
  );
}

function expectFailure(
  code: WalletCallIntentError["code"],
  authorityCandidate: unknown,
  paramsCandidate: unknown,
  clock = now,
) {
  assert.throws(
    () => createWalletCallIntent(authorityCandidate, paramsCandidate, clock),
    (error) => error instanceof WalletCallIntentError && error.code === code,
  );
}

function revoked<T extends object>(target: T): T {
  const revocable = Proxy.revocable(target, {});
  revocable.revoke();
  return revocable.proxy;
}

function semanticFingerprint(value: Omit<WalletCallIntent, "fingerprint">) {
  return keccak256(
    AbiCoder.defaultAbiCoder().encode(
      [
        "string",
        "string",
        "uint8",
        "bool",
        "string",
        "string",
        "uint256",
        "address",
        "bool",
        "string",
        "bool",
        "tuple(address,bytes,uint256,string[])[]",
        "string[]",
        "uint256",
      ],
      [
        WALLET_CALL_INTENT_FINGERPRINT_DOMAIN,
        value.kind,
        value.schemaVersion,
        value.confirmable,
        value.protocolVersion,
        value.identity,
        BigInt(value.chainId.slice("eip155:".length)),
        value.account,
        value.id !== undefined,
        value.id ?? "",
        value.atomic,
        value.calls.map((call) => [
          call.to,
          call.data,
          BigInt(call.value),
          call.ignoredCapabilities,
        ]),
        value.ignoredCapabilities,
        value.expiresAt,
      ],
    ),
  );
}

describe("wallet-call intent", () => {
  test("owns canonical defaults without granting review or execution authority", () => {
    const result = intent({ id: "bundle-1" });

    assert.deepEqual(result, {
      kind: "wallet-call-intent",
      schemaVersion: 1,
      confirmable: false,
      protocolVersion: "2.0.0",
      identity: `${"a".repeat(64)}:7`,
      chainId: "eip155:1",
      account,
      id: "bundle-1",
      atomic: false,
      calls: [
        {
          to: target,
          data: "0x",
          value: "0x0",
          ignoredCapabilities: [],
        },
      ],
      ignoredCapabilities: [],
      expiresAt: now + 60,
      fingerprint: result.fingerprint,
    });
    assert.match(result.fingerprint, /^0x[0-9a-f]{64}$/);
    const { fingerprint: _fingerprint, ...semantic } = result;
    assert.equal(result.fingerprint, semanticFingerprint(semantic));
  });

  test("requires lowercase canonical quantities and calldata", () => {
    const result = intent(
      {
        chainId: "0xa",
        calls: [{ to: target.toLowerCase(), data: "0xabcd", value: "0xf" }],
      },
      { approvedChainId: "eip155:10" },
    );

    assert.equal(result.chainId, "eip155:10");
    assert.deepEqual(result.calls[0], {
      to: target,
      data: "0xabcd",
      value: "0xf",
      ignoredCapabilities: [],
    });
    for (const invalid of [
      "0x00",
      "0x01",
      "0X1",
      "0xA",
      "0xF",
      "1",
      "0x",
      "0xgg",
    ]) {
      expectFailure("invalid-params", authority(), [
        request({ chainId: invalid }),
      ]);
    }
    expectFailure("invalid-params", authority(), [
      request({
        calls: [{ to: target, value: "0x00" }],
      }),
    ]);
    expectFailure("invalid-params", authority(), [
      request({ calls: [{ to: target, value: "0xF" }] }),
    ]);
    for (const invalid of ["0xAB", "0xabCD", "0Xab"]) {
      expectFailure("invalid-params", authority(), [
        request({ calls: [{ to: target, data: invalid }] }),
      ]);
    }
  });

  test("binds the approved account and CAIP chain", () => {
    assert.equal(intent({ from: account }).account, account);
    assert.equal(intent({ from: account.toLowerCase() }).account, account);
    expectFailure("invalid-params", authority(), [request({ chainId: "0x2" })]);
    expectFailure("invalid-params", authority(), [
      request({
        from: secondTarget,
      }),
    ]);
    expectFailure("invalid-params", authority(), [
      request({ from: "0xCD2A3d9F938E13CD947Ec05AbC7FE734Df8DD826" }),
    ]);
    expectFailure("invalid-params", authority(), [
      request({ from: account.toUpperCase().replace("0X", "0x") }),
    ]);
    expectFailure(
      "invalid-authority",
      authority({
        approvedChainId: "eip155:01",
      }),
      [request()],
    );
    expectFailure(
      "invalid-authority",
      authority({
        approvedAccount: account.toLowerCase(),
      }),
      [request()],
    );
    expectFailure(
      "invalid-authority",
      authority({
        approvedAccount: "0x0000000000000000000000000000000000000000",
      }),
      [request()],
    );
  });

  test("requires a nonzero destination and rejects contract creation", () => {
    expectFailure("invalid-params", authority(), [request({ calls: [{}] })]);
    expectFailure("invalid-params", authority(), [
      request({
        calls: [{ to: "0x0000000000000000000000000000000000000000" }],
      }),
    ]);
  });

  test("bounds call count and calldata before producing an intent", () => {
    const maximum = `0x${"ab".repeat(MAX_WALLET_CALL_INTENT_DATA_BYTES)}`;
    const result = intent({
      calls: Array.from({ length: 4 }, (_, index) => ({
        to: index % 2 === 0 ? target : secondTarget,
        data: maximum,
      })),
    });
    assert.equal(result.calls.length, 4);

    expectFailure("invalid-params", authority(), [request({ calls: [] })]);
    expectFailure("invalid-params", authority(), [
      request({
        calls: Array.from({ length: 5 }, () => ({ to: target })),
      }),
    ]);
    expectFailure("invalid-params", authority(), [
      request({
        calls: [
          {
            to: target,
            data: `0x${"ab".repeat(MAX_WALLET_CALL_INTENT_DATA_BYTES + 1)}`,
          },
        ],
      }),
    ]);
    expectFailure("invalid-params", authority(), [
      request({
        calls: [{ to: target, data: "0x0" }],
      }),
    ]);
  });

  test("records only bounded optional capability names and grants none", () => {
    const result = intent({
      capabilities: {
        zeta: { optional: true },
        alpha: { optional: true, url: "https://paymaster.example" },
      },
      calls: [
        {
          to: target,
          capabilities: {
            paymasterService: { optional: true },
            flowControl: { optional: true },
          },
        },
      ],
    });

    assert.deepEqual(result.ignoredCapabilities, ["alpha", "zeta"]);
    assert.deepEqual(result.calls[0]?.ignoredCapabilities, [
      "flowControl",
      "paymasterService",
    ]);
    assert.equal(JSON.stringify(result).includes("optional"), false);

    for (const capability of [
      {},
      { optional: false },
      Object.assign(Object.create({ optional: true }), { optional: true }),
    ]) {
      expectFailure("unsupported-capability", authority(), [
        request({
          capabilities: { feature: capability },
        }),
      ]);
    }
    const accessor = {};
    let invoked = false;
    Object.defineProperty(accessor, "optional", {
      enumerable: true,
      get() {
        invoked = true;
        return true;
      },
    });
    expectFailure("unsupported-capability", authority(), [
      request({
        capabilities: { feature: accessor },
      }),
    ]);
    assert.equal(invoked, false);

    let payloadRead = false;
    const payload = {};
    Object.defineProperty(payload, "optional", {
      enumerable: true,
      value: true,
    });
    Object.defineProperty(payload, "ignored", {
      enumerable: true,
      get() {
        payloadRead = true;
        return "must not run";
      },
    });
    expectFailure("unsupported-capability", authority(), [
      request({ capabilities: { feature: payload } }),
    ]);
    assert.equal(payloadRead, false);
  });

  test("rejects malformed and excessive capability records", () => {
    expectFailure("invalid-params", authority(), [
      request({ capabilities: undefined }),
    ]);
    expectFailure("invalid-params", authority(), [
      request({ calls: [{ to: target, capabilities: undefined }] }),
    ]);
    expectFailure("invalid-params", authority(), [
      request({
        capabilities: { "bad name": { optional: true } },
      }),
    ]);
    expectFailure("invalid-params", authority(), [
      request({
        capabilities: Object.fromEntries(
          Array.from(
            { length: MAX_WALLET_CALL_INTENT_CAPABILITIES + 1 },
            (_, index) => [`cap${index}`, { optional: true }],
          ),
        ),
      }),
    ]);
    expectFailure("invalid-params", authority(), [
      request({
        capabilities: { ok: { optional: true }, [Symbol("extra")]: true },
      }),
    ]);
  });

  test("accepts an exact bounded Unicode ID and rejects malformed UTF-16", () => {
    const id = `bundle-🐦-Å`;
    assert.equal(intent({ id }).id, id);
    assert.equal(
      intent({ id: "¢".repeat(MAX_WALLET_CALL_INTENT_ID_BYTES / 2) }).id
        ?.length,
      MAX_WALLET_CALL_INTENT_ID_BYTES / 2,
    );
    for (const invalid of [
      "",
      "bad\ud800",
      "¢".repeat(MAX_WALLET_CALL_INTENT_ID_BYTES / 2 + 1),
    ]) {
      expectFailure("invalid-params", authority(), [request({ id: invalid })]);
    }
  });

  test("uses stable clock and expiry failures without touching candidates", () => {
    let getterInvoked = false;
    const hostile = Object.defineProperty({}, "requestIdentity", {
      enumerable: true,
      get() {
        getterInvoked = true;
        return "identity";
      },
    });
    expectFailure("invalid-clock", hostile, [], Number.NaN);
    assert.equal(getterInvoked, false);
    expectFailure("invalid-clock", authority(), [request()], 1.5);
    expectFailure("expired", authority({ expiresAt: now }), [request()]);
    expectFailure("expired", authority({ expiresAt: now - 1 }), [request()]);
    expectFailure("invalid-authority", authority({ expiresAt: now + 901 }), [
      request(),
    ]);
  });

  test("rejects accessors, proxies, symbols, extras, and nonplain records", () => {
    const cases: (readonly [unknown, unknown])[] = [
      [{ ...authority(), extra: true }, [request()]],
      [{ ...authority(), [Symbol("extra")]: true }, [request()]],
      [
        Object.assign(Object.create({ inherited: true }), authority()),
        [request()],
      ],
      [authority(), [{ ...request(), extra: true }]],
      [authority(), [{ ...request(), [Symbol("extra")]: true }]],
      [
        authority(),
        [Object.assign(Object.create({ inherited: true }), request())],
      ],
      [authority(), [{ ...request(), calls: [{ to: target, extra: true }] }]],
    ];
    for (const [candidateAuthority, params] of cases) {
      expectFailure(
        candidateAuthority === cases[0]?.[0] ||
          candidateAuthority === cases[1]?.[0] ||
          candidateAuthority === cases[2]?.[0]
          ? "invalid-authority"
          : "invalid-params",
        candidateAuthority,
        params,
      );
    }

    let accessorInvoked = false;
    const accessorAuthority = { ...authority() };
    Object.defineProperty(accessorAuthority, "requestIdentity", {
      enumerable: true,
      get() {
        accessorInvoked = true;
        return "identity";
      },
    });
    expectFailure("invalid-authority", accessorAuthority, [request()]);
    assert.equal(accessorInvoked, false);

    let ordinaryReads = 0;
    const proxy = new Proxy(request(), {
      get() {
        ordinaryReads += 1;
        throw new Error("ordinary reads are forbidden");
      },
    });
    assert.equal(
      createWalletCallIntent(authority(), [proxy], now).calls.length,
      1,
    );
    assert.equal(ordinaryReads, 0);
  });

  test("maps revoked proxies to stable boundary failures", () => {
    expectFailure("invalid-authority", revoked(authority()), [request()]);
    expectFailure("invalid-params", authority(), revoked([request()]));
    expectFailure("invalid-params", authority(), [revoked(request())]);
    expectFailure("invalid-params", authority(), [
      request({ capabilities: revoked({ feature: { optional: true } }) }),
    ]);
    expectFailure("unsupported-capability", authority(), [
      request({ capabilities: { feature: revoked({ optional: true }) } }),
    ]);
  });

  test("does not trust domain-error instances thrown by Proxy traps", () => {
    const spoof = (code: WalletCallIntentError["code"]) => {
      throw new WalletCallIntentError(code);
    };
    expectFailure(
      "invalid-authority",
      new Proxy(authority(), {
        ownKeys: () => spoof("expired"),
      }),
      [request()],
    );
    expectFailure(
      "invalid-params",
      authority(),
      new Proxy([request()], {
        getPrototypeOf: () => spoof("invalid-authority"),
      }),
    );
    expectFailure("invalid-params", authority(), [
      new Proxy(request(), {
        ownKeys: () => spoof("expired"),
      }),
    ]);
    expectFailure("invalid-params", authority(), [
      request({
        capabilities: new Proxy(
          { feature: { optional: true } },
          { ownKeys: () => spoof("unsupported-capability") },
        ),
      }),
    ]);
    expectFailure("unsupported-capability", authority(), [
      request({
        capabilities: {
          feature: new Proxy(
            { optional: true },
            { ownKeys: () => spoof("expired") },
          ),
        },
      }),
    ]);
  });

  test("rejects sparse, augmented, subclassed, and oversized arrays early", () => {
    const sparse = new Array(1);
    expectFailure("invalid-params", authority(), sparse);

    const augmented = [request()] as unknown[] & { extra?: boolean };
    augmented.extra = true;
    expectFailure("invalid-params", authority(), augmented);

    class RequestArray extends Array<unknown> {}
    expectFailure("invalid-params", authority(), new RequestArray(request()));

    const sparseCalls = new Array(4);
    sparseCalls[0] = { to: target };
    expectFailure("invalid-params", authority(), [
      request({ calls: sparseCalls }),
    ]);

    const huge = new Array(1_000_000);
    expectFailure("invalid-params", authority(), [request({ calls: huge })]);
  });

  test("fingerprint binds every public semantic field and ordered call", () => {
    const sourceCalls = [
      { to: target, data: "0xab", value: "0x1" },
      { to: secondTarget, data: "0xcd", value: "0x2" },
    ];
    const baseline = intent({
      id: "bundle",
      calls: sourceCalls,
      capabilities: {
        zeta: { optional: true },
        alpha: { optional: true },
      },
    });
    const reorderedCapabilityInput = intent({
      id: "bundle",
      calls: sourceCalls,
      capabilities: {
        alpha: { optional: true },
        zeta: { optional: true },
      },
    });
    assert.equal(baseline.fingerprint, reorderedCapabilityInput.fingerprint);

    const drifts = [
      intent({ id: "different", calls: sourceCalls }),
      intent({ id: "bundle", calls: [...sourceCalls].reverse() }),
      intent({
        id: "bundle",
        calls: [{ to: target, data: "0xac", value: "0x1" }, sourceCalls[1]],
      }),
      intent({ id: "bundle", calls: sourceCalls }, { expiresAt: now + 61 }),
      intent(
        { id: "bundle", chainId: "0x2", calls: sourceCalls },
        { approvedChainId: "eip155:2" },
      ),
    ];
    for (const drift of drifts) {
      assert.notEqual(drift.fingerprint, baseline.fingerprint);
    }
    assert.equal(
      baseline.fingerprint,
      "0x810ef9eb9fcb93bc25550f6c6b104084a2c1f3e14c15e091768e5004748dcbf2",
    );
  });

  test("returns a newly owned deeply frozen snapshot", () => {
    const sourceCalls = [{ to: target, data: "0xab" }];
    const sourceCapabilities = { optionalFeature: { optional: true } };
    const result = intent({
      calls: sourceCalls,
      capabilities: sourceCapabilities,
    });
    sourceCalls[0]!.data = "0xcd";
    sourceCapabilities.optionalFeature.optional = false;

    assert.equal(result.calls[0]?.data, "0xab");
    assert.deepEqual(result.ignoredCapabilities, ["optionalFeature"]);
    assert.equal(Object.isFrozen(result), true);
    assert.equal(Object.isFrozen(result.calls), true);
    assert.equal(Object.isFrozen(result.calls[0]), true);
    assert.equal(Object.isFrozen(result.calls[0]?.ignoredCapabilities), true);
    assert.equal(Object.isFrozen(result.ignoredCapabilities), true);
  });

  test("stays dormant and imports no application, adapter, port, UI, or WalletConnect module", () => {
    const source = readFileSync(
      new URL("./walletCallIntent.ts", import.meta.url),
      "utf8",
    );
    const imports = [...source.matchAll(/from\s+"([^"]+)"/g)].map(
      (match) => match[1],
    );
    assert.deepEqual(imports, ["ethers", "./chain"]);
    assert.doesNotMatch(
      source,
      /from\s+"\.\.\/(?:application|adapters|ports)\//,
    );
  });
});
