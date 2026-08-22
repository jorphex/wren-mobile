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
const EMPTY_HIDDEN_ASSET_IDS: ReadonlySet<string> = new Set();

type BalancePrivacyEvidence = Readonly<{
  scopeSignature: string;
  preference: BalancePrivacyPreference;
  hiddenAssetIds: ReadonlySet<string>;
}>;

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
  const [evidence, setEvidence] = useState<BalancePrivacyEvidence>();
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
      setEvidence(
        Object.freeze({
          scopeSignature,
          preference: nextPreference,
          hiddenAssetIds: new Set(
          hidden
            .filter((scope) => requestedAssets.has(scope.assetId))
            .map((scope) => scope.assetId),
          ),
        }),
      );
      setError(undefined);
    } catch {
      if (current !== generation.current) return;
      // A failed preference read must never expose account-derived presentation.
      setEvidence(undefined);
      setError("Privacy settings could not be read. Values stay hidden.");
    }
  }, [database, scopeSignature, stableScopes]);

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
        setEvidence((current) =>
          current?.scopeSignature === scopeSignature
            ? Object.freeze({ ...current, preference: next })
            : current,
        );
        setError(undefined);
      } catch {
        setError("Could not save privacy preference.");
      } finally {
        setSaving(false);
      }
    },
    [database, saving, scopeSignature],
  );

  const setAssetHidden = useCallback(
    async (scope: BalancePrivacyScope, hidden: boolean) => {
      if (saving) return;
      setSaving(true);
      try {
        const persisted = await setBalanceAssetHidden(database, scope, hidden);
        setEvidence((current) => {
          if (current?.scopeSignature !== scopeSignature) return current;
          const hiddenAssetIds = new Set(current.hiddenAssetIds);
          if (persisted) hiddenAssetIds.add(scope.assetId);
          else hiddenAssetIds.delete(scope.assetId);
          return Object.freeze({ ...current, hiddenAssetIds });
        });
        setError(undefined);
      } catch {
        setError("Could not save token visibility.");
      } finally {
        setSaving(false);
      }
    },
    [database, saving, scopeSignature],
  );

  const currentEvidence =
    evidence?.scopeSignature === scopeSignature ? evidence : undefined;

  return Object.freeze({
    accountValuesHidden: currentEvidence?.preference !== "visible",
    error,
    hiddenAssetIds: currentEvidence?.hiddenAssetIds ?? EMPTY_HIDDEN_ASSET_IDS,
    saving,
    setAssetHidden,
    setGlobalHidden,
  });
}
