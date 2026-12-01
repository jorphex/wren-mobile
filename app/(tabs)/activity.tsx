import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState, Linking } from "react-native";

import { usePublicDatabase } from "../../src/components/PublicDatabaseProvider";
import { clearCompletedActivityHistory } from "../../src/adapters/sqlite/activityArchive";
import { canClearActivityEntry } from "../../src/application/activityListControls";
import {
  LOADING_ACTIVITY_TIMELINE_SNAPSHOT,
  PRIVATE_ACTIVITY_TIMELINE_SNAPSHOT,
  scopeActivityTimelineToAccount,
  type ActivityTimelineEntry,
} from "../../src/application/activityTimeline";
import { useAccountRegistry } from "../../src/application/useAccountRegistry";
import { useAccountProfiles } from "../../src/application/useAccountProfiles";
import { useActivityTimeline } from "../../src/application/useActivityTimeline";
import { refreshConfiguredIncomingErc20Activity } from "../../src/application/incomingErc20Activity";
import { createIncomingActivityRefresh } from "../../src/application/incomingActivityRefresh";
import { useOnchainHistorySearch } from "../../src/application/useOnchainHistorySearch";
import { OnchainHistorySearch } from "../../src/components/activity/OnchainHistorySearch";
import { ActivityScreen } from "../../src/components/activity/ActivityScreen";
import { useWrenFocusEffect } from "../../src/components/useWrenFocusEffect";
import { useBalancePrivacyPresentation } from "../../src/components/assets/useBalancePrivacyPresentation";
import { WrenReviewOverlay } from "../../src/components/WrenReviewOverlay";
import { useSingleAction } from "../../src/components/useSingleAction";
import { useSingleNavigation } from "../../src/components/useSingleNavigation";
import { useChainRegistry } from "../../src/application/useChainRegistry";
import { activityExplorerAccountUrl } from "../../src/application/activityDetailConvenience";
import { networkPresentationName } from "../../src/design/networkPresentation";
const NO_BALANCE_PRIVACY_SCOPES = Object.freeze([]);

