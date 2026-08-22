import { useFocusEffect, useRouter } from "expo-router";
import { useSQLiteContext } from "expo-sqlite";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentRef,
} from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import {
  deleteCustomChain,
  peekChainRegistryPresentationSnapshot,
  readChainRegistry,
  selectHomeChain,
  setChainEnabled,
  subscribeToChainRegistry,
  type ChainRegistrySnapshot,
} from "../../src/application/chainRegistry";
import { nativeAuthorityCoordinator } from "../../src/application/nativeSecretAccounts";
import { computeRpcConfigFingerprint } from "../../src/adapters/rpc/router";
import { WrenButton } from "../../src/components/WrenButton";
import { WrenNotice } from "../../src/components/WrenNotice";
import { WrenReviewOverlay } from "../../src/components/WrenReviewOverlay";
import { WrenScreen } from "../../src/components/WrenScreen";
import { WrenStateView } from "../../src/components/WrenStateView";
import { WrenSwitch } from "../../src/components/WrenSwitch";
import { useSingleNavigation } from "../../src/components/useSingleNavigation";
import { NetworkMark } from "../../src/components/networks/NetworkMark";
import {
  useWrenLargeTextLayout,
  wrenColors,
  wrenSpace,
  wrenTextStyles,
} from "../../src/design/wren";
import { networkPresentationName } from "../../src/design/networkPresentation";
import type { EvmChainConfig } from "../../src/domain/chain";
import {
  readRpcHealthEvidence,
  subscribeToRpcHealthEvidence,
} from "../../src/domain/rpcHealthEvidence";

const displayNameFor = (chain: EvmChainConfig) =>
  networkPresentationName(chain.id, chain.name);

const compareChains = (left: EvmChainConfig, right: EvmChainConfig) => {
  if (left.enabled !== right.enabled) return left.enabled ? -1 : 1;
  const leftNumber = BigInt(left.id.slice("eip155:".length));
  const rightNumber = BigInt(right.id.slice("eip155:".length));
  if (leftNumber < rightNumber) return -1;
  if (leftNumber > rightNumber) return 1;
  return 0;
};

