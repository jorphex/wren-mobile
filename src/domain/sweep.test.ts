import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  assertSweepEvidenceLive,
  assertSweepEvidenceStable,
  buildSweepTokenTransfer,
  createSweepEvidence,
  deriveSweepRecovery,
  MAX_SWEEP_CALLS,
  snapshotSweepEvidence,
  snapshotSweepSelection,
  SweepError,
} from "./sweep";

const ACCOUNT = "0x000000000000000000000000000000000000dEaD";
const RECIPIENT = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
const TOKEN_A = "0x00000000000000000000000000000000000000A1";
const TOKEN_B = "0x00000000000000000000000000000000000000b2";
const TOKEN_C = "0x00000000000000000000000000000000000000C3";
const OBSERVED_AT_MS = 1_700_000_000_000;
const EXPIRES_AT_MS = OBSERVED_AT_MS + 60_000;
const HASH_ONE = `0x${"1".repeat(64)}` as const;
const HASH_TWO = `0x${"2".repeat(64)}` as const;
const HASH_THREE = `0x${"3".repeat(64)}` as const;

function selection(overrides: Record<string, unknown> = {}) {
  return {
    account: ACCOUNT,
    chainId: "eip155:10",
    recipient: RECIPIENT,
    tokens: [TOKEN_A, TOKEN_B],
    includeNative: true,
    ...overrides,
  };
}

function evidence(overrides: Record<string, unknown> = {}) {
  return createSweepEvidence({
    selection: selection(),
    tokenBalances: [5n, 7n],
    nativeBalance: 100n,
    fees: [
      { executionMaximumFee: 10n, l1Fee: 3n },
      { executionMaximumFee: 11n, l1Fee: 4n },
      { executionMaximumFee: 12n, l1Fee: 5n },
    ],
    observedAtMs: OBSERVED_AT_MS,
    expiresAtMs: EXPIRES_AT_MS,
    ...overrides,
  });
}

function expectCode(code: SweepError["code"], operation: () => unknown): void {
  assert.throws(
    operation,
    (error) => error instanceof SweepError && error.code === code,
  );
}

