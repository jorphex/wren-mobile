import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { useSQLiteContext } from "expo-sqlite";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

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
  readChainRegistry,
  verifyAndSaveChainEndpoints,
} from "../../src/application/chainRegistry";
import { nativeAuthorityCoordinator } from "../../src/application/nativeSecretAccounts";
import { WrenButton } from "../../src/components/WrenButton";
import { WrenInput } from "../../src/components/WrenInput";
import { WrenScreen } from "../../src/components/WrenScreen";
import { WrenStateView } from "../../src/components/WrenStateView";
import {
  wrenColors,
  wrenRadii,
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
      };
    }, [load]),
  );
  useEffect(() => () => probe.current?.abort(), []);

  const leave = () => {
    if (router.canGoBack()) router.back();
    else router.replace("/networks");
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
      );
      if (mounted.current) leave();
    } catch (error) {
      if (mounted.current) {
        setMessage(
          error instanceof RpcAdapterError && error.code === "unavailable"
            ? "Every enabled endpoint must respond over HTTPS and report this exact chain ID."
            : error instanceof Error && error.message.includes("enabled")
              ? error.message
              : "These RPC changes are invalid or the saved network changed. Reload and try again.",
        );
      }
    } finally {
      probe.current = undefined;
      if (mounted.current) setSaving(false);
    }
  };

  return (
    <WrenScreen
      backDisabled={saving}
      backLabel="Networks"
      onBack={leave}
      subtitle="Ordered HTTPS endpoints with verified chain identity."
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
            <Text accessibilityRole="header" style={styles.heading}>
              RPC endpoints
            </Text>
            <Text style={styles.help}>
              Wren tries enabled endpoints in this order and falls back when one
              is unavailable.
            </Text>
          </View>
          {endpoints.map((endpoint, index) => {
            const activeEvidence =
              !dirty && savedHealth?.activeEndpointId === endpoint.id;
            const endpointHealth = activeEvidence
              ? savedHealth?.state === "degraded"
                ? "● Recent local check: this endpoint responded; another failed"
                : "● Recent local check: endpoint responded"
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
                      label="↑"
                      onPress={() =>
                        setEndpoints((current) =>
                          moveRpcEndpoint(current, index, -1),
                        )
                      }
                    />
                    <SmallAction
                      accessibilityLabel={`Move endpoint ${index + 1} down`}
                      disabled={saving || index === endpoints.length - 1}
                      label="↓"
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
                      label="×"
                      onPress={() =>
                        setEndpoints((current) =>
                          current.filter(({ id }) => id !== endpoint.id),
                        )
                      }
                    />
                    <Pressable
                      accessibilityLabel={`${endpoint.enabled ? "Disable" : "Enable"} RPC endpoint ${index + 1}`}
                      accessibilityRole="switch"
                      accessibilityState={{
                        checked: endpoint.enabled,
                        disabled: saving,
                      }}
                      disabled={saving}
                      onPress={() =>
                        setEndpoints((current) =>
                          current.map((candidate) =>
                            candidate.id === endpoint.id
                              ? { ...candidate, enabled: !candidate.enabled }
                              : candidate,
                          ),
                        )
                      }
                      style={styles.switchControl}
                    >
                      <View
                        style={[
                          styles.switchTrack,
                          endpoint.enabled && styles.switchTrackEnabled,
                        ]}
                      >
                        <View
                          style={[
                            styles.switchThumb,
                            endpoint.enabled && styles.switchThumbEnabled,
                          ]}
                        />
                      </View>
                    </Pressable>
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
                  spellCheck={false}
                  value={endpoint.url}
                />
                {endpointHealth ? (
                  <Text
                    accessibilityLabel={endpointHealth.slice(2)}
                    style={styles.health}
                  >
                    {endpointHealth}
                  </Text>
                ) : null}
              </View>
            );
          })}
          <WrenButton
            disabled={saving || endpoints.length >= MAX_CHAIN_ENDPOINTS}
            label={
              endpoints.length >= MAX_CHAIN_ENDPOINTS
                ? "Maximum of 5 RPC endpoints"
                : "Add RPC endpoint"
            }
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
          <Text style={styles.privacy}>
            RPC URLs are public configuration stored on this device. Do not put
            secret API keys in them. Endpoints can see your IP address and
            account balance requests.
          </Text>
          {message ? (
            <Text accessibilityRole="alert" style={styles.error}>
              {message}
            </Text>
          ) : null}
          <WrenButton
            busy={saving}
            busyLabel="Verifying endpoints…"
            disabled={!dirty}
            label="Verify and save"
            onPress={() => void save()}
          />
        </View>
      )}
    </WrenScreen>
  );
}

function SmallAction({
  accessibilityLabel,
  danger = false,
  disabled,
  label,
  onPress,
}: {
  readonly accessibilityLabel?: string;
  readonly danger?: boolean;
  readonly disabled: boolean;
  readonly label: string;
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
      <Text style={danger ? styles.dangerText : styles.actionText}>
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  content: { gap: wrenSpace[4] },
  heading: wrenTextStyles.heading,
  help: {
    ...wrenTextStyles.small,
    color: wrenColors.textSecondary,
    marginTop: wrenSpace[1],
  },
  endpointCard: {
    backgroundColor: wrenColors.panel,
    borderColor: wrenColors.borderSubtle,
    borderRadius: wrenRadii.md,
    borderWidth: 1,
    gap: wrenSpace[2],
    padding: wrenSpace[3],
  },
  endpointHeading: {
    alignItems: "center",
    flexDirection: "row",
    gap: wrenSpace[2],
    justifyContent: "space-between",
  },
  endpointNumber: { ...wrenTextStyles.small, color: wrenColors.textPrimary },
  endpointActions: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "flex-end",
  },
  health: { ...wrenTextStyles.small, color: wrenColors.textSecondary },
  smallAction: {
    justifyContent: "center",
    minHeight: 48,
    minWidth: 48,
    paddingHorizontal: wrenSpace[2],
  },
  actionText: { ...wrenTextStyles.small, color: wrenColors.gold },
  dangerText: { ...wrenTextStyles.small, color: wrenColors.danger },
  privacy: { ...wrenTextStyles.small, color: wrenColors.warning },
  error: { ...wrenTextStyles.small, color: wrenColors.danger },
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
  disabled: { opacity: 0.42 },
  pressed: { opacity: 0.68 },
});
