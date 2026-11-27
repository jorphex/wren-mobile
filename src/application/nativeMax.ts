import type { SQLiteDatabase } from "expo-sqlite";

import { formatBaseUnits } from "../domain/balance";
import {
  createNativeMaxQuote,
  type NativeMaxQuote,
} from "../domain/nativeMaxQuote";
import {
  NativeTransferFundingError,
  type NativeTransferPreflight,
} from "../domain/nativeTransferPreflight";
import { opStackFeeTotal } from "../domain/opStackFee";
import type { RpcPort } from "../ports/rpc";
import {
  buildNativeTransferPreflight,
  type NativeTransferPreflightRequest,
} from "./nativeTransferPreflight";
import type { ResolvedSendRecipient } from "./sendRecipient";

const MAX_CONVERGENCE_ATTEMPTS = 3;

export class NativeMaxAuthorityError extends Error {
  constructor(readonly code: "unavailable" | "not-converged" | "stale") {
    super(code);
    this.name = "NativeMaxAuthorityError";
  }
}

export interface BuildNativeMaxInput {
  readonly signerId: string;
  readonly recipient: ResolvedSendRecipient;
  readonly signal?: AbortSignal;
}

export type NativeMaxPreflightBuilder = (
  amountBaseUnits: bigint,
) => Promise<NativeTransferPreflight>;

function assertLive(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new NativeMaxAuthorityError("stale");
}

function request(
  signerId: string,
  recipient: ResolvedSendRecipient,
  amountBaseUnits: bigint,
): NativeTransferPreflightRequest {
  // Initially supported fee-semantic chains all have 18 native decimals;
  // normal preflight independently rejects every other chain before RPC work.
  return Object.freeze({
    signerId,
    recipient,
    amountDecimal: formatBaseUnits(amountBaseUnits, 18),
  });
}

/**
 * Builds a short-lived Max display value through bounded fresh preflights.
 * No cache, retained review, or partial result crosses an error boundary.
 */
export async function buildNativeMax(
  database: SQLiteDatabase,
  rpc: RpcPort,
  input: BuildNativeMaxInput,
  nowMs: () => number = Date.now,
): Promise<NativeMaxQuote> {
  assertLive(input.signal);
  const cancel = () => rpc.cancelPending();
  input.signal?.addEventListener("abort", cancel, { once: true });
  try {
    return await convergeNativeMaxPreflight(
      async (amountBaseUnits) => {
        let preflight: NativeTransferPreflight;
        try {
          preflight = await buildNativeTransferPreflight(
            database,
            rpc,
            request(input.signerId, input.recipient, amountBaseUnits),
            nowMs,
          );
        } catch (error) {
          if (error instanceof NativeTransferFundingError) throw error;
          assertLive(input.signal);
          throw new NativeMaxAuthorityError("unavailable");
        }
        return preflight;
      },
      createNativeMaxQuote,
      input.signal,
    );
  } finally {
    input.signal?.removeEventListener("abort", cancel);
  }
}

/** Bounded quote convergence seam; production supplies fresh native preflights. */
export async function convergeNativeMaxPreflight(
  build: NativeMaxPreflightBuilder,
  toQuote: (preflight: NativeTransferPreflight) => NativeMaxQuote,
  signal?: AbortSignal,
): Promise<NativeMaxQuote> {
  let candidate = 1n;
  for (let attempt = 0; attempt < MAX_CONVERGENCE_ATTEMPTS; attempt += 1) {
    assertLive(signal);
    let preflight: NativeTransferPreflight;
    try {
      preflight = await build(candidate);
    } catch (error) {
      assertLive(signal);
      if (error instanceof NativeTransferFundingError) {
        if (error.affordableAmount <= 0n)
          throw new NativeMaxAuthorityError("unavailable");
        candidate = error.affordableAmount;
        continue;
      }
      throw error;
    }
    assertLive(signal);
    const available =
      preflight.evidence.balances.anchored < preflight.evidence.balances.pending
        ? preflight.evidence.balances.anchored
        : preflight.evidence.balances.pending;
    const next =
      available -
      preflight.maximumFee -
      opStackFeeTotal(preflight.evidence.additionalFee);
    if (next <= 0n) throw new NativeMaxAuthorityError("unavailable");
    if (preflight.amount.baseUnits === next) return toQuote(preflight);
    candidate = next;
  }
  throw new NativeMaxAuthorityError("not-converged");
}

/** Rebuilds ordinary preflight and rejects a quote whose exact Max changed. */
export async function revalidateNativeMaxForPreflight(
  database: SQLiteDatabase,
  rpc: RpcPort,
  quote: NativeMaxQuote,
  recipient: ResolvedSendRecipient,
  nowMs: () => number = Date.now,
): Promise<NativeTransferPreflight> {
  return revalidateNativeMaxQuote(quote, recipient, nowMs, async () => {
    let preflight: NativeTransferPreflight;
    try {
      preflight = await buildNativeTransferPreflight(
        database,
        rpc,
        request(quote.signerId, recipient, quote.amountBaseUnits),
        nowMs,
      );
      return Object.freeze({
        quote: createNativeMaxQuote(preflight),
        preflight,
      });
    } catch {
      throw new NativeMaxAuthorityError("stale");
    }
  });
}

/** Exact quote binding seam; tests can exercise expiry and authority drift. */
export async function revalidateNativeMaxQuote(
  quote: NativeMaxQuote,
  recipient: ResolvedSendRecipient,
  nowMs: () => number,
  rebuild: () => Promise<
    Readonly<{ quote: NativeMaxQuote; preflight: NativeTransferPreflight }>
  >,
): Promise<NativeTransferPreflight> {
  if (
    nowMs() >= quote.evidence.expiresAtMs ||
    quote.recipientAddress !== recipient.address
  ) {
    throw new NativeMaxAuthorityError("stale");
  }
  try {
    const rebuilt = await rebuild();
    if (
      rebuilt.quote.amountBaseUnits !== quote.amountBaseUnits ||
      rebuilt.quote.chainId !== quote.chainId ||
      rebuilt.quote.recipientAddress !== quote.recipientAddress ||
      rebuilt.quote.evidence.configFingerprint !==
        quote.evidence.configFingerprint
    )
      throw new Error("max changed");
    return rebuilt.preflight;
  } catch {
    throw new NativeMaxAuthorityError("stale");
  }
}