export default function ActivityRoute() {
  const database = usePublicDatabase();
  const navigateOnce = useSingleNavigation();
  const clearAction = useSingleAction();
  const timeline = useActivityTimeline(database);
  const accountRegistry = useAccountRegistry(database);
  const accountProfiles = useAccountProfiles(database);
  const selectedAccount =
    accountRegistry.phase === "ready"
      ? accountRegistry.snapshot.selected
      : undefined;
  const chains = useChainRegistry(database);
  const [incomingUnavailable, setIncomingUnavailable] = useState(false);
  const networkHistory = useMemo(() => {
    const account =
      accountRegistry.phase === "ready"
        ? accountRegistry.snapshot.selected
        : undefined;
    if (!account || chains.phase !== "ready") return [];
    return chains.snapshot.chains.flatMap((chain) => {
      const url = chain.enabled
        ? activityExplorerAccountUrl(chain.explorer ?? null, account.address)
        : undefined;
      return url
        ? [{ label: networkPresentationName(chain.id, chain.name), url }]
        : [];
    });
  }, [accountRegistry, chains]);
  const selectedAccountTimeline = useMemo(() => {
    if (accountRegistry.phase === "loading") {
      return LOADING_ACTIVITY_TIMELINE_SNAPSHOT;
    }
    if (
      accountRegistry.phase !== "ready" ||
      !accountRegistry.snapshot.selected
    ) {
      return PRIVATE_ACTIVITY_TIMELINE_SNAPSHOT;
    }
    return scopeActivityTimelineToAccount(
      timeline,
      accountRegistry.snapshot.selected.address,
    );
  }, [accountRegistry, timeline]);
  const privacy = useBalancePrivacyPresentation(
    database,
    NO_BALANCE_PRIVACY_SCOPES,
  );
  const refreshTimeline = timeline.refresh;
  const selectedChain = chains.snapshot?.selected;
  const history = useOnchainHistorySearch(
    database,
    selectedAccount ?? undefined,
    selectedChain,
    refreshTimeline,
  );
  const mountedRef = useRef(true);
  const focusedRef = useRef(false);
  const appActiveRef = useRef(AppState.currentState === "active");
  const incoming = useMemo(
    () =>
      createIncomingActivityRefresh(async (signal) => {
        try {
          const status = await refreshConfiguredIncomingErc20Activity(
            database,
            { signal },
          );
          if (!signal.aborted)
            setIncomingUnavailable(
              status === "partial" || status === "unavailable",
            );
        } catch {
          if (!signal.aborted) setIncomingUnavailable(true);
        }
      }),
    [database],
  );
  const refreshIncoming = incoming.refresh;
  const refreshGeneration = useRef(0);
  const [refreshIndicatorVisible, setRefreshIndicatorVisible] = useState(false);
  const [notice, setNotice] = useState<
    { readonly message: string; readonly tone: "error" | "notice" } | undefined
  >();
  const [clearCandidates, setClearCandidates] =
    useState<readonly ActivityTimelineEntry[]>();
  const [clearing, setClearing] = useState(false);
  const clearLauncherRef = useRef<unknown>(null);

  const isInteractive = useCallback(
    () => mountedRef.current && focusedRef.current && appActiveRef.current,
    [],
  );

  const invalidateRouteWork = useCallback(() => {
    refreshGeneration.current += 1;
    incoming.cancel();
    setRefreshIndicatorVisible(false);
    setClearCandidates(undefined);
    setClearing(false);
  }, [incoming]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      refreshGeneration.current += 1;
      incoming.cancel();
    };
  }, [incoming]);

  const refreshActivity = useCallback(
    async (resetUncertain: boolean) => {
      if (!isInteractive()) return;
      const generation = ++refreshGeneration.current;
      if (resetUncertain) {
        setRefreshIndicatorVisible(true);
      }
      try {
        if (!(await refreshIncoming())) return;
        if (generation !== refreshGeneration.current || !isInteractive())
          return;
        await refreshTimeline();
      } finally {
        if (
          resetUncertain &&
          generation === refreshGeneration.current &&
          isInteractive()
        ) {
          setRefreshIndicatorVisible(false);
        }
      }
    },
    [isInteractive, refreshIncoming, refreshTimeline],
  );

  useWrenFocusEffect(
    useCallback(() => {
      focusedRef.current = true;
      void refreshActivity(false);
      return () => {
        focusedRef.current = false;
        invalidateRouteWork();
      };
    }, [invalidateRouteWork, refreshActivity]),
  );

  useEffect(() => {
    const reconcileAppState = (nextState: string) => {
      appActiveRef.current = nextState === "active";
      if (nextState !== "active") {
        invalidateRouteWork();
        return;
      }
      if (focusedRef.current && mountedRef.current) {
        void refreshActivity(false);
      }
    };
    const subscription = AppState.addEventListener("change", reconcileAppState);
    appActiveRef.current = AppState.currentState === "active";
    if (!appActiveRef.current) invalidateRouteWork();
    return () => subscription.remove();
  }, [invalidateRouteWork, refreshActivity]);

  const refresh = useCallback(() => refreshActivity(true), [refreshActivity]);

  const clear = useCallback(
    (entries: readonly ActivityTimelineEntry[], launcher: unknown) => {
      if (!isInteractive()) return;
      const clearable = entries.filter(canClearActivityEntry);
      if (clearable.length === 0) return;
      clearLauncherRef.current = launcher;
      setClearCandidates(clearable);
    },
    [isInteractive],
  );

  const confirmClear = useCallback(() => {
    if (!clearCandidates || clearing || !isInteractive()) return;
    const candidates = clearCandidates;
    clearAction.run(async () => {
      if (!isInteractive()) return;
      history.reset();
      setClearing(true);
      try {
        const result = await clearCompletedActivityHistory(
          database,
          candidates
            .filter(
              (entry) =>
                entry.kind !== "walletconnect-request" &&
                entry.kind !== "incoming-erc20" &&
                entry.kind !== "onchain",
            )
            .map((entry) => ({
              operationId: entry.operationId,
              expectedUpdatedAt: entry.updatedAt,
            })),
        );
        if (!isInteractive()) return;
        await refreshTimeline();
        if (!isInteractive()) return;
        setClearCandidates(undefined);
        setNotice({
          message:
            result.skipped === 0
              ? `Cleared ${result.cleared} local ${result.cleared === 1 ? "record" : "records"}.`
              : `Cleared ${result.cleared}; kept ${result.skipped} protected or changed ${result.skipped === 1 ? "record" : "records"}.`,
          tone: "notice",
        });
      } catch {
        if (isInteractive()) {
          setNotice({
            message:
              "Completed Activity could not be cleared. Nothing was changed.",
            tone: "error",
          });
        }
      } finally {
        if (isInteractive()) setClearing(false);
      }
    });
  }, [
    clearAction,
    clearCandidates,
    clearing,
    database,
    isInteractive,
    history,
    refreshTimeline,
  ]);

  return (
    <>
      <ActivityScreen
        {...(selectedAccount
          ? {
              accountScope: {
                label:
                  accountProfiles.get(selectedAccount.id)?.label ??
                  (selectedAccount.type === "watch"
                    ? "Watch account"
                    : "Local wallet"),
                address: selectedAccount.address,
              },
            }
          : {})}
        networkHistory={networkHistory}
        historySearch={
          selectedAccount && selectedChain?.enabled ? (
            <OnchainHistorySearch
              history={history}
              networkName={networkPresentationName(
                selectedChain.id,
                selectedChain.name,
              )}
              disabled={clearing}
            />
          ) : undefined
        }
        incomingUnavailable={incomingUnavailable}
        onOpenNetworkHistory={(url) => {
          if (
            !isInteractive() ||
            !networkHistory.some((item) => item.url === url)
          )
            return;
          void Linking.openURL(url).catch(() => {
            if (isInteractive())
              setNotice({
                message: "The network explorer could not be opened. Try again.",
                tone: "error",
              });
          });
        }}
        onClear={clear}
        onOpen={(operationId) =>
          void navigateOnce(
            operationId.startsWith("onchain:")
              ? {
                  pathname: "/activity/outside/[observationId]" as const,
                  params: {
                    observationId: operationId
                      .slice("onchain:".length)
                      .replace("/", "-"),
                  },
                }
              : operationId.startsWith("inc20:")
                ? {
                    pathname: "/activity/received/[receiptId]" as const,
                    params: { receiptId: operationId },
                  }
                : {
                    pathname: "/activity/[operationId]" as const,
                    params: { operationId },
                  },
          )
        }
        onRefresh={() => void refresh()}
        {...(notice ? { notice } : {})}
        refreshing={refreshIndicatorVisible}
        snapshot={selectedAccountTimeline}
        valuesHidden={privacy.accountValuesHidden}
      />
      <WrenReviewOverlay
        confirmLabel="Clear local records"
        consequence="Deletes eligible local transfer or review records for this account, including records hidden by filters. Also clears received-token, app-request and onchain search records, plus recent-recipient memory for every account on this device. Pending work and on-chain history stay unchanged."
        kind="destructive"
        onCancel={() => setClearCandidates(undefined)}
        onConfirm={confirmClear}
        pending={clearing}
        pendingLabel="Clearing local history…"
        restoreFocusRef={clearLauncherRef}
        title="Clear local records on this device?"
        visible={clearCandidates !== undefined}
      />
    </>
  );
}
