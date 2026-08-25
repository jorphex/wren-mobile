import { useRouter } from "expo-router";
import { useSQLiteContext } from "expo-sqlite";
import {
  useCallback,
  useMemo,
  useRef,
  useState,
  type ComponentRef,
} from "react";
import {
  AccessibilityInfo,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";

import {
  deleteCustomChain,
  peekChainRegistryPresentationSnapshot,
  readChainRegistry,
  setChainEnabled,
  subscribeToChainRegistry,
  type ChainRegistrySnapshot,
} from "../../src/application/chainRegistry";
import { nativeAuthorityCoordinator } from "../../src/application/nativeSecretAccounts";
import { WrenButton } from "../../src/components/WrenButton";
import { WrenIcon } from "../../src/components/WrenIcon";
import { WrenNotice } from "../../src/components/WrenNotice";
import { WrenReviewOverlay } from "../../src/components/WrenReviewOverlay";
import { WrenScreen } from "../../src/components/WrenScreen";
import { WrenStateView } from "../../src/components/WrenStateView";
import { WrenSwitch } from "../../src/components/WrenSwitch";
import {
  WrenFilmFrame,
  WrenSunkenWell,
} from "../../src/components/WrenSurface";
import { useSingleNavigation } from "../../src/components/useSingleNavigation";
import { useWrenFocusEffect } from "../../src/components/useWrenFocusEffect";
import { NetworkMark } from "../../src/components/networks/NetworkMark";
import {
  useWrenLargeTextLayout,
  wrenColors,
  wrenSpace,
  wrenTextStyles,
} from "../../src/design/wren";
import { networkPresentationName } from "../../src/design/networkPresentation";
import type { EvmChainConfig } from "../../src/domain/chain";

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
    useState<Readonly<{ id: string; action: "toggle" | "delete" }>>();
  const [loadError, setLoadError] = useState<string>();
  const [loadingVisible, setLoadingVisible] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [feedback, setFeedback] =
    useState<Readonly<{ tone: "error" | "status"; text: string }>>();
  const [deleteCandidate, setDeleteCandidate] = useState<EvmChainConfig>();
  const [deleteSucceeded, setDeleteSucceeded] = useState(false);
  const mutationInFlight = useRef(false);
  const deleteLauncherRef = useRef<ComponentRef<typeof Pressable>>(null);
  const addNetworkRef = useRef<ComponentRef<typeof WrenButton>>(null);
  const deleteLauncherRefs = useRef(
    new Map<string, ComponentRef<typeof Pressable>>(),
  );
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

  useWrenFocusEffect(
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
    action: "toggle" | "delete",
    operation: () => Promise<void>,
    successMessage?: string,
  ): Promise<boolean> => {
    if (mutationInFlight.current) return false;
    mutationInFlight.current = true;
    setBusy({ id, action });
    setFeedback(undefined);
    try {
      await operation();
      const reloaded = await refresh();
      if (reloaded && successMessage)
        setFeedback({ tone: "status", text: successMessage });
      return Boolean(reloaded);
    } catch {
      await refresh();
      setFeedback({
        tone: "error",
        text: "Could not finish that network change. Check the current state before trying again.",
      });
      return false;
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

  const remove = (chain: EvmChainConfig) => {
    if (snapshot?.selected.id === chain.id) {
      setFeedback({
        tone: "error",
        text: "Choose another wallet network before deleting this one.",
      });
      return;
    }
    setDeleteSucceeded(false);
    setDeleteCandidate(chain);
  };

  const confirmRemove = async () => {
    if (!deleteCandidate || mutationInFlight.current) return;
    const chain = deleteCandidate;
    const deleted = await runMutation(
      chain.id,
      "delete",
      () => deleteCustomChain(database, nativeAuthorityCoordinator, chain.id),
      `${displayNameFor(chain)} was deleted.`,
    );
    if (deleted) {
      setDeleteSucceeded(true);
      AccessibilityInfo.announceForAccessibility(
        `${displayNameFor(chain)} was deleted.`,
      );
    }
    setDeleteCandidate(undefined);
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
    const canDelete = chain.source === "custom" && !selected;
    const hasSecondaryActions = canDelete;
    return (
      <View key={chain.id} style={styles.chain}>
        <View
          style={[styles.chainPrimary, largeText && styles.chainPrimaryLarge]}
        >
          <NetworkIdentityButton
            chain={chain}
            disabled={mutationBusy}
            name={name}
            onPress={() =>
              navigateOnce({
                pathname: "/networks/[chainId]",
                params: { chainId: chain.id },
              })
            }
          />
          <WrenSwitch
            accessibilityHint={
              chain.enabled
                ? "Makes this network unavailable and disconnects apps using it"
                : "Makes this network available in Wren"
            }
            checked={chain.enabled}
            compact
            disabled={mutationBusy}
            label={`${chain.enabled ? "Disable" : "Enable"} ${name}${chainBusy && busy?.action === "toggle" ? ", saving" : ""}`}
            onCheckedChange={() => commitToggle(chain)}
          />
        </View>
        {hasSecondaryActions ? (
          <View
            style={[
              styles.secondaryActions,
              largeText && styles.secondaryActionsLarge,
            ]}
          >
            {canDelete ? (
              <WrenButton
                busy={chainBusy && busy?.action === "delete"}
                busyLabel="Deleting…"
                disabled={mutationBusy}
                label="Delete"
                onPress={() => {
                  deleteLauncherRef.current =
                    deleteLauncherRefs.current.get(chain.id) ?? null;
                  remove(chain);
                }}
                ref={(node) => {
                  if (node) deleteLauncherRefs.current.set(chain.id, node);
                  else deleteLauncherRefs.current.delete(chain.id);
                }}
                style={styles.secondaryAction}
                variant="danger"
              />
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
            <WrenFilmFrame seed={2}>
              <WrenSunkenWell>
                {mainnets.map((chain, index) => (
                  <View
                    key={chain.id}
                    style={index > 0 ? styles.chainSpaced : undefined}
                  >
                    {renderChain(chain)}
                  </View>
                ))}
              </WrenSunkenWell>
            </WrenFilmFrame>
            {testnets.length > 0 ? (
              <View style={styles.testnetSection}>
                <Text style={styles.sectionLabel}>Testnets</Text>
                <WrenFilmFrame seed={4}>
                  <WrenSunkenWell>
                    {testnets.map((chain, index) => (
                      <View
                        key={chain.id}
                        style={index > 0 ? styles.chainSpaced : undefined}
                      >
                        {renderChain(chain)}
                      </View>
                    ))}
                  </WrenSunkenWell>
                </WrenFilmFrame>
              </View>
            ) : null}
            <WrenButton
              disabled={busy !== undefined}
              label="Add custom network"
              onPress={() => void navigateOnce("/networks/add")}
              ref={addNetworkRef}
              style={styles.addNetwork}
              variant="secondary"
            />
          </View>
        )}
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
      </WrenScreen>
      <WrenReviewOverlay
        confirmLabel="Delete network"
        consequence="This permanently removes the custom network, its configured RPC endpoints, and locally added token definitions for this chain from this device. Apps using the network will disconnect."
        kind="destructive"
        {...(deleteSucceeded ? { dismissRestoreFocusRef: addNetworkRef } : {})}
        onCancel={() => setDeleteCandidate(undefined)}
        onConfirm={() => void confirmRemove()}
        pending={busy?.action === "delete"}
        pendingLabel="Deleting…"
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

function NetworkIdentityButton({
  chain,
  disabled,
  name,
  onPress,
}: Readonly<{
  chain: EvmChainConfig;
  disabled: boolean;
  name: string;
  onPress: () => void;
}>) {
  return (
    <Pressable
      accessibilityHint="Edit RPC endpoints"
      accessibilityLabel={`${name}, Chain ID ${chain.id.slice("eip155:".length)}`}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.chainIdentity, pressed && styles.pressed]}
    >
      <NetworkMark chainId={chain.id} size={28} testnet={chain.testnet} />
      <View style={styles.identity}>
        <Text style={styles.name}>{name}</Text>
        <Text style={styles.id}>
          Chain ID {chain.id.slice("eip155:".length)}
          {chain.source === "custom" ? " · Custom" : ""}
        </Text>
      </View>
      <View accessibilityElementsHidden style={styles.editAffordance}>
        <WrenIcon color={wrenColors.textMuted} name="chevron-right" size={18} />
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  registry: { gap: wrenSpace[5] },
  chainSpaced: { marginTop: wrenSpace[1] },
  testnetSection: { gap: wrenSpace[2] },
  sectionLabel: { ...wrenTextStyles.small, color: wrenColors.textTertiary },
  chain: {
    minWidth: 0,
    paddingHorizontal: wrenSpace[2],
  },
  chainPrimary: {
    alignItems: "center",
    flexDirection: "row",
    gap: wrenSpace[2],
    minHeight: 56,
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
  editAffordance: {
    alignItems: "center",
    flexDirection: "row",
    gap: wrenSpace[1],
  },
  name: wrenTextStyles.body,
  id: { ...wrenTextStyles.mono, color: wrenColors.textMuted },
  secondaryActions: {
    flexDirection: "row",
    gap: wrenSpace[2],
    paddingTop: wrenSpace[1],
  },
  secondaryActionsLarge: { flexDirection: "column" },
  secondaryAction: { flex: 1 },
  addNetwork: { marginTop: wrenSpace[1], minHeight: 48 },
  pressed: { opacity: 0.7 },
  disabled: { opacity: 0.46 },
});
