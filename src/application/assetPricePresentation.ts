import type { AssetPortfolioPriceEntry } from "../domain/assetPortfolioPrice";
import type { Eip155ChainId } from "../domain/chain";
import type { BatchedAssetPortfolioPriceSnapshot } from "./assetPortfolioPriceBatches";

const BASIS_POINTS_PER_ONE_HUNDRED_PERCENT = 10_000n;

export function indexAssetPortfolioPrices(
  chains: BatchedAssetPortfolioPriceSnapshot["chains"] | undefined,
): ReadonlyMap<Eip155ChainId, ReadonlyMap<string, AssetPortfolioPriceEntry>> {
  const byChain = new Map<
    Eip155ChainId,
    ReadonlyMap<string, AssetPortfolioPriceEntry>
  >();
  for (const chain of chains ?? []) {
    const entries = new Map<string, AssetPortfolioPriceEntry>();
    if (chain.nativeQuote)
      entries.set(chain.nativeQuote.assetId, chain.nativeQuote.entry);
    for (const asset of chain.assets) {
      if (asset.phase === "observed") entries.set(asset.assetId, asset.entry);
    }
    byChain.set(chain.chainId, entries);
  }
  return byChain;
}

export interface NativeAssetPricePresentation {
  readonly unitPrice: string;
  readonly changePercent: string;
  readonly changeValue: string;
  readonly holdingValue: string;
  readonly totalUsdMicros: bigint;
  readonly changeUsdMicros: bigint | null;
  readonly changeBasisPoints: bigint | null;
}

function roundedDivide(numerator: bigint, denominator: bigint): bigint {
  if (denominator <= 0n) throw new Error("Invalid price denominator");
  const negative = numerator < 0n;
  const absolute = negative ? -numerator : numerator;
  const rounded = (absolute + denominator / 2n) / denominator;
  return negative ? -rounded : rounded;
}

function grouped(value: bigint): string {
  return value.toString().replace(/\B(?=(\d{3})+(?!\d))/gu, ",");
}

export function formatUsdMicros(
  micros: bigint,
  options: Readonly<{ signed?: boolean; lessThanCent?: boolean }> = {},
): string {
  const negative = micros < 0n;
  const absolute = negative ? -micros : micros;
  if (options.lessThanCent && absolute > 0n && absolute < 10_000n) {
    return negative ? "−<$0.01" : "<$0.01";
  }
  const cents = roundedDivide(absolute, 10_000n);
  const dollars = cents / 100n;
  const fraction = (cents % 100n).toString().padStart(2, "0");
  const sign = negative ? "−" : options.signed && cents > 0n ? "+" : "";
  return `${sign}$${grouped(dollars)}.${fraction}`;
}

export function formatBasisPoints(value: bigint): string {
  const negative = value < 0n;
  const absolute = negative ? -value : value;
  const whole = absolute / 100n;
  const fraction = (absolute % 100n).toString().padStart(2, "0");
  const sign = negative ? "−" : value > 0n ? "+" : "";
  return `${sign}${whole.toString()}.${fraction}%`;
}

/**
 * Produces display-only third-party quote math without converting wallet or
 * price integers through IEEE-754 numbers. The change value is the estimated
 * effect of the 24-hour unit-price move on the current quantity, not P&L.
 */
export function createAssetPricePresentation(input: {
  readonly balanceBaseUnits: bigint;
  readonly decimals: number;
  readonly currentPriceUsdMicros: bigint;
  readonly previousPriceUsdMicros: bigint | null;
}): NativeAssetPricePresentation {
  if (
    input.balanceBaseUnits < 0n ||
    !Number.isSafeInteger(input.decimals) ||
    input.decimals < 0 ||
    input.decimals > 255 ||
    input.currentPriceUsdMicros <= 0n ||
    (input.previousPriceUsdMicros !== null &&
      input.previousPriceUsdMicros <= 0n)
  ) {
    throw new Error("Invalid native asset quote presentation input");
  }
  const scale = 10n ** BigInt(input.decimals);
  const totalUsdMicros = roundedDivide(
    input.balanceBaseUnits * input.currentPriceUsdMicros,
    scale,
  );
  const previousTotalUsdMicros =
    input.previousPriceUsdMicros === null
      ? null
      : roundedDivide(
          input.balanceBaseUnits * input.previousPriceUsdMicros,
          scale,
        );
  const changeUsdMicros =
    previousTotalUsdMicros === null
      ? null
      : totalUsdMicros - previousTotalUsdMicros;
  const changeBasisPoints =
    input.previousPriceUsdMicros === null
      ? null
      : roundedDivide(
          (input.currentPriceUsdMicros - input.previousPriceUsdMicros) *
            BASIS_POINTS_PER_ONE_HUNDRED_PERCENT,
          input.previousPriceUsdMicros,
        );

  return Object.freeze({
    unitPrice: formatUsdMicros(input.currentPriceUsdMicros, {
      lessThanCent: true,
    }),
    changePercent:
      changeBasisPoints === null ? "—%" : formatBasisPoints(changeBasisPoints),
    changeValue:
      changeUsdMicros === null
        ? "$ —"
        : formatUsdMicros(changeUsdMicros, { signed: true }),
    holdingValue: formatUsdMicros(totalUsdMicros),
    totalUsdMicros,
    changeUsdMicros,
    changeBasisPoints,
  });
}

/** Converts a complete USD portfolio total into an exact native-unit equivalent. */
export function convertUsdMicrosToNativeBaseUnits(input: {
  readonly totalUsdMicros: bigint;
  readonly nativePriceUsdMicros: bigint;
  readonly nativeDecimals: number;
}): bigint {
  if (
    input.totalUsdMicros < 0n ||
    input.nativePriceUsdMicros <= 0n ||
    !Number.isSafeInteger(input.nativeDecimals) ||
    input.nativeDecimals < 0 ||
    input.nativeDecimals > 255
  ) {
    throw new Error("Invalid portfolio native-equivalent input");
  }
  return roundedDivide(
    input.totalUsdMicros * 10n ** BigInt(input.nativeDecimals),
    input.nativePriceUsdMicros,
  );
}
