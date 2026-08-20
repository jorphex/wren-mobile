import type { SQLiteDatabase } from "expo-sqlite";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  listHiddenBalanceAssets,
  readGlobalBalancePrivacyPreference,
  setBalanceAssetHidden,
  setGlobalBalancePrivacyPreference,
  subscribeToBalancePrivacyPreferences,
} from "../../adapters/sqlite/balancePrivacyPreferences";
import type {
  BalancePrivacyPreference,
  BalancePrivacyScope,
} from "../../domain/balancePrivacy";
import { revalidateBalancePrivacyScope } from "../../domain/balancePrivacy";

export const MASKED_BALANCE_VALUE = "••••";

export function maskBalanceValue(
  value: string,
  hidden: boolean,
): string {
  return hidden ? MASKED_BALANCE_VALUE : value;
}

/**
 * Presentation-only privacy state. Until persisted preference is read, values
 * remain masked so navigating to an asset route cannot briefly disclose them.
 */
export function useBalancePrivacyPresentation(
  database: SQLiteDatabase,
  scopes: readonly BalancePrivacyScope[],
) {
  const [preference, setPreference] = useState<BalancePrivacyPreference>();
  const [hiddenAssetIds, setHiddenAssetIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const generation = useRef(0);
  const scopeSignature = useMemo(
    () =>
      scopes
        .map((scope) => JSON.stringify(scope))
        .sort()
        .join("\n"),
    [scopes],
  );
  const stableScopes = useMemo(
    () =>
      scopeSignature.length === 0
        ? []
        : scopeSignature
            .split("\n")
            .map((scope) => revalidateBalancePrivacyScope(JSON.parse(scope))),
    [scopeSignature],
  );

  const refresh = useCallback(async () => {
    const current = ++generation.current;
    try {
      const accountId = stableScopes[0]?.accountId;
      const [nextPreference, hidden] = await Promise.all([
        readGlobalBalancePrivacyPreference(database),
        accountId ? listHiddenBalanceAssets(database, accountId) : [],
      ]);
      if (current !== generation.current) return;
      const requestedAssets = new Set(
        stableScopes.map((scope) => scope.assetId),
      );
      setPreference(nextPreference);
      setHiddenAssetIds(
        new Set(
          hidden
            .filter((scope) => requestedAssets.has(scope.assetId))
            .map((scope) => scope.assetId),
        ),
      );
      setError(undefined);
    } catch {
      if (current !== generation.current) return;
      // A failed preference read must never expose account-derived presentation.
      setPreference(undefined);
      setHiddenAssetIds(new Set());
      setError("Privacy settings could not be read. Values stay hidden.");
    }
  }, [database, stableScopes]);

  useEffect(() => {
    queueMicrotask(() => void refresh());
    return subscribeToBalancePrivacyPreferences(() => void refresh());
  }, [refresh]);

  const setGlobalHidden = useCallback(
    async (hidden: boolean) => {
      if (saving) return;
      setSaving(true);
      try {
        const next = await setGlobalBalancePrivacyPreference(
          database,
          hidden ? "hidden" : "visible",
        );
        setPreference(next);
        setError(undefined);
      } catch {
        setError("Could not save privacy preference.");
      } finally {
        setSaving(false);
      }
    },
    [database, saving],
  );

  const setAssetHidden = useCallback(
    async (scope: BalancePrivacyScope, hidden: boolean) => {
      if (saving) return;
      setSaving(true);
      try {
        const persisted = await setBalanceAssetHidden(database, scope, hidden);
        setHiddenAssetIds((current) => {
          const next = new Set(current);
          if (persisted) next.add(scope.assetId);
          else next.delete(scope.assetId);
          return next;
        });
        setError(undefined);
      } catch {
        setError("Could not save token visibility.");
      } finally {
        setSaving(false);
      }
    },
    [database, saving],
  );

  return Object.freeze({
    accountValuesHidden: preference !== "visible",
    error,
    hiddenAssetIds,
    saving,
    setAssetHidden,
    setGlobalHidden,
  });
}