describe("sweep evidence", () => {
  test("uses the native-reviewed four-call capacity, token-first ordering, and native-last max", () => {
    assert.equal(MAX_SWEEP_CALLS, 4);
    const selected = snapshotSweepSelection(
      selection({ tokens: [TOKEN_A, TOKEN_B, TOKEN_C], includeNative: true }),
    );
    assert.equal(selected.tokens.length, 3);
    expectCode("invalid-selection", () =>
      snapshotSweepSelection(
        selection({
          tokens: [
            TOKEN_A,
            TOKEN_B,
            TOKEN_C,
            "0x00000000000000000000000000000000000000d4",
          ],
          includeNative: true,
        }),
      ),
    );

    const quote = evidence();
    assert.deepEqual(
      createSweepEvidence({
        selection: snapshotSweepSelection(selection()),
        tokenBalances: [5n, 7n],
        nativeBalance: 100n,
        fees: [
          { executionMaximumFee: 10n, l1Fee: 3n },
          { executionMaximumFee: 11n, l1Fee: 4n },
          { executionMaximumFee: 12n, l1Fee: 5n },
        ],
        observedAtMs: OBSERVED_AT_MS,
        expiresAtMs: EXPIRES_AT_MS,
      }),
      quote,
    );
    assert.equal(quote.execution, "sequential-non-atomic");
    assert.equal(quote.maximumFee, 45n);
    assert.deepEqual(quote.native, {
      selected: true,
      balance: 100n,
      value: 55n,
    });
    assert.deepEqual(
      quote.calls.map((call) => [call.index, call.kind, call.to, call.value]),
      [
        [0, "erc20-transfer", TOKEN_A, 0n],
        [1, "erc20-transfer", TOKEN_B, 0n],
        [2, "native-transfer", RECIPIENT, 55n],
      ],
    );
    assert.match(quote.calls[0]!.data, /^0xa9059cbb[0-9a-f]{128}$/u);
    assert.deepEqual(buildSweepTokenTransfer(TOKEN_A, RECIPIENT, 5n), {
      index: 0,
      kind: "erc20-transfer",
      to: TOKEN_A,
      data: quote.calls[0]!.data,
      value: 0n,
    });
    for (const value of [
      quote,
      quote.tokens,
      quote.native,
      quote.fees,
      quote.calls,
    ]) {
      assert.equal(Object.isFrozen(value), true);
    }
  });

  test("fails closed for zero balances, unaffordable native max, and noncanonical selection", () => {
    expectCode("invalid-evidence", () => evidence({ tokenBalances: [0n, 7n] }));
    expectCode("unaffordable", () => evidence({ nativeBalance: 45n }));
    expectCode("invalid-selection", () =>
      snapshotSweepSelection(selection({ recipient: ACCOUNT })),
    );
    expectCode("invalid-selection", () =>
      snapshotSweepSelection(
        selection({ tokens: [TOKEN_A, TOKEN_A], includeNative: false }),
      ),
    );
  });

  test("reconstructs immutable evidence and rejects any balance, fee, or ordered-call drift", () => {
    const quote = evidence();
    const reconstructed = snapshotSweepEvidence(quote);
    assert.deepEqual(reconstructed, quote);
    assert.notEqual(reconstructed, quote);
    const changed = evidence({
      fees: [
        { executionMaximumFee: 11n, l1Fee: 3n },
        { executionMaximumFee: 11n, l1Fee: 4n },
        { executionMaximumFee: 12n, l1Fee: 5n },
      ],
    });
    expectCode("changed", () => assertSweepEvidenceStable(quote, changed));
    expectCode("invalid-evidence", () =>
      snapshotSweepEvidence({
        ...quote,
        calls: [{ ...quote.calls[0]!, index: 1 }, ...quote.calls.slice(1)],
      }),
    );
  });

  test("expires review evidence before it can become signing input", () => {
    const quote = evidence();
    assert.deepEqual(assertSweepEvidenceLive(quote, EXPIRES_AT_MS - 1), quote);
    expectCode("expired", () => assertSweepEvidenceLive(quote, EXPIRES_AT_MS));
    expectCode("invalid-evidence", () =>
      evidence({ expiresAtMs: OBSERVED_AT_MS + 60_001 }),
    );
  });

  test("never authorizes automatic suffix execution during recovery", () => {
    const quote = evidence();
    assert.deepEqual(deriveSweepRecovery(quote, []), {
      status: "stopped-requires-fresh-review",
      confirmedCount: 0,
      confirmedPrefix: [],
      nextIndex: 0,
      automaticallyContinue: false,
    });
    assert.deepEqual(
      deriveSweepRecovery(quote, [
        {
          index: 0,
          operationId: `txop:${"1".repeat(32)}`,
          state: "submitted",
          transactionHash: HASH_ONE,
          receipt: "succeeded",
        },
        {
          index: 1,
          operationId: `txop:${"2".repeat(32)}`,
          state: "signed",
          transactionHash: HASH_TWO,
          receipt: "not-observed",
        },
      ]),
      {
        status: "await-explicit-exact-submission",
        confirmedCount: 1,
        confirmedPrefix: [
          {
            index: 0,
            operationId: `txop:${"1".repeat(32)}`,
            transactionHash: HASH_ONE,
          },
        ],
        nextIndex: 1,
        operationId: `txop:${"2".repeat(32)}`,
        transactionHash: HASH_TWO,
        automaticallyContinue: false,
      },
    );
    assert.deepEqual(
      deriveSweepRecovery(quote, [
        {
          index: 0,
          operationId: `txop:${"1".repeat(32)}`,
          state: "submitted",
          transactionHash: HASH_ONE,
          receipt: "succeeded",
        },
        {
          index: 1,
          operationId: `txop:${"2".repeat(32)}`,
          state: "reviewing",
          transactionHash: null,
          receipt: "not-observed",
        },
      ]),
      {
        status: "stopped-requires-fresh-review",
        confirmedCount: 1,
        confirmedPrefix: [
          {
            index: 0,
            operationId: `txop:${"1".repeat(32)}`,
            transactionHash: HASH_ONE,
          },
        ],
        nextIndex: 1,
        automaticallyContinue: false,
      },
    );
    assert.deepEqual(
      deriveSweepRecovery(quote, [
        {
          index: 0,
          operationId: `txop:${"1".repeat(32)}`,
          state: "submitted",
          transactionHash: HASH_ONE,
          receipt: "succeeded",
        },
        {
          index: 1,
          operationId: `txop:${"2".repeat(32)}`,
          state: "submission-uncertain",
          transactionHash: HASH_TWO,
          receipt: "not-observed",
        },
      ]),
      {
        status: "receipt-reconciliation-required",
        confirmedCount: 1,
        confirmedPrefix: [
          {
            index: 0,
            operationId: `txop:${"1".repeat(32)}`,
            transactionHash: HASH_ONE,
          },
        ],
        nextIndex: 1,
        operationId: `txop:${"2".repeat(32)}`,
        transactionHash: HASH_TWO,
        automaticallyContinue: false,
      },
    );
    expectCode("invalid-progress", () =>
      deriveSweepRecovery(quote, [
        {
          index: 0,
          operationId: `txop:${"1".repeat(32)}`,
          state: "interrupted",
          transactionHash: null,
          receipt: "not-observed",
        },
        {
          index: 1,
          operationId: `txop:${"2".repeat(32)}`,
          state: "submitted",
          transactionHash: HASH_TWO,
          receipt: "not-observed",
        },
      ]),
    );
    assert.deepEqual(
      deriveSweepRecovery(quote, [
        {
          index: 0,
          operationId: `txop:${"1".repeat(32)}`,
          state: "submitted",
          transactionHash: HASH_ONE,
          receipt: "not-observed",
        },
      ]),
      {
        status: "receipt-reconciliation-required",
        confirmedCount: 0,
        confirmedPrefix: [],
        nextIndex: 0,
        operationId: `txop:${"1".repeat(32)}`,
        transactionHash: HASH_ONE,
        automaticallyContinue: false,
      },
    );
    assert.deepEqual(
      deriveSweepRecovery(quote, [
        ...quote.calls.map((_, index) => ({
          index,
          operationId: `txop:${(index + 1).toString(16).repeat(32)}`,
          state: "submitted" as const,
          transactionHash: `0x${(index + 1)
            .toString(16)
            .repeat(64)}` as `0x${string}`,
          receipt: "succeeded" as const,
        })),
      ]),
      {
        status: "completed",
        confirmedCount: quote.calls.length,
        confirmedPrefix: quote.calls.map((_, index) => ({
          index,
          operationId: `txop:${(index + 1).toString(16).repeat(32)}`,
          transactionHash: `0x${(index + 1)
            .toString(16)
            .repeat(64)}` as `0x${string}`,
        })),
        nextIndex: null,
        automaticallyContinue: false,
      },
    );
    assert.deepEqual(
      deriveSweepRecovery(quote, [
        {
          index: 0,
          operationId: `txop:${"1".repeat(32)}`,
          state: "submitted",
          transactionHash: HASH_ONE,
          receipt: "succeeded",
        },
        {
          index: 1,
          operationId: `txop:${"2".repeat(32)}`,
          state: "submitted",
          transactionHash: HASH_THREE,
          receipt: "reverted",
        },
      ]),
      {
        status: "confirmed-reverted",
        confirmedCount: 1,
        confirmedPrefix: [
          {
            index: 0,
            operationId: `txop:${"1".repeat(32)}`,
            transactionHash: HASH_ONE,
          },
        ],
        nextIndex: 1,
        operationId: `txop:${"2".repeat(32)}`,
        transactionHash: HASH_THREE,
        automaticallyContinue: false,
      },
    );
  });
});
