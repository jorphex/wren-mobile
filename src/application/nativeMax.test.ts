import assert from "node:assert/strict";
import test from "node:test";

import {
  NativeTransferFundingError,
  type NativeTransferPreflight,
} from "../domain/nativeTransferPreflight";
import {
  convergeNativeMaxPreflight,
  NativeMaxAuthorityError,
  revalidateNativeMaxQuote,
} from "./nativeMax";

const RECIPIENT = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
const recipient = Object.freeze({
  kind: "address" as const,
  address: RECIPIENT,
});

function preflight(amount: bigint, fee: bigint): NativeTransferPreflight {
  return {
    amount: { baseUnits: amount },
    maximumFee: fee,
    evidence: { balances: { anchored: 100n, pending: 100n } },
  } as NativeTransferPreflight;
}

function quote(amount = 90n, config = `0x${"a".repeat(64)}`) {
  return {
    recipientAddress: RECIPIENT,
    amountBaseUnits: amount,
    chainId: "eip155:1",
    evidence: { expiresAtMs: 100, configFingerprint: config },
  } as never;
}

test("native Max converges from one wei when the fee changes once", async () => {
  const calls: bigint[] = [];
  const result = await convergeNativeMaxPreflight(
    async (amount) => {
      calls.push(amount);
      if (calls.length === 1) return preflight(1n, 10n);
      if (calls.length === 2) throw new NativeTransferFundingError(80n);
      return preflight(80n, 20n);
    },
    () => quote(80n),
  );
  assert.equal(result.amountBaseUnits, 80n);
  assert.deepEqual(calls, [1n, 90n, 80n]);
});

test("native Max reserves OP Stack data and operator fees", async () => {
  const calls: bigint[] = [];
  const result = await convergeNativeMaxPreflight(
    async (amount) => {
      calls.push(amount);
      const evidence = preflight(amount, 10n);
      return {
        ...evidence,
        evidence: {
          ...evidence.evidence,
          additionalFee: { l1Fee: 5n, operatorFee: 2n } as NonNullable<
            NativeTransferPreflight["evidence"]["additionalFee"]
          >,
        },
      };
    },
    (value) => quote(value.amount.baseUnits),
  );
  assert.equal(result.amountBaseUnits, 83n);
  assert.deepEqual(calls, [1n, 83n]);
});

test("native Max caps non-convergence", async () => {
  await assert.rejects(
    () =>
      convergeNativeMaxPreflight(
        async () => preflight(1n, 10n),
        () => quote(),
      ),
    (error: unknown) =>
      error instanceof NativeMaxAuthorityError &&
      error.code === "not-converged",
  );
});

test("native Max rejects expiry recipient and config drift", async () => {
  const current = quote();
  await assert.rejects(() =>
    revalidateNativeMaxQuote(
      current,
      recipient,
      () => 100,
      async () => ({ quote: current, preflight: null as never }),
    ),
  );
  await assert.rejects(() =>
    revalidateNativeMaxQuote(
      current,
      Object.freeze({
        kind: "address" as const,
        address: "0x000000000000000000000000000000000000dEaD",
      }),
      () => 1,
      async () => ({ quote: current, preflight: null as never }),
    ),
  );
  await assert.rejects(() =>
    revalidateNativeMaxQuote(
      current,
      recipient,
      () => 1,
      async () => ({
        quote: quote(90n, `0x${"c".repeat(64)}`),
        preflight: null as never,
      }),
    ),
  );
});

test("native Max abort rejects a late completion", async () => {
  const controller = new AbortController();
  let resolve!: (value: NativeTransferPreflight) => void;
  const pending = convergeNativeMaxPreflight(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
    () => quote(),
    controller.signal,
  );
  controller.abort();
  resolve(preflight(90n, 10n));
  await assert.rejects(
    () => pending,
    (error: unknown) =>
      error instanceof NativeMaxAuthorityError && error.code === "stale",
  );
});
