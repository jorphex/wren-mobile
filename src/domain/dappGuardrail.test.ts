import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  createDappGuardrailIntent,
  createDappGuardrailPolicy,
  createDappGuardrailSessionScopeId,
  evaluateDappGuardrail,
  lookupDappGuardrail,
  reviewDappGuardrail,
} from "./dappGuardrail";

const now = 1_800_000_000;
const topic = "a".repeat(64);
const otherTopic = "b".repeat(64);
const sessionScope = createDappGuardrailSessionScopeId(topic);
const account = "0x0000000000000000000000000000000000000001";
const target = "0x0000000000000000000000000000000000000002";
const spender = "0x0000000000000000000000000000000000000003";
const token = "0x0000000000000000000000000000000000000004";

function scope(override: Record<string, unknown> = {}) {
  return { sessionScope, account, chainId: "eip155:1", ...override };
}

function policy(override: Record<string, unknown> = {}) {
  return {
    version: 1,
    ...scope(),
    mode: "block",
    targets: [target],
    createdAt: now,
    updatedAt: now,
    revision: 1,
    ...override,
  };
}

function intent(override: Record<string, unknown> = {}) {
  return {
    targets: [target],
    nativeValue: "0",
    tokenAmounts: [],
    spenders: [],
    unverifiable: [],
    ...override,
  };
}

describe("exact-session dapp guardrails", () => {
  test("normalizes valid EIP-55 account and intent addresses", () => {
    const checksummed = "0x52908400098527886E0F7030069857D2E4169EE7";
    const normalized = checksummed.toLowerCase();
    const record = createDappGuardrailPolicy({
      ...policy(),
      account: checksummed,
      targets: [checksummed],
    });
    const reviewed = createDappGuardrailIntent({
      ...intent(),
      targets: [checksummed],
    });

    assert.equal(record.account, normalized);
    assert.deepEqual(record.targets, [normalized]);
    assert.deepEqual(reviewed.targets, [normalized]);
    assert.throws(() =>
      createDappGuardrailPolicy({
        ...policy(),
        account: "0x52908400098527886E0F7030069857D2E4169Ee7",
      }),
    );
  });

  test("uses a one-way exact-session scope and never retains the raw topic", () => {
    assert.equal(sessionScope, createDappGuardrailSessionScopeId(topic));
    assert.notEqual(
      sessionScope,
      createDappGuardrailSessionScopeId(otherTopic),
    );
    assert.match(sessionScope, /^wc-session-v1:[0-9a-f]{64}$/u);
    assert.equal(sessionScope.includes(topic), false);
    assert.throws(() => createDappGuardrailSessionScopeId("not-a-topic"));
    assert.throws(() =>
      createDappGuardrailPolicy({ ...policy(), sessionScope: topic }),
    );
  });

  test("accepts only bounded canonical policy and intent records", () => {
    const record = createDappGuardrailPolicy({
      ...policy({
        spenders: [spender],
        nativeValueCeiling: "2",
        tokenCeilings: [{ token, amount: "3" }],
        expiresAt: now + 30,
      }),
    });
    assert.equal(Object.isFrozen(record), true);
    assert.equal(Object.isFrozen(record.targets), true);
    assert.deepEqual(
      createDappGuardrailIntent(
        intent({ tokenAmounts: [{ token, amount: "3" }], spenders: [spender] }),
      ),
      {
        targets: [target],
        nativeValue: "0",
        tokenAmounts: [{ token, amount: "3" }],
        spenders: [spender],
        unverifiable: [],
      },
    );
    for (const invalid of [
      policy({ targets: [target, target] }),
      policy({ targets: [spender, target] }),
      policy({ nativeValueCeiling: "00" }),
      policy({ revision: 0 }),
      policy({ updatedAt: now - 1 }),
      policy({ extra: true }),
    ]) {
      assert.throws(() => createDappGuardrailPolicy(invalid));
    }
    const accessor = policy();
    Object.defineProperty(accessor, "targets", {
      enumerable: true,
      get: () => [target],
    });
    const symbol = policy() as Record<PropertyKey, unknown>;
    symbol[Symbol("extra")] = true;
    assert.throws(() => createDappGuardrailPolicy(accessor));
    assert.throws(() => createDappGuardrailPolicy(symbol));
  });

  test("restricts only configured fields and fails closed for corresponding opaque values", () => {
    const record = policy({
      targets: [],
      nativeValueCeiling: "1",
      tokenCeilings: [{ token, amount: "2" }],
      spenders: [],
      expiresAt: now,
    });
    const violations = evaluateDappGuardrail(
      record,
      intent({
        nativeValue: "2",
        tokenAmounts: [
          { token, amount: "3" },
          { token: "0x0000000000000000000000000000000000000005", amount: "1" },
        ],
        spenders: [spender],
      }),
      now,
    );
    assert.deepEqual(
      violations.map((entry) => entry.code),
      [
        "expired",
        "target-not-allowed",
        "native-value-exceeded",
        "token-not-allowed",
        "token-amount-exceeded",
        "spender-not-allowed",
      ],
    );
    assert.deepEqual(
      evaluateDappGuardrail(
        policy({ targets: [target], nativeValueCeiling: "1" }),
        intent({ unverifiable: ["targets", "native-value", "spenders"] }),
        now,
      ).map((entry) => entry.code),
      ["targets-unverifiable", "native-value-unverifiable"],
    );
  });

  test("does not follow a dapp reconnect: session/account/chain must match exactly", () => {
    const policies = [policy()];
    assert.ok(lookupDappGuardrail(policies, scope()));
    assert.equal(
      lookupDappGuardrail(
        policies,
        scope({ sessionScope: createDappGuardrailSessionScopeId(otherTopic) }),
      ),
      undefined,
    );
    assert.equal(
      lookupDappGuardrail(policies, scope({ account: spender })),
      undefined,
    );
    assert.equal(
      lookupDappGuardrail(policies, scope({ chainId: "eip155:10" })),
      undefined,
    );
  });

  test("returns immutable clear, warn, and block review evidence bound to policy and normalized intent", () => {
    const blocked = reviewDappGuardrail(
      [policy()],
      scope(),
      intent({ targets: [spender] }),
      now,
    );
    assert.equal(blocked.mode, "block");
    assert.equal(Object.isFrozen(blocked), true);
    const warned = reviewDappGuardrail(
      [policy({ mode: "warn" })],
      scope(),
      intent({ targets: [spender] }),
      now,
    );
    assert.equal(warned.mode, "warn");
    assert.notEqual(warned.fingerprint, blocked.fingerprint);
    const clear = reviewDappGuardrail([], scope(), intent(), now);
    assert.equal(clear.mode, "clear");
    assert.deepEqual(clear.violations, []);
  });
});
