import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  createPendingWalletCallStatus,
  createWalletCallStatusRecord,
  createWalletCallStatusScope,
  MAX_WALLET_CALL_STATUS_RETENTION_SECONDS,
  transitionWalletCallStatus,
  WalletCallStatusError,
  walletCallStatusResult,
} from "./walletCallStatus";
import { MAX_WALLET_CALL_INTENT_TTL_SECONDS } from "./walletCallIntent";

const now = 1_800_000_000;
const topic = "a".repeat(64);
const account = "0xCD2a3d9F938E13CD947Ec05AbC7FE734Df8DD826";

function scope(update: Record<string, unknown> = {}) {
  return {
    topic,
    account,
    chainId: "eip155:1",
    authorityExpiresAt: now + MAX_WALLET_CALL_INTENT_TTL_SECONDS,
    ...update,
  };
}

function expectFailure(
  code: WalletCallStatusError["code"],
  operation: () => unknown,
) {
  assert.throws(
    operation,
    (error) => error instanceof WalletCallStatusError && error.code === code,
  );
}

describe("wallet-call status domain", () => {
  test("creates a checksummed, CAIP-scoped pending status and canonical RPC result", () => {
    const admitted = createPendingWalletCallStatus(
      createWalletCallStatusScope(scope(), now),
      "bundle-1",
      4,
      now,
    );

    assert.deepEqual(admitted, {
      id: "bundle-1",
      topic,
      account,
      chainId: "eip155:1",
      authorityExpiresAt: now + MAX_WALLET_CALL_INTENT_TTL_SECONDS,
      callCount: 4,
      status: 100,
      createdAt: now,
      updatedAt: now,
      expiresAt: now + MAX_WALLET_CALL_STATUS_RETENTION_SECONDS,
    });
    assert.deepEqual(walletCallStatusResult(admitted), {
      version: "2.0.0",
      id: "bundle-1",
      chainId: "0x1",
      status: 100,
      atomic: false,
    });
    assert.equal(Object.isFrozen(admitted), true);
  });

  test("rejects noncanonical topic/account/chain/expiry and limits status retention", () => {
    for (const update of [
      { topic: "A".repeat(64) },
      { account: account.toLowerCase() },
      { chainId: "eip155:01" },
      { chainId: "eip155:0" },
      { authorityExpiresAt: now },
      { authorityExpiresAt: now + MAX_WALLET_CALL_INTENT_TTL_SECONDS + 1 },
    ]) {
      expectFailure("invalid-scope", () =>
        createWalletCallStatusScope(scope(update), now),
      );
    }
    expectFailure("invalid-clock", () =>
      createWalletCallStatusScope(scope(), Number.NaN),
    );
    expectFailure("invalid-record", () =>
      createWalletCallStatusRecord({
        ...createPendingWalletCallStatus(
          createWalletCallStatusScope(scope(), now),
          "bundle",
          1,
          now,
        ),
        expiresAt: now + MAX_WALLET_CALL_STATUS_RETENTION_SECONDS + 1,
      }),
    );
    const record = createPendingWalletCallStatus(
      createWalletCallStatusScope(scope(), now),
      "bundle",
      1,
      now,
    );
    for (const corruptTimeline of [
      { authorityExpiresAt: now },
      { authorityExpiresAt: now + MAX_WALLET_CALL_INTENT_TTL_SECONDS + 1 },
      { updatedAt: record.expiresAt + 1 },
      { expiresAt: record.expiresAt - 1 },
    ]) {
      expectFailure("invalid-record", () =>
        createWalletCallStatusRecord({ ...record, ...corruptTimeline }),
      );
    }
  });

  test("rejects accessor, extra, and raw request-like persisted fields", () => {
    const record = createPendingWalletCallStatus(
      createWalletCallStatusScope(scope(), now),
      "bundle",
      1,
      now,
    );
    expectFailure("invalid-record", () =>
      createWalletCallStatusRecord({ ...record, calls: [] }),
    );
    let read = false;
    const hostile = { ...record };
    Object.defineProperty(hostile, "id", {
      enumerable: true,
      get() {
        read = true;
        return "bundle";
      },
    });
    expectFailure("invalid-record", () =>
      createWalletCallStatusRecord(hostile),
    );
    assert.equal(read, false);
  });

  test("only represents receipt-free pending and offchain-failure statuses", () => {
    const pending = createPendingWalletCallStatus(
      createWalletCallStatusScope(scope(), now),
      "bundle",
      1,
      now,
    );
    assert.equal(
      transitionWalletCallStatus(pending, 400, now + 1)?.status,
      400,
    );

    for (const receiptRequiredStatus of [200, 500, 600]) {
      expectFailure("invalid-record", () =>
        createWalletCallStatusRecord({
          ...pending,
          status: receiptRequiredStatus,
        }),
      );
      expectFailure("invalid-record", () =>
        transitionWalletCallStatus(
          pending,
          receiptRequiredStatus as never,
          now + 1,
        ),
      );
    }
  });
});
