import {
  useFocusEffect,
  useLocalSearchParams,
  useNavigation,
  useRouter,
} from "expo-router";
import { useSQLiteContext } from "expo-sqlite";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentRef,
} from "react";
import {
  AppState,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";

import {
  computeRpcConfigFingerprint,
  RpcAdapterError,
} from "../../src/adapters/rpc/router";
import {
  buildEndpointEditedChain,
  MAX_CHAIN_ENDPOINTS,
  moveRpcEndpoint,
  nextRpcEndpointId,
} from "../../src/application/chainEndpointEditor";
import {
  createDeferredChainRegistryNotification,
  readChainRegistry,
  verifyAndSaveChainEndpoints,
} from "../../src/application/chainRegistry";
import { nativeAuthorityCoordinator } from "../../src/application/nativeSecretAccounts";
import { WrenButton } from "../../src/components/WrenButton";
import { WrenActionShelf } from "../../src/components/WrenActionShelf";
import { WrenIcon, type WrenIconName } from "../../src/components/WrenIcon";
import { WrenInput } from "../../src/components/WrenInput";
import { WrenNotice } from "../../src/components/WrenNotice";
import { WrenReviewOverlay } from "../../src/components/WrenReviewOverlay";
import { WrenScreen } from "../../src/components/WrenScreen";
import { WrenStateView } from "../../src/components/WrenStateView";
import { WrenSwitch } from "../../src/components/WrenSwitch";
import {
  WrenFilmFrame,
  WrenSunkenWell,
} from "../../src/components/WrenSurface";
import {
  wrenColors,
  wrenMotion,
  wrenSpace,
  wrenTextStyles,
} from "../../src/design/wren";
import { networkPresentationName } from "../../src/design/networkPresentation";
import {
  MAX_RPC_ENDPOINT_URL_LENGTH,
  type EvmChainConfig,
  type EvmRpcEndpoint,
} from "../../src/domain/chain";
import {
  readRpcHealthEvidence,
  subscribeToRpcHealthEvidence,
} from "../../src/domain/rpcHealthEvidence";

export default function NetworkEndpointEditorScreen() {
  const params = useLocalSearchParams<{ chainId?: string | string[] }>();
  const chainId =
    typeof params.chainId === "string" ? params.chainId : undefined;
  const database = useSQLiteContext();
  const navigation = useNavigation();
  const router = useRouter();
  const [original, setOriginal] = useState<EvmChainConfig>();
  const originalRef = useRef<EvmChainConfig | undefined>(undefined);
  const [endpoints, setEndpoints] = useState<readonly EvmRpcEndpoint[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string>();
  const mounted = useRef(false);
  const generation = useRef(0);
  const probe = useRef<AbortController | undefined>(undefined);
  const allowRemoval = useRef(false);
  const pendingRemoval = useRef<
    Parameters<typeof navigation.dispatch>[0] | undefined
  >(undefined);
  const editorFocusRef = useRef<ComponentRef<typeof Text>>(null);
  const endpointInputRefs = useRef(new Map<string, TextInput>());
  const registryNotification = useMemo(
    () => createDeferredChainRegistryNotification(),
    [],
  );
  const [discardVisible, setDiscardVisible] = useState(false);
  const [healthClock, setHealthClock] = useState(() => ({ nowMs: Date.now() }));
  useEffect(
    () =>
      subscribeToRpcHealthEvidence(() => setHealthClock({ nowMs: Date.now() })),
    [],
  );

  const load = useCallback(async () => {
    const request = ++generation.current;
    if (!originalRef.current) setLoading(true);
    setMessage(undefined);
    try {
      const chain = (await readChainRegistry(database)).chains.find(
        ({ id }) => id === chainId,
      );
      if (!chain) throw new Error("missing network");
      if (mounted.current && generation.current === request) {
        originalRef.current = chain;
        setOriginal(chain);
        setEndpoints(chain.rpcEndpoints);
      }
    } catch {
      if (mounted.current && generation.current === request) {
        originalRef.current = undefined;
        setOriginal(undefined);
        setMessage("This network could not be loaded.");
      }
    } finally {
      if (mounted.current && generation.current === request) setLoading(false);
    }
  }, [chainId, database]);

  useFocusEffect(
    useCallback(() => {
      mounted.current = true;
      void load();
      return () => {
        mounted.current = false;
        generation.current += 1;
        probe.current?.abort();
        pendingRemoval.current = undefined;
        setDiscardVisible(false);
      };
    }, [load]),
  );
  useEffect(() => () => probe.current?.abort(), []);
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (nextState) => {
      if (nextState !== "active") probe.current?.abort();
    });
    return () => subscription.remove();
  }, []);

  const leave = () => {
    if (router.canGoBack()) router.back();
    else router.replace("/networks");
  };
  const publishRegistryAfterNavigation = () => {
    setTimeout(() => {
      requestIdleCallback(registryNotification.flush, {
        timeout: wrenMotion.slow,
      });
    }, wrenMotion.page);
  };
  const name = original
    ? networkPresentationName(original.id, original.name)
    : "Network";
  const dirty = useMemo(
    () =>
      Boolean(
        original &&
        (original.rpcEndpoints.length !== endpoints.length ||
          original.rpcEndpoints.some((endpoint, index) => {
            const candidate = endpoints[index];
            return (
              candidate?.id !== endpoint.id ||
              candidate.url !== endpoint.url ||
              candidate.enabled !== endpoint.enabled
            );
          })),
      ),
    [endpoints, original],
  );
  useEffect(
    () =>
      navigation.addListener("beforeRemove", (event) => {
        if (!dirty || saving || allowRemoval.current) return;
        event.preventDefault();
        if (discardVisible) return;
        pendingRemoval.current = event.data.action;
        setDiscardVisible(true);
      }),
    [dirty, discardVisible, navigation, saving],
  );
  const keepEditing = () => {
    pendingRemoval.current = undefined;
    setDiscardVisible(false);
  };
  const discardChanges = () => {
    const action = pendingRemoval.current;
    if (!action) return;
    allowRemoval.current = true;
    pendingRemoval.current = undefined;
    setDiscardVisible(false);
    navigation.dispatch(action);
  };
  const savedHealth = useMemo(
    () =>
      original
        ? readRpcHealthEvidence(
            original.id,
            computeRpcConfigFingerprint({
              chainId: original.id,
              endpoints: original.rpcEndpoints,
            }),
            original.rpcEndpoints
              .filter(({ enabled }) => enabled)
              .map(({ id }) => id),
            healthClock.nowMs,
          )
        : undefined,
    [healthClock, original],
  );
  useEffect(() => {
    if (!savedHealth) return;
    const task = setTimeout(
      () => setHealthClock({ nowMs: Date.now() }),
      Math.max(0, savedHealth.expiresAtMs - Date.now() + 1),
    );
    return () => clearTimeout(task);
  }, [savedHealth]);

  const save = async () => {
    if (!original || saving || !dirty) return;
    setSaving(true);
    setMessage(undefined);
    try {
      const edited = buildEndpointEditedChain(original, endpoints);
      const controller = new AbortController();
      probe.current = controller;
      await verifyAndSaveChainEndpoints(
        database,
        nativeAuthorityCoordinator,
        original,
        edited,
        controller.signal,
        registryNotification.defer,
      );
      publishRegistryAfterNavigation();
      if (mounted.current) {
        allowRemoval.current = true;
        leave();
      }
    } catch (error) {
      if (probe.current?.signal.aborted) return;
      if (mounted.current) {
        setMessage(
          error instanceof RpcAdapterError && error.code === "unavailable"
            ? "Every enabled endpoint must respond over HTTPS and report this exact chain ID."
            : error instanceof Error && error.message.includes("enabled")
              ? error.message
              : "These RPC changes could not be saved. Reopen this network and try again.",
        );
      }
    } finally {
      probe.current = undefined;
      if (mounted.current) setSaving(false);
    }
  };

  return (
    <>
      <WrenScreen
        actionShelf={
          !loading && original ? (
            <WrenActionShelf>
              <WrenButton
                busy={saving}
                busyLabel="Verifying endpoints…"
                disabled={!dirty}
                label="Verify and save"
                onPress={() => void save()}
              />
            </WrenActionShelf>
          ) : undefined
        }
        backDisabled={saving}
        backLabel="Networks"
        onBack={leave}
        title={name}
      >
        {loading ? (
          <WrenStateView
            kind="loading"
            message="Reading saved RPC endpoints."
            title="Loading network…"
          />
        ) : !original ? (
          <WrenStateView
            actionLabel="Try again"
            kind="error"
            message={message ?? "This network is unavailable."}
            onAction={() => void load()}
            title="Network unavailable"
          />
        ) : (
          <View style={styles.content}>
            <View>
              <Text
                accessibilityRole="header"
                ref={editorFocusRef}
                style={styles.heading}
              >
                RPC endpoints
              </Text>
              <Text style={styles.help}>
                Wren tries enabled endpoints in this order and falls back when
                one is unavailable.
              </Text>
            </View>
            {endpoints.map((endpoint, index) => {
              const endpointStatus = !endpoint.enabled
                ? "disabled"
                : !dirty
                  ? savedHealth?.endpointHealth.find(
                      (candidate) => candidate.id === endpoint.id,
                    )?.status
                  : undefined;
              const endpointHealth =
                endpointStatus === "active"
                  ? "Connected"
                  : endpointStatus === "standby"
                    ? "Standby"
                    : endpointStatus === "failed"
                      ? "Can't connect"
                      : endpointStatus === "wrong-network"
                        ? "Wrong network"
                        : endpointStatus === "disabled"
                          ? "Off"
                          : undefined;
              return (
                <WrenFilmFrame key={endpoint.id} seed={31 + index * 17}>
                  <WrenSunkenWell style={styles.endpointCard}>
                    <View style={styles.endpointHeading}>
                      <Text style={styles.endpointNumber}>
                        Endpoint {index + 1}
                      </Text>
                      <View style={styles.endpointActions}>
                        <SmallAction
                          accessibilityLabel={`Move endpoint ${index + 1} up`}
                          disabled={saving || index === 0}
                          icon="chevron-up"
                          onPress={() =>
                            setEndpoints((current) =>
                              moveRpcEndpoint(current, index, -1),
                            )
                          }
                        />
                        <SmallAction
                          accessibilityLabel={`Move endpoint ${index + 1} down`}
                          disabled={saving || index === endpoints.length - 1}
                          icon="chevron-down"
                          onPress={() =>
                            setEndpoints((current) =>
                              moveRpcEndpoint(current, index, 1),
                            )
                          }
                        />
                        <SmallAction
                          accessibilityLabel={`Remove endpoint ${index + 1}`}
                          danger
                          disabled={saving || endpoints.length === 1}
                          icon="failed"
                          onPress={() => {
                            const focusId =
                              endpoints[index + 1]?.id ??
                              endpoints[index - 1]?.id;
                            setEndpoints((current) =>
                              current.filter(({ id }) => id !== endpoint.id),
                            );
                            if (focusId) {
                              requestAnimationFrame(() =>
                                endpointInputRefs.current.get(focusId)?.focus(),
                              );
                            }
                          }}
                        />
                        <WrenSwitch
                          checked={endpoint.enabled}
                          compact
                          disabled={saving}
                          label={`${endpoint.enabled ? "Disable" : "Enable"} RPC endpoint ${index + 1}`}
                          onCheckedChange={() =>
                            setEndpoints((current) =>
                              current.map((candidate) =>
                                candidate.id === endpoint.id
                                  ? {
                                      ...candidate,
                                      enabled: !candidate.enabled,
                                    }
                                  : candidate,
                              ),
                            )
                          }
                        />
                      </View>
                    </View>
                    <WrenInput
                      autoCapitalize="none"
                      autoCorrect={false}
                      editable={!saving}
                      keyboardType="url"
                      label={`RPC URL ${index + 1}`}
                      maxLength={MAX_RPC_ENDPOINT_URL_LENGTH}
                      onChangeText={(url) => {
                        setMessage(undefined);
                        setEndpoints((current) =>
                          current.map((candidate) =>
                            candidate.id === endpoint.id
                              ? { ...candidate, url: url.replace(/\s+/g, "") }
                              : candidate,
                          ),
                        );
                      }}
                      placeholder="https://…"
                      ref={(node) => {
                        if (node)
                          endpointInputRefs.current.set(endpoint.id, node);
                        else endpointInputRefs.current.delete(endpoint.id);
                      }}
                      spellCheck={false}
                      valueRole="technical"
                      value={endpoint.url}
                    />
                    {endpointHealth ? (
                      <Text style={styles.health}>{endpointHealth}</Text>
                    ) : null}
                  </WrenSunkenWell>
                </WrenFilmFrame>
              );
            })}
            {endpoints.length >= MAX_CHAIN_ENDPOINTS ? (
              <Text style={styles.endpointLimit}>
                Maximum of {MAX_CHAIN_ENDPOINTS} network endpoints
              </Text>
            ) : (
              <WrenButton
                disabled={saving}
                label="Add network endpoint"
                onPress={() =>
                  setEndpoints((current) => [
                    ...current,
                    {
                      id: nextRpcEndpointId(current),
                      url: "",
                      enabled: true,
                    },
                  ])
                }
                variant="secondary"
              />
            )}
            <WrenNotice
              message="RPC URLs are public configuration stored on this device. Do not put secret API keys in them. Endpoints can see your IP address and account balance requests."
              title="RPC endpoint privacy"
              tone="warning"
            />
            {message ? (
              <WrenNotice
                message={message}
                title="RPC changes were not saved"
                tone="danger"
              />
            ) : null}
          </View>
        )}
      </WrenScreen>
      <WrenReviewOverlay
        confirmLabel="Discard changes"
        consequence="Your unsaved RPC endpoint order, URLs, and enabled choices will be lost. The last verified configuration stays active."
        kind="destructive"
        onCancel={keepEditing}
        onConfirm={discardChanges}
        restoreFocusRef={editorFocusRef}
        title="Discard RPC changes?"
        visible={discardVisible}
      >
        <WrenNotice
          message="No saved network configuration has changed yet."
          title="Unsaved edits only"
        />
      </WrenReviewOverlay>
    </>
  );
}

