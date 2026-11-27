import {
  useFocusEffect,
  useLocalSearchParams,
  useNavigation,
  useRouter,
} from "expo-router";
import * as DocumentPicker from "expo-document-picker";
import { File } from "expo-file-system";
import WrenVaultModule from "../../modules/wren-vault";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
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

import { usePublicDatabase } from "../../src/components/PublicDatabaseProvider";
import {
  computeRpcConfigFingerprint,
  RpcAdapterError,
} from "../../src/adapters/rpc/router";
import {
  canImportSigningProfiles,
  importSigningProfile,
  inspectSigningProfile,
  subscribeToSigningProfiles,
} from "../../src/adapters/nativeVault/signingProfiles";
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
  verifyConfiguredSigningRpc,
} from "../../src/application/chainRegistry";
import { nativeAuthorityCoordinator } from "../../src/application/nativeSecretAccounts";
import { waitForForeground } from "../../src/application/waitForForeground";
import { WrenButton } from "../../src/components/WrenButton";
import { WrenActionShelf } from "../../src/components/WrenActionShelf";
import { WrenIcon, type WrenIconName } from "../../src/components/WrenIcon";
import { WrenInput } from "../../src/components/WrenInput";
import { WrenNotice } from "../../src/components/WrenNotice";
import { WrenReviewOverlay } from "../../src/components/WrenReviewOverlay";
import { WrenScreen } from "../../src/components/WrenScreen";
import { WrenStateView } from "../../src/components/WrenStateView";
import { WrenSwitch } from "../../src/components/WrenSwitch";
import { WrenFormSection } from "../../src/components/WrenLedger";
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
import { chainSigningProfile } from "../../src/domain/chainSigningProfiles";
import {
  readRpcHealthEvidence,
  subscribeToRpcHealthEvidence,
} from "../../src/domain/rpcHealthEvidence";

