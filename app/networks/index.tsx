import { useFocusEffect, useRouter } from "expo-router";
import { useSQLiteContext } from "expo-sqlite";
import { useCallback, useMemo, useRef, useState } from "react";
import { Alert, Pressable, StyleSheet, Text, View } from "react-native";

import {
  deleteCustomChain,
  readChainRegistry,
  selectHomeChain,
  setChainEnabled,
  subscribeToChainRegistry,
  type ChainRegistrySnapshot,
} from "../../src/application/chainRegistry";
import { nativeAuthorityCoordinator } from "../../src/application/nativeSecretAccounts";
import { WrenButton } from "../../src/components/WrenButton";
import { WrenScreen } from "../../src/components/WrenScreen";
import { WrenStateView } from "../../src/components/WrenStateView";
import { NetworkMark } from "../../src/components/networks/NetworkMark";
import { wrenColors, wrenSpace, wrenTextStyles } from "../../src/design/wren";
import type { EvmChainConfig } from "../../src/domain/chain";

const displayNameFor = (chain: EvmChainConfig) =>
  chain.id === "eip155:1" ? "Ethereum" : chain.name;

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
  const [snapshot, setSnapshot] = useState<ChainRegistrySnapshot>();
  const [busy, setBusy] =
    useState<
      Readonly<{ id: string; action: "select" | "toggle" | "delete" }>
    >();
  const [loadError, setLoadError] = useState<string>();
  const [retrying, setRetrying] = useState(false);
  const [feedback, setFeedback] =
    useState<Readonly<{ tone: "error" | "status"; text: string }>>();
  const mutationInFlight = useRef(false);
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
      setLoadError("Networks could not be loaded.");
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
        if (active) await refresh();
      };
      void reload();
      const unsubscribe = subscribeToChainRegistry(() => void reload());
      return () => {
        active = false;
        refreshGeneration.current += 1;
        unsubscribe();
      };
    }, [refresh]),
  );

  const runMutation = async (
    id: string,
    action: "select" | "toggle" | "delete",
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
        text: "Wren could not finish that network change. Check the current state before retrying.",
      });
    } finally {
      mutationInFlight.current = false;
      setBusy(undefined);
    }
  };

  const chooseHome = (chain: EvmChainConfig) =>
    runMutation(chain.id, "select", () =>
      selectHomeChain(database, nativeAuthorityCoordinator, chain.id),
    );

  const toggle = (chain: EvmChainConfig) => {
    if (!chain.enabled) {
      void runMutation(chain.id, "toggle", () =>
        setChainEnabled(database, nativeAuthorityCoordinator, chain.id, true),
      );
      return;
    }
    if (snapshot?.selected.id === chain.id) {
      setFeedback({
        tone: "error",
        text: "Choose another Home network before turning this one off.",
      });
      return;
    }
    Alert.alert(
      `Turn off ${displayNameFor(chain)}?`,
      "Apps using this network will disconnect. You can reconnect later.",
      [
        { text: "Keep on", style: "cancel" },
        {
          text: "Turn off and disconnect",
          style: "destructive",
          onPress: () =>
            void runMutation(chain.id, "toggle", () =>
              setChainEnabled(
                database,
                nativeAuthorityCoordinator,
                chain.id,
                false,
              ),
            ),
        },
      ],
    );
  };

  const remove = (chain: EvmChainConfig) => {
    if (snapshot?.selected.id === chain.id) {
      setFeedback({
        tone: "error",
        text: "Choose another Home network before deleting this one.",
      });
      return;
    }
    Alert.alert(
      `Delete ${displayNameFor(chain)}?`,
      "This removes its public network and RPC settings. Apps using it will disconnect.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete",
          style: "destructive",
          onPress: () =>
            void runMutation(chain.id, "delete", () =>
              deleteCustomChain(database, nativeAuthorityCoordinator, chain.id),
            ),
        },
      ],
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
    const hasSecondaryActions =
      (chain.enabled && !selected) || (chain.source === "custom" && !selected);

    return (
      <View key={chain.id} style={styles.chain}>
        <View style={styles.chainPrimary}>
          <View style={styles.chainIdentity}>
            <NetworkMark chainId={chain.id} size={28} testnet={chain.testnet} />
            <View style={styles.identity}>
              <Text style={styles.name}>{name}</Text>
              <Text style={styles.id}>
                Chain ID {chain.id.slice("eip155:".length)}
                {selected ? " · Home" : ""}
              </Text>
            </View>
          </View>
          <Pressable
            accessibilityLabel={
              selected
                ? `${name} is Home and enabled`
                : `${chain.enabled ? "Disable" : "Enable"} ${name}${chainBusy && busy?.action === "toggle" ? ", saving" : ""}`
            }
            accessibilityRole="switch"
            accessibilityState={{
              busy: chainBusy && busy?.action === "toggle",
              checked: chain.enabled,
              disabled: selected || mutationBusy,
            }}
            disabled={selected || mutationBusy}
            onPress={() => toggle(chain)}
            style={({ pressed }) => [
              styles.switchControl,
              pressed && styles.pressed,
              mutationBusy && !selected && styles.disabled,
            ]}
          >
            <View
              style={[
                styles.switchTrack,
                chain.enabled && styles.switchTrackEnabled,
              ]}
            >
              <View
                style={[
                  styles.switchThumb,
                  chain.enabled && styles.switchThumbEnabled,
                ]}
              />
            </View>
          </Pressable>
        </View>
        {hasSecondaryActions ? (
          <View style={styles.secondaryActions}>
            {chain.enabled && !selected ? (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{
                  busy: chainBusy && busy?.action === "select",
                  disabled: mutationBusy,
                }}
                disabled={mutationBusy}
                onPress={() => void chooseHome(chain)}
                style={({ pressed }) => [
                  styles.inlineAction,
                  pressed && styles.pressed,
                  mutationBusy && styles.disabled,
                ]}
              >
                <Text style={styles.inlineActionText}>
                  {chainBusy && busy?.action === "select"
                    ? "Selecting…"
                    : "Set Home"}
                </Text>
              </Pressable>
            ) : null}
            {chain.source === "custom" && !selected ? (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{
                  busy: chainBusy && busy?.action === "delete",
                  disabled: mutationBusy,
                }}
                disabled={mutationBusy}
                onPress={() => remove(chain)}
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
    <WrenScreen
      backLabel="Control"
      onBack={leaveNetworks}
      subtitle="Choose Home and networks for connected apps."
      title="Networks"
    >
      {snapshot && feedback ? (
        <Text
          accessibilityLiveRegion="polite"
          accessibilityRole={feedback.tone === "error" ? "alert" : undefined}
          style={[
            styles.message,
            feedback.tone === "error" && styles.messageError,
          ]}
        >
          {feedback.text}
        </Text>
      ) : null}
      {!snapshot ? (
        <WrenStateView
          {...(loadError
            ? { actionLabel: "Try again", onAction: () => void retry() }
            : {})}
          icon="network"
          kind={loadError ? "error" : "loading"}
          message={
            loadError ??
            "Reading the validated network registry on this device."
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
            onPress={() => router.push("/networks/add")}
            style={styles.addNetwork}
            variant="secondary"
          />
        </View>
      )}
    </WrenScreen>
  );
}

const styles = StyleSheet.create({
  message: { ...wrenTextStyles.small, color: wrenColors.success },
  messageError: { color: wrenColors.danger },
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
  secondaryActions: {
    alignItems: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "flex-end",
    minHeight: 48,
    paddingLeft: 36,
  },
  inlineAction: {
    alignItems: "center",
    justifyContent: "center",
    minHeight: 48,
    paddingHorizontal: wrenSpace[2],
  },
  inlineActionText: { ...wrenTextStyles.small, color: wrenColors.gold },
  deleteActionText: { ...wrenTextStyles.small, color: wrenColors.danger },
  switchControl: {
    alignItems: "center",
    justifyContent: "center",
    minHeight: 48,
    minWidth: 48,
  },
  switchTrack: {
    backgroundColor: wrenColors.subtle,
    borderColor: wrenColors.borderStrong,
    borderRadius: 3,
    borderWidth: 1,
    height: 24,
    justifyContent: "center",
    paddingHorizontal: 4,
    width: 44,
  },
  switchTrackEnabled: {
    backgroundColor: wrenColors.mossSoft,
    borderColor: wrenColors.moss,
  },
  switchThumb: {
    backgroundColor: wrenColors.textMuted,
    borderRadius: 2,
    height: 16,
    width: 16,
  },
  switchThumbEnabled: {
    alignSelf: "flex-end",
    backgroundColor: wrenColors.moss,
  },
  addNetwork: { marginTop: wrenSpace[1], minHeight: 48 },
  pressed: { opacity: 0.7 },
  disabled: { opacity: 0.46 },
});