function SmallAction({
  accessibilityLabel,
  danger = false,
  disabled,
  icon,
  onPress,
}: {
  readonly accessibilityLabel?: string;
  readonly danger?: boolean;
  readonly disabled: boolean;
  readonly icon: WrenIconName;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityLabel={accessibilityLabel}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.smallAction,
        disabled && styles.disabled,
        pressed && !disabled && styles.pressed,
      ]}
    >
      <WrenIcon
        color={danger ? wrenColors.danger : wrenColors.textSecondary}
        name={icon}
        size={18}
      />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  content: { gap: wrenSpace[3] },
  heading: wrenTextStyles.heading,
  help: {
    ...wrenTextStyles.small,
    color: wrenColors.textSecondary,
    marginTop: wrenSpace[1],
  },
  endpointCard: {
    gap: wrenSpace[2],
    padding: wrenSpace[3],
  },
  endpointHeading: {
    alignItems: "center",
    flexDirection: "row",
    gap: wrenSpace[2],
    justifyContent: "space-between",
    flexWrap: "wrap",
  },
  endpointNumber: { ...wrenTextStyles.small, color: wrenColors.textPrimary },
  endpointActions: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "flex-end",
    flexWrap: "wrap",
  },
  health: { ...wrenTextStyles.small, color: wrenColors.textSecondary },
  endpointLimit: { ...wrenTextStyles.small, color: wrenColors.textMuted },
  smallAction: {
    alignItems: "center",
    justifyContent: "center",
    minHeight: 48,
    minWidth: 48,
    paddingHorizontal: wrenSpace[2],
  },
  actionText: { ...wrenTextStyles.small, color: wrenColors.gold },
  dangerText: { ...wrenTextStyles.small, color: wrenColors.danger },
  error: { ...wrenTextStyles.small, color: wrenColors.danger },
  disabled: { opacity: 0.42 },
  pressed: { opacity: 0.68 },
});