export default function NetworkEndpointEditorScreen() {
  const params = useLocalSearchParams<{ chainId?: string | string[] }>();
  const chainId =
    typeof params.chainId === "string" ? params.chainId : undefined;
  const database = usePublicDatabase();
  const qualificationBuild = WrenVaultModule.qualificationBuild;
  const navigation = useNavigation();
  const router = useRouter();
  const [original, setOriginal] = useState<EvmChainConfig>();
  const originalRef = useRef<EvmChainConfig | undefined>(undefined);
  const [endpoints, setEndpoints] = useState<readonly EvmRpcEndpoint[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string>();
  const [profileMessage, setProfileMessage] = useState<
    Readonly<{
      readonly success: boolean;
      readonly message: string;
    }>
  >();
  const [importing, setImporting] = useState(false);
  const [verifyingSigning, setVerifyingSigning] = useState(false);
  const profilePicker = useRef<AbortController | undefined>(undefined);
  const canImport = useSyncExternalStore(
    subscribeToSigningProfiles,
    canImportSigningProfiles,
  );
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
        profilePicker.current?.abort();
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
        if (!dirty || allowRemoval.current) return;
        event.preventDefault();
        if (saving) return;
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
    if (!original || probe.current || profilePicker.current || !dirty) return;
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
        {
          qualifyForSigning: qualificationBuild,
          ...(!qualificationBuild && {
            notifyCommitted: registryNotification.defer,
          }),
        },
      );
      if (!qualificationBuild) publishRegistryAfterNavigation();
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

  const importProfile = async () => {
    if (
      !original ||
      original.source !== "custom" ||
      !canImport ||
      dirty ||
      probe.current ||
      profilePicker.current
    )
      return;
    const handoff = new AbortController();
    profilePicker.current = handoff;
    setImporting(true);
    setProfileMessage(undefined);
    let file: File | undefined;
    try {
      const chosen = await DocumentPicker.getDocumentAsync({
        copyToCacheDirectory: true,
        multiple: false,
      });
      if (chosen.canceled) return;
      const asset = chosen.assets[0];
      if (!asset) throw new Error("Missing profile");
      file = new File(asset.uri);
      if (file.size < 1 || file.size > 1024)
        throw new Error("Invalid profile size");
      const envelope = (await file.text()).trim();
      if (!(await waitForForeground(AppState, handoff.signal))) return;
      const profile = await inspectSigningProfile(envelope);
      const verified = await verifyConfiguredSigningRpc(
        database,
        nativeAuthorityCoordinator,
        original,
        profile,
        handoff.signal,
        async () => {
          if (
            !mounted.current ||
            handoff.signal.aborted ||
            AppState.currentState !== "active"
          ) {
            throw new Error("Profile import interrupted");
          }
          return importSigningProfile(envelope);
        },
      );
      if (!verified) {
        if (mounted.current && !handoff.signal.aborted)
          setProfileMessage({
            success: false,
            message:
              "The profile and the saved network must match. Its RPC also needs to support Wren’s review checks.",
          });
        return;
      }
      if (mounted.current && !handoff.signal.aborted)
        setProfileMessage({
          success: true,
          message:
            "Wren verified the signed profile and this network’s saved RPC.",
        });
    } catch {
      if (
        (await waitForForeground(AppState, handoff.signal)) &&
        mounted.current
      )
        setProfileMessage({
          success: false,
          message:
            "Choose a valid signed Wren profile for this network. Reopen the network if it has changed.",
        });
    } finally {
      try {
        file?.delete();
      } catch {
        // The system picker owns the original file.
      }
      profilePicker.current = undefined;
      if (mounted.current) setImporting(false);
    }
  };
  const signingProfile = chainSigningProfile(original?.id);

  const verifySigning = async () => {
    if (
      !original ||
      !signingProfile ||
      dirty ||
      probe.current ||
      profilePicker.current
    )
      return;
    const controller = new AbortController();
    probe.current = controller;
    setVerifyingSigning(true);
    setProfileMessage(undefined);
    let verified = false;
    try {
      verified = await verifyConfiguredSigningRpc(
        database,
        nativeAuthorityCoordinator,
        original,
        signingProfile,
        controller.signal,
      );
    } catch {
      // The saved RPC and profile can be refreshed from Networks.
    } finally {
      probe.current = undefined;
      setVerifyingSigning(false);
      if (mounted.current && !controller.signal.aborted) {
        setProfileMessage({
          success: verified,
          message: verified
            ? "The saved RPC passed Wren’s signing checks."
            : "The saved RPC could not pass Wren’s signing checks. Try again or edit the endpoints.",
        });
      }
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
                disabled={!dirty || importing || verifyingSigning}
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
            {qualificationBuild ? (
              <WrenFormSection title="Transaction signing">
                <Text style={styles.help}>
                  {signingProfile?.operations.some(
                    (operation) =>
                      operation === "native-transfer" ||
                      operation === "erc20-transfer" ||
                      operation === "contract-call",
                  )
                    ? "Wren checks the saved RPC before each transaction review."
                    : canImport && original.source === "custom"
                      ? "View only until you import a signed Wren network profile."
                      : "View only. This network has no active signing profile."}
                </Text>
                {signingProfile?.operations.length ? (
                  <WrenButton
                    busy={verifyingSigning}
                    busyLabel="Checking signing RPC…"
                    disabled={saving || dirty || importing}
                    label="Verify signing RPC"
                    onPress={() => void verifySigning()}
                    variant="secondary"
                  />
                ) : null}
                {canImport && original.source === "custom" ? (
                  <WrenButton
                    disabled={saving || dirty || importing || verifyingSigning}
                    label={
                      importing ? "Checking profile…" : "Import signing profile"
                    }
                    onPress={() => void importProfile()}
                    variant="secondary"
                  />
                ) : null}
                {profileMessage ? (
                  <WrenNotice
                    message={profileMessage.message}
                    title={
                      profileMessage.success
                        ? "Signing RPC verified"
                        : "Signing RPC unverified"
                    }
                    tone={profileMessage.success ? "success" : "danger"}
                  />
                ) : null}
              </WrenFormSection>
            ) : null}
            <WrenFormSection title="RPC endpoints">
              <Text ref={editorFocusRef} style={styles.help}>
                Wren tries enabled endpoints in this order and falls back when
                one is unavailable.
              </Text>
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
                  <View key={endpoint.id} style={styles.endpointCard}>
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
                  </View>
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
              <Text style={styles.help}>
                RPC providers can see your IP address and wallet requests. Never
                include secret API keys.
              </Text>
            </WrenFormSection>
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
      />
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
    paddingVertical: wrenSpace[2],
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