export default function NetworksScreen() {
  const database = useSQLiteContext();
  const router = useRouter();
  const largeText = useWrenLargeTextLayout();
  const navigateOnce = useSingleNavigation();
  const [snapshot, setSnapshot] = useState<ChainRegistrySnapshot | undefined>(
    peekChainRegistryPresentationSnapshot,
  );
  const [busy, setBusy] =
    useState<
      Readonly<{ id: string; action: "toggle" | "delete" | "select" }>
    >();
  const [loadError, setLoadError] = useState<string>();
  const [loadingVisible, setLoadingVisible] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [feedback, setFeedback] =
    useState<Readonly<{ tone: "error" | "status"; text: string }>>();
  const [deleteCandidate, setDeleteCandidate] = useState<EvmChainConfig>();
  const [disableCandidate, setDisableCandidate] = useState<EvmChainConfig>();
  const mutationInFlight = useRef(false);
  const deleteLauncherRef = useRef<ComponentRef<typeof Pressable>>(null);
  const disableLauncherRef = useRef<ComponentRef<typeof Pressable>>(null);
  const disableLauncherRefs = useRef(
    new Map<string, ComponentRef<typeof Pressable>>(),
  );
  const deleteLauncherRefs = useRef(
    new Map<string, ComponentRef<typeof Pressable>>(),
  );
  const [healthClock, setHealthClock] = useState(() => ({ nowMs: Date.now() }));
  const refreshGeneration = useRef(0);
  const mainnets = useMemo(
    () =>
      snapshot?.chains.filter((chain) => !chain.testnet).sort(compareChains) ??
      [],
    [snapshot],
  );
  const testnets = useMemo(
    () =>
      snapshot?.chains.filter((chain) => chain.testnet).sort(compareChains) ??
      [],
    [snapshot],
  );
  useEffect(
    () =>
      subscribeToRpcHealthEvidence(() => setHealthClock({ nowMs: Date.now() })),
    [],
  );
  const healthByChain = useMemo(() => {
    const values = new Map<
      string,
      NonNullable<ReturnType<typeof readRpcHealthEvidence>>
    >();
    for (const chain of snapshot?.chains ?? []) {
      const health = readRpcHealthEvidence(
        chain.id,
        computeRpcConfigFingerprint({
          chainId: chain.id,
          endpoints: chain.rpcEndpoints,
        }),
        chain.rpcEndpoints.filter(({ enabled }) => enabled).map(({ id }) => id),
        healthClock.nowMs,
      );
      if (health) values.set(chain.id, health);
    }
    return values;
  }, [healthClock, snapshot]);
  const nextHealthExpiry = useMemo(() => {
    let next: number | undefined;
    for (const health of healthByChain.values()) {
      if (next === undefined || health.expiresAtMs < next) {
        next = health.expiresAtMs;
      }
    }
    return next;
  }, [healthByChain]);
  useEffect(() => {
    if (nextHealthExpiry === undefined) return;
    const task = setTimeout(
      () => setHealthClock({ nowMs: Date.now() }),
      Math.max(0, nextHealthExpiry - Date.now() + 1),
    );
    return () => clearTimeout(task);
  }, [nextHealthExpiry]);

  const refresh = useCallback(async () => {
    const generation = ++refreshGeneration.current;
    try {
      const next = await readChainRegistry(database);
      if (generation !== refreshGeneration.current) return;
      setSnapshot(next);
      setLoadError(undefined);
      return true;
    } catch {
      if (generation !== refreshGeneration.current) return;
      setSnapshot(undefined);
      setLoadError("Could not load networks.");
      return false;
    }
  }, [database]);

  const retry = useCallback(async () => {
    if (retrying) return;
    setRetrying(true);
    setLoadError(undefined);
    try {
      await refresh();
    } finally {
      setRetrying(false);
    }
  }, [refresh, retrying]);

  useFocusEffect(
    useCallback(() => {
      let active = true;
      const reload = async () => {
        if (!active) return;
        const loadingTask = setTimeout(() => {
          if (active && !peekChainRegistryPresentationSnapshot()) {
            setLoadingVisible(true);
          }
        }, 300);
        try {
          await refresh();
        } finally {
          clearTimeout(loadingTask);
          if (active) setLoadingVisible(false);
        }
      };
      void reload();
      const unsubscribe = subscribeToChainRegistry(() => void reload());
      return () => {
        active = false;
        refreshGeneration.current += 1;
        setDeleteCandidate(undefined);
        unsubscribe();
      };
    }, [refresh]),
  );

  const runMutation = async (
    id: string,
    action: "toggle" | "delete" | "select",
    operation: () => Promise<void>,
    successMessage?: string,
  ) => {
    if (mutationInFlight.current) return;
    mutationInFlight.current = true;
    setBusy({ id, action });
    setFeedback(undefined);
    try {
      await operation();
      const reloaded = await refresh();
      if (reloaded && successMessage)
        setFeedback({ tone: "status", text: successMessage });
    } catch {
      await refresh();
      setFeedback({
        tone: "error",
        text: "Could not finish that network change. Check the current state before trying again.",
      });
    } finally {
      mutationInFlight.current = false;
      setBusy(undefined);
    }
  };

  const commitToggle = (chain: EvmChainConfig) => {
    void runMutation(chain.id, "toggle", () =>
      setChainEnabled(
        database,
        nativeAuthorityCoordinator,
        chain.id,
        !chain.enabled,
      ),
    );
  };

  const toggle = (chain: EvmChainConfig) => {
    if (chain.enabled) {
      disableLauncherRef.current =
        disableLauncherRefs.current.get(chain.id) ?? null;
      setDisableCandidate(chain);
      return;
    }
    commitToggle(chain);
  };

  const confirmDisable = () => {
    if (!disableCandidate || mutationInFlight.current) return;
    const chain = disableCandidate;
    setDisableCandidate(undefined);
    commitToggle(chain);
  };

  const selectHome = (chain: EvmChainConfig) => {
    void runMutation(
      chain.id,
      "select",
      () => selectHomeChain(database, nativeAuthorityCoordinator, chain.id),
      `${displayNameFor(chain)} is now the Home network.`,
    );
  };

  const remove = (chain: EvmChainConfig) => {
    if (snapshot?.selected.id === chain.id) {
      setFeedback({
        tone: "error",
        text: "Choose another wallet network before deleting this one.",
      });
      return;
    }
    setDeleteCandidate(chain);
  };

  const confirmRemove = () => {
    if (!deleteCandidate || mutationInFlight.current) return;
    const chain = deleteCandidate;
    setDeleteCandidate(undefined);
    void runMutation(chain.id, "delete", () =>
      deleteCustomChain(database, nativeAuthorityCoordinator, chain.id),
    );
  };

  const leaveNetworks = () => {
    if (router.canGoBack()) router.back();
    else router.replace("/control");
  };

  const renderChain = (chain: EvmChainConfig) => {
    const selected = snapshot?.selected.id === chain.id;
    const chainBusy = busy?.id === chain.id;
    const mutationBusy = busy !== undefined;
    const name = displayNameFor(chain);
    const canSelectHome = !selected && chain.enabled;
    const canDelete = chain.source === "custom" && !selected;
    const hasSecondaryActions = canSelectHome || canDelete;
    const health = healthByChain.get(chain.id);
    const healthLabel = health
      ? health.state === "degraded"
        ? "Recent check: one endpoint failed"
        : health.state === "active"
          ? "Recent check: endpoint responded"
          : health.state === "standby"
            ? "Recent check: standby endpoint"
            : health.state === "unavailable"
              ? "Recent check: no endpoint responded"
              : "Recent check in progress"
      : "Not checked on this device";

    return (
      <View key={chain.id} style={styles.chain}>
        <View
          style={[styles.chainPrimary, largeText && styles.chainPrimaryLarge]}
        >
          <Pressable
            accessibilityHint="Edit RPC endpoints"
            accessibilityLabel={`${name}${selected ? ", Home network" : ""}, Chain ID ${chain.id.slice("eip155:".length)}`}
            accessibilityRole="button"
            disabled={mutationBusy}
            onPress={() =>
              navigateOnce({
                pathname: "/networks/[chainId]",
                params: { chainId: chain.id },
              })
            }
            style={({ pressed }) => [
              styles.chainIdentity,
              pressed && styles.pressed,
            ]}
          >
            <NetworkMark chainId={chain.id} size={28} testnet={chain.testnet} />
            <View style={styles.identity}>
              <Text style={styles.name}>{name}</Text>
              <Text style={styles.id}>
                Chain ID {chain.id.slice("eip155:".length)}
              </Text>
              <Text style={styles.source}>
                {chain.source === "custom"
                  ? "Custom network"
                  : "Built into Wren"}
              </Text>
              {selected ? (
                <Text
                  accessibilityLabel="Home network"
                  style={styles.homeNetwork}
                >
                  Home network
                </Text>
              ) : null}
              {healthLabel ? (
                <Text accessibilityLabel={healthLabel} style={styles.health}>
                  {`● ${healthLabel}`}
                </Text>
              ) : null}
            </View>
          </Pressable>
          <WrenSwitch
            accessibilityHint={
              selected
                ? "Set another Home network before disabling this one"
                : chain.enabled
                  ? "Reviews the app disconnection before disabling"
                  : "Makes this network available in Wren"
            }
            checked={chain.enabled}
            compact
            controlRef={(node) => {
              if (node) disableLauncherRefs.current.set(chain.id, node);
              else disableLauncherRefs.current.delete(chain.id);
            }}
            disabled={mutationBusy || selected}
            label={`${chain.enabled ? "Disable" : "Enable"} ${name}${chainBusy && busy?.action === "toggle" ? ", saving" : ""}`}
            onCheckedChange={() => toggle(chain)}
          />
        </View>
        {hasSecondaryActions ? (
          <View
            style={[
              styles.secondaryActions,
              largeText && styles.secondaryActionsLarge,
            ]}
          >
            {canSelectHome ? (
              <Pressable
                accessibilityLabel={`Set ${name} as Home network${chainBusy && busy?.action === "select" ? ", saving" : ""}`}
                accessibilityRole="button"
                accessibilityState={{
                  busy: chainBusy && busy?.action === "select",
                  disabled: mutationBusy,
                }}
                disabled={mutationBusy}
                onPress={() => selectHome(chain)}
                style={({ pressed }) => [
                  styles.inlineAction,
                  pressed && styles.pressed,
                  mutationBusy && styles.disabled,
                ]}
              >
                <Text style={styles.inlineActionText}>
                  {chainBusy && busy?.action === "select"
                    ? "Setting Home…"
                    : "Set as Home"}
                </Text>
              </Pressable>
            ) : null}
            {canDelete ? (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{
                  busy: chainBusy && busy?.action === "delete",
                  disabled: mutationBusy,
                }}
                disabled={mutationBusy}
                onPress={() => {
                  deleteLauncherRef.current =
                    deleteLauncherRefs.current.get(chain.id) ?? null;
                  remove(chain);
                }}
                ref={(node) => {
                  if (node) deleteLauncherRefs.current.set(chain.id, node);
                  else deleteLauncherRefs.current.delete(chain.id);
                }}
                style={({ pressed }) => [
                  styles.inlineAction,
                  pressed && styles.pressed,
                  mutationBusy && styles.disabled,
                ]}
              >
                <Text style={styles.deleteActionText}>
                  {chainBusy && busy?.action === "delete"
                    ? "Deleting…"
                    : "Delete"}
                </Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}
      </View>
    );
  };

  return (
    <>
      <WrenScreen
        backLabel="Control"
        onBack={leaveNetworks}
        subtitle="Choose which networks are available in Wren."
        title="Networks"
      >
        {snapshot && feedback ? (
          <WrenNotice
            message={feedback.text}
            title={
              feedback.tone === "error"
                ? "Network did not change"
                : "Network updated"
            }
            tone={feedback.tone === "error" ? "danger" : "success"}
          />
        ) : null}
        {!snapshot && (loadError || loadingVisible) ? (
          <WrenStateView
            {...(loadError
              ? { actionLabel: "Try again", onAction: () => void retry() }
              : {})}
            icon="network"
            kind={loadError ? "error" : "loading"}
            message={
              loadError ??
              "Loading the validated network registry on this device…"
            }
            title={loadError ? "Networks unavailable" : "Loading networks…"}
          />
        ) : (
          <View style={styles.registry}>
            <View style={styles.networkGroup}>{mainnets.map(renderChain)}</View>
            {testnets.length > 0 ? (
              <View style={styles.testnetSection}>
                <Text style={styles.sectionLabel}>Testnets</Text>
                <View style={styles.networkGroup}>
                  {testnets.map(renderChain)}
                </View>
              </View>
            ) : null}
            <WrenButton
              disabled={busy !== undefined}
              label="Add custom network"
              onPress={() => void navigateOnce("/networks/add")}
              style={styles.addNetwork}
              variant="secondary"
            />
          </View>
        )}
      </WrenScreen>
      <WrenReviewOverlay
        confirmLabel="Disable network"
        consequence="Apps using this network will disconnect. Re-enabling the network later does not reconnect them."
        kind="destructive"
        onCancel={() => setDisableCandidate(undefined)}
        onConfirm={confirmDisable}
        restoreFocusRef={disableLauncherRef}
        title={`Disable ${disableCandidate ? displayNameFor(disableCandidate) : "network"}?`}
        visible={disableCandidate !== undefined}
      >
        <WrenNotice
          message="Your accounts and on-chain assets are not changed. Set another Home network first if this is your current Home network."
          title="Local access only"
        />
      </WrenReviewOverlay>
      <WrenReviewOverlay
        confirmLabel="Delete network"
        consequence="This permanently removes the custom network, its configured RPC endpoints, and locally added token definitions for this chain from this device. Apps using the network will disconnect."
        kind="destructive"
        onCancel={() => setDeleteCandidate(undefined)}
        onConfirm={confirmRemove}
        restoreFocusRef={deleteLauncherRef}
        title={`Delete ${deleteCandidate ? displayNameFor(deleteCandidate) : "network"}?`}
        visible={deleteCandidate !== undefined}
      >
        <WrenNotice
          message="Your on-chain accounts, assets, and transactions are not changed. You can add the network and token definitions again later."
          title="On-chain assets are not affected"
        />
      </WrenReviewOverlay>
    </>
  );
}

const styles = StyleSheet.create({
  registry: { gap: wrenSpace[5] },
  networkGroup: { gap: wrenSpace[2] },
  testnetSection: { gap: wrenSpace[2] },
  sectionLabel: { ...wrenTextStyles.small, color: wrenColors.textTertiary },
  chain: { minWidth: 0 },
  chainPrimary: {
    alignItems: "center",
    flexDirection: "row",
    gap: wrenSpace[2],
    minHeight: 64,
    paddingVertical: wrenSpace[1],
  },
  chainPrimaryLarge: { alignItems: "stretch", flexDirection: "column" },
  chainIdentity: {
    alignItems: "center",
    flex: 1,
    flexDirection: "row",
    gap: wrenSpace[3],
    minWidth: 0,
  },
  identity: { flex: 1, gap: wrenSpace[1] },
  name: wrenTextStyles.body,
  id: { ...wrenTextStyles.mono, color: wrenColors.textMuted },
  source: { ...wrenTextStyles.caption, color: wrenColors.textMuted },
  homeNetwork: { ...wrenTextStyles.small, color: wrenColors.gold },
  health: { ...wrenTextStyles.small, color: wrenColors.textSecondary },
  secondaryActions: {
    flexDirection: "row",
    gap: wrenSpace[2],
    paddingTop: wrenSpace[1],
  },
  secondaryActionsLarge: { flexDirection: "column" },
  inlineAction: {
    alignItems: "center",
    borderColor: wrenColors.borderSubtle,
    borderWidth: 1,
    flex: 1,
    justifyContent: "center",
    minHeight: 48,
    paddingHorizontal: wrenSpace[2],
  },
  inlineActionText: { ...wrenTextStyles.small, color: wrenColors.gold },
  deleteActionText: { ...wrenTextStyles.small, color: wrenColors.danger },
  addNetwork: { marginTop: wrenSpace[1], minHeight: 48 },
  pressed: { opacity: 0.7 },
  disabled: { opacity: 0.46 },
});
