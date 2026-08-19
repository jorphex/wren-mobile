export const ASSET_INVENTORY_SEARCH_MAX_LENGTH = 128;

export interface AssetInventorySearchItem {
  readonly key: string;
  readonly searchTerms: readonly string[];
}

export interface AssetInventoryValueItem extends AssetInventorySearchItem {
  readonly balanceBaseUnits: bigint | undefined;
  readonly decimals: number;
  readonly totalUsdMicros: bigint | undefined;
}

export interface AssetInventorySearchSection<
  Item extends AssetInventorySearchItem,
> {
  readonly key: string;
  readonly data: readonly Item[];
}

const normalized = (value: string) => value.toLocaleLowerCase("en-US");

function compareNormalizedAmounts(
  leftBaseUnits: bigint | undefined,
  leftDecimals: number,
  rightBaseUnits: bigint | undefined,
  rightDecimals: number,
): number {
  const left = leftBaseUnits ?? 0n;
  const right = rightBaseUnits ?? 0n;
  const difference = leftDecimals - rightDecimals;
  const normalizedLeft =
    difference < 0 ? left * 10n ** BigInt(-difference) : left;
  const normalizedRight =
    difference > 0 ? right * 10n ** BigInt(difference) : right;
  return normalizedLeft > normalizedRight
    ? -1
    : normalizedLeft < normalizedRight
      ? 1
      : 0;
}

/**
 * Desktop-parity inventory order: known USD holding value, normalized amount,
 * then canonical identity. Missing evidence sorts as zero without becoming a
 * displayed or authoritative zero.
 */
export function sortAssetInventoryRows<Item extends AssetInventoryValueItem>(
  items: readonly Item[],
): readonly Item[] {
  return Object.freeze(
    [...items].sort((left, right) => {
      const leftUsd = left.totalUsdMicros ?? 0n;
      const rightUsd = right.totalUsdMicros ?? 0n;
      if (leftUsd > rightUsd) return -1;
      if (leftUsd < rightUsd) return 1;
      const amountOrder = compareNormalizedAmounts(
        left.balanceBaseUnits,
        left.decimals,
        right.balanceBaseUnits,
        right.decimals,
      );
      return amountOrder || left.key.localeCompare(right.key);
    }),
  );
}

/** Local-only inventory filtering. Empty sections are omitted from the result. */
export function filterAssetInventorySections<
  Item extends AssetInventorySearchItem,
  Section extends AssetInventorySearchSection<Item>,
>(sections: readonly Section[], query: string): readonly Section[] {
  const term = normalized(
    query.slice(0, ASSET_INVENTORY_SEARCH_MAX_LENGTH).trim(),
  );
  if (!term) return sections;

  return Object.freeze(
    sections.flatMap((section) => {
      const data = section.data.filter((item) =>
        item.searchTerms.some((candidate) =>
          normalized(candidate).includes(term),
        ),
      );
      return data.length === 0
        ? []
        : [Object.freeze({ ...section, data: Object.freeze(data) }) as Section];
    }),
  );
}

export function assetInventoryResultStatus(
  visibleCount: number,
  totalCount: number,
  query: string,
  noun = "asset",
): string {
  const searching = query.trim().length > 0;
  const count = searching ? visibleCount : totalCount;
  return `${count} ${count === 1 ? noun : `${noun}s`}`;
}
