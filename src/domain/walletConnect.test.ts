import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  admitSessionRequest,
  SessionAdmissionError,
  type IncomingSessionRequest,
  type SessionGrant,
} from "./walletConnect";

const topic = "a".repeat(64);
const now = 1_800_000_000;
const grant: SessionGrant = Object.freeze({
  topic,
  expiresAt: now + 3_600,
  chains: Object.freeze(["eip155:1"]),
  accounts: Object.freeze([
    "eip155:1:0x000000000000000000000000000000000000dEaD",
  ]),
  methods: Object.freeze(["personal_sign", "eth_sendTransaction"]),
});
const request: IncomingSessionRequest = Object.freeze({
  topic,
  id: 7,
  chainId: "eip155:1",
  method: "personal_sign",
  params: Object.freeze([
    "0x6869",
    "0x000000000000000000000000000000000000dEaD",
  ]),
  expiresAt: now + 300,
});

function expectFailure(
  code: SessionAdmissionError["code"],
  update: Partial<IncomingSessionRequest>,
) {
  assert.throws(
    () => admitSessionRequest(grant, { ...request, ...update }, now),
    (error) => error instanceof SessionAdmissionError && error.code === code,
  );
}

describe("WalletConnect request admission", () => {
  test("admits an exact approved request into an immutable local identity", () => {
    const admitted = admitSessionRequest(grant, request, now);

    assert.equal(admitted.identity, `${topic}:7`);
    assert.equal(
      admitted.account,
      "0x000000000000000000000000000000000000dead",
    );
    assert.equal(admitted.method, "personal_sign");
    assert.equal(Object.isFrozen(admitted), true);
  });

  test("rejects wrong-session and expired requests", () => {
    expectFailure("invalid-session", { topic: "b".repeat(64) });
    expectFailure("request-expired", { expiresAt: now });
    expectFailure("request-expired", { expiresAt: grant.expiresAt + 1 });
  });

  test("rejects unapproved chains and methods", () => {
    expectFailure("chain-not-approved", { chainId: "eip155:10" });
    expectFailure("method-not-approved", { method: "eth_sign" });
  });

  test("distinguishes approved but unsupported methods", () => {
    assert.throws(
      () =>
        admitSessionRequest(
          { ...grant, methods: [...grant.methods, "wallet_addEthereumChain"] },
          { ...request, method: "wallet_addEthereumChain" },
          now,
        ),
      (error) =>
        error instanceof SessionAdmissionError &&
        error.code === "method-unsupported",
    );
  });

  test("rejects requests when the selected chain has no approved account", () => {
    const chainGrant = {
      ...grant,
      chains: ["eip155:10"],
      accounts: ["eip155:1:0x000000000000000000000000000000000000dEaD"],
    };

    assert.throws(
      () =>
        admitSessionRequest(
          chainGrant,
          { ...request, chainId: "eip155:10" },
          now,
        ),
      (error) =>
        error instanceof SessionAdmissionError &&
        error.code === "account-not-approved",
    );
  });
});
