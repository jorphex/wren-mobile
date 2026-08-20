import { useFocusEffect, useNavigation, useRouter } from "expo-router";
import { useSQLiteContext } from "expo-sqlite";
import { getAddress } from "ethers";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AccessibilityInfo,
  AppState,
  Modal,
  Pressable,
  ScrollView,
  findNodeHandle,
  Keyboard,
  StyleSheet,
  Text,
  type TextInput,
  View,
} from "react-native";

import {
  readChainRegistry,
  subscribeToChainRegistry,
} from "../../src/application/chainRegistry";
import {
  CustomErc20AdmissionError,
  type CustomErc20AdmissionReview,
} from "../../src/application/customErc20Admission";
import { getCustomErc20AdmissionService } from "../../src/application/customErc20AdmissionRuntime";
import {
  AssetFact,
  AssetSectionLabel,
} from "../../src/components/assets/AssetFacts";
import { AssetMark } from "../../src/components/assets/AssetMark";
import { WrenButton } from "../../src/components/WrenButton";
import { WrenEvidenceText } from "../../src/components/WrenEvidenceText";
import { WrenInput } from "../../src/components/WrenInput";
import { WrenScreen } from "../../src/components/WrenScreen";
import { useSingleAction } from "../../src/components/useSingleAction";
import { useSingleNavigation } from "../../src/components/useSingleNavigation";
import type { EvmChainConfig } from "../../src/domain/chain";
import {
  useWrenReducedMotion,
  wrenColors,
  wrenSpace,
  wrenTextStyles,
} from "../../src/design/wren";

type AddStage = "address" | "review";
type ChainStatus = "loading" | "ready" | "error";

function safeMessage(error: unknown): string {
  if (error instanceof CustomErc20AdmissionError) {
    switch (error.code) {
      case "cancelled":
        return "Token check cancelled.";
      case "capacity-reached":
        return "Finish or cancel another token review first.";
      case "review-expired":
      case "review-unavailable":
        return "This review expired. Check the contract again.";
      case "evidence-mismatch":
        return "Token evidence changed. Check the contract again.";
      case "secure-random-unavailable":
        return "Secure review could not start.";
      case "admission-failed":
        return "Token was not added. The network or stored data changed.";
      case "invalid-request":
      case "preparation-failed":
        return "Token details could not be read from this contract.";
    }
  }
  return "Token details could not be read. Nothing was added.";
}

export default function AddAssetScreen() {
  const database = useSQLiteContext();
  const navigation = useNavigation();
  const router = useRouter();
  const reduceMotion = useWrenReducedMotion();
  const networkPickerFlight = useSingleAction();
  const navigateOnce = useSingleNavigation();
  const service = useMemo(
    () => getCustomErc20AdmissionService(database),
    [database],
  );
  const [chain, setChain] = useState<EvmChainConfig>();
  const [enabledChains, setEnabledChains] = useState<readonly EvmChainConfig[]>(
    [],
  );
  const [networkPickerOpen, setNetworkPickerOpen] = useState(false);
  const [chainStatus, setChainStatus] = useState<ChainStatus>("loading");
  const [address, setAddress] = useState("");
  const [stage, setStage] = useState<AddStage>("address");
  const [review, setReview] = useState<CustomErc20AdmissionReview>();
  const [message, setMessage] = useState<string>();
  const [loading, setLoading] = useState<"checking" | "adding">();
  const focused = useRef(false);
  const generation = useRef(0);
  const controller = useRef<AbortController | undefined>(undefined);
  const reviewRef = useRef<CustomErc20AdmissionReview | undefined>(undefined);
  const addressInput = useRef<TextInput>(null);
  const networkLauncher = useRef<React.ElementRef<typeof Pressable>>(null);
  const networkPickerTitle = useRef<React.ElementRef<typeof Text>>(null);
  const reviewHeading = useRef<React.ElementRef<typeof Text>>(null);
  const allowRemoval = useRef(false);

  useEffect(() => {
    if (!networkPickerOpen) return;
    const timer = setTimeout(() => {
      const node = findNodeHandle(networkPickerTitle.current);
      if (node !== null) AccessibilityInfo.setAccessibilityFocus(node);
    }, 0);
    return () => clearTimeout(timer);
  }, [networkPickerOpen]);

  const closeNetworkPicker = useCallback((restoreFocus = true) => {
    setNetworkPickerOpen(false);
    networkPickerFlight.release();
    if (!restoreFocus) return;
    setTimeout(() => {
      const node = findNodeHandle(networkLauncher.current);
      if (node !== null) AccessibilityInfo.setAccessibilityFocus(node);
    }, 0);
  }, [networkPickerFlight]);

  const cancelReview = useCallback(() => {
    generation.current += 1;
    controller.current?.abort();
    controller.current = undefined;
    const current = reviewRef.current;
    reviewRef.current = undefined;
    if (current) {
      try {
        service.cancel({ reviewId: current.reviewId });
      } catch {
        // A consumed or expired review has no capability left to retain.
      }
    }
    setReview(undefined);
    setLoading(undefined);
  }, [service]);

  const loadChain = useCallback(async () => {
    const requestGeneration = ++generation.current;
    setChainStatus("loading");
    try {
      const registry = await readChainRegistry(database);
      if (!focused.current || requestGeneration !== generation.current) return;
      setChain(registry.selected);
      setEnabledChains(registry.chains.filter((candidate) => candidate.enabled));
      setChainStatus("ready");
      setMessage(undefined);
    } catch {
      if (!focused.current || requestGeneration !== generation.current) return;
      setChain(undefined);
      setEnabledChains([]);
      setChainStatus("error");
    }
  }, [database]);

  useFocusEffect(
    useCallback(() => {
      focused.current = true;
      void loadChain();
      return () => {
        focused.current = false;
        cancelReview();
        setStage("address");
      };
    }, [cancelReview, loadChain]),
  );

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (nextState) => {
      if (nextState !== "active") {
        cancelReview();
        setStage("address");
        setChain(undefined);
        setChainStatus("loading");
        closeNetworkPicker(false);
      } else if (focused.current) {
        void loadChain();
      }
    });
    return () => subscription.remove();
  }, [cancelReview, closeNetworkPicker, loadChain]);

  useEffect(
    () =>
      navigation.addListener("beforeRemove", (event) => {
        if (loading === "adding" && !allowRemoval.current) {
          event.preventDefault();
        }
      }),
    [loading, navigation],
  );

  useEffect(() => {
    const unsubscribe = subscribeToChainRegistry(() => {
      if (!focused.current) return;
      cancelReview();
      setStage("address");
      setChain(undefined);
      setChainStatus("loading");
      if (AppState.currentState === "active") void loadChain();
    });
    return unsubscribe;
  }, [cancelReview, loadChain]);

  useEffect(() => {
    if (stage !== "address" || chainStatus !== "ready" || !focused.current) {
      return;
    }
    const timer = setTimeout(() => addressInput.current?.focus(), 120);
    return () => clearTimeout(timer);
  }, [chainStatus, stage]);

  useEffect(() => {
    if (stage !== "review" || !review) return;
    const timer = setTimeout(() => {
      const node = findNodeHandle(reviewHeading.current);
      if (node !== null) AccessibilityInfo.setAccessibilityFocus(node);
    }, 50);
    return () => clearTimeout(timer);
  }, [review, stage]);

  useEffect(() => {
    if (!review) return;
    const delay = Math.max(0, review.expiresAtMs - Date.now());
    const timer = setTimeout(() => {
      if (reviewRef.current?.reviewId !== review.reviewId) return;
      cancelReview();
      setStage("address");
      setMessage("This review expired. Check the contract again.");
    }, delay);
    return () => clearTimeout(timer);
  }, [cancelReview, review]);

  const checkContract = useCallback(async () => {
    if (!chain || loading) return;
    let contractAddress: string;
    try {
      const trimmed = address.trim();
      contractAddress = getAddress(trimmed);
      if (contractAddress === "0x0000000000000000000000000000000000000000") {
        throw new Error("zero");
      }
    } catch {
      setMessage("Enter a valid token contract address.");
      return;
    }
    cancelReview();
    Keyboard.dismiss();
    const requestGeneration = generation.current;
    const nextController = new AbortController();
    controller.current = nextController;
    setLoading("checking");
    setMessage(undefined);
    try {
      const nextReview = await service.prepare(
        { chainId: chain.id, contractAddress },
        { signal: nextController.signal },
      );
      if (
        !focused.current ||
        requestGeneration !== generation.current ||
        AppState.currentState !== "active"
      ) {
        service.cancel({ reviewId: nextReview.reviewId });
        return;
      }
      reviewRef.current = nextReview;
      setReview(nextReview);
      setAddress(contractAddress);
      setStage("review");
    } catch (error) {
      if (
        focused.current &&
        requestGeneration === generation.current &&
        !nextController.signal.aborted
      ) {
        setMessage(safeMessage(error));
      }
    } finally {
      if (requestGeneration === generation.current) {
        controller.current = undefined;
        setLoading(undefined);
      }
    }
  }, [address, cancelReview, chain, loading, service]);

  const admit = useCallback(async () => {
    const current = reviewRef.current;
    if (!current || loading || Date.now() >= current.expiresAtMs) return;
    const requestGeneration = ++generation.current;
    reviewRef.current = undefined;
    allowRemoval.current = false;
    setLoading("adding");
    setMessage(undefined);
    try {
      await service.admit({
        reviewId: current.reviewId,
        evidenceFingerprint: current.evidence.evidenceFingerprint,
      });
      if (
        requestGeneration === generation.current &&
        focused.current &&
        AppState.currentState === "active"
      ) {
        setReview(undefined);
        allowRemoval.current = true;
        router.replace("/assets");
      }
    } catch (error) {
      if (requestGeneration === generation.current && focused.current) {
        allowRemoval.current = false;
        setReview(undefined);
        setStage("address");
        setMessage(safeMessage(error));
      }
    } finally {
      if (requestGeneration === generation.current) setLoading(undefined);
    }
  }, [loading, router, service]);

  const returnToAddress = useCallback(() => {
    cancelReview();
    setStage("address");
    setMessage(undefined);
  }, [cancelReview]);
  const goBack = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace("/assets");
  }, [router]);

  const evidence = review?.evidence;
  return (
    <WrenScreen
      backDisabled={loading === "adding"}
      onBack={goBack}
      title={stage === "address" ? "Add token" : "Review token"}
    >
      <View
        accessibilityElementsHidden={networkPickerOpen}
        importantForAccessibility={
          networkPickerOpen ? "no-hide-descendants" : "auto"
        }
      >
      {stage === "address" ? (
        <View style={styles.flow}>
          <Text style={styles.body}>
            Paste a contract address. Wren will read what the network reports.
          </Text>
          <View
            accessibilityLiveRegion="polite"
            accessibilityState={{ busy: chainStatus === "loading" }}
            style={styles.section}
          >
            <AssetSectionLabel>Network</AssetSectionLabel>
            {chainStatus === "loading" ? (
              <Text style={styles.contextMuted}>Loading network…</Text>
            ) : chainStatus === "error" ? (
              <View style={styles.inlineError}>
                <Text accessibilityRole="alert" style={styles.error}>
                  Current network could not be loaded.
                </Text>
                <WrenButton
                  label="Try again"
                  onPress={() => void loadChain()}
                  variant="secondary"
                />
              </View>
            ) : (
              <Pressable
                ref={networkLauncher}
                accessibilityHint="Choose an enabled network before checking a token"
                accessibilityLabel={`Network: ${chain?.name ?? "not selected"}`}
                accessibilityRole="button"
                accessibilityState={{ disabled: enabledChains.length <= 1 }}
                disabled={enabledChains.length <= 1}
                onPress={() =>
                  networkPickerFlight.run(() => setNetworkPickerOpen(true))
                }
                style={({ pressed }) => [styles.networkPicker, pressed && styles.pressed]}
              >
                <Text style={styles.network}>{chain?.name}</Text>
                {enabledChains.length > 1 ? (
                  <Text style={styles.networkPickerHint}>Change</Text>
                ) : null}
              </Pressable>
            )}
          </View>
          <View style={styles.networkEscape}>
            <Text style={styles.contextMuted}>
              Enable more networks in Networks.
            </Text>
            <WrenButton
              label="Networks"
              onPress={() => void navigateOnce("/networks")}
              variant="secondary"
            />
          </View>
          <View style={styles.section}>
            <WrenInput
              ref={addressInput}
              autoCapitalize="none"
              autoComplete="off"
              autoCorrect={false}
              editable={!loading && chainStatus === "ready"}
              {...(message ? { error: message } : {})}
              label="Token contract address"
              maxLength={42}
              onChangeText={(value) => {
                setAddress(value);
                setMessage(undefined);
              }}
              onSubmitEditing={() => {
                addressInput.current?.blur();
                void checkContract();
              }}
              placeholder="0x…"
              returnKeyType="done"
              spellCheck={false}
              value={address}
            />
          </View>
          <WrenButton
            busy={loading === "checking"}
            busyLabel="Checking…"
            disabled={
              chainStatus !== "ready" || Boolean(loading) || !address.trim()
            }
            label="Check contract"
            onPress={() => void checkContract()}
          />
          <Modal
            animationType={reduceMotion ? "none" : "slide"}
            onShow={networkPickerFlight.release}
            onRequestClose={() => closeNetworkPicker()}
            transparent
            visible={networkPickerOpen}
          >
            <View style={styles.modalBackdrop}>
              <Pressable
                accessibilityLabel="Close network picker"
                accessibilityRole="button"
                onPress={() => closeNetworkPicker()}
                style={styles.modalDismiss}
              />
              <ScrollView
                accessibilityViewIsModal
                contentContainerStyle={styles.networkSheetContent}
                style={styles.networkSheet}
              >
                <Text
                  ref={networkPickerTitle}
                  accessibilityRole="header"
                  style={styles.sheetTitle}
                >
                  Choose network
                </Text>
                {enabledChains.map((candidate) => (
                  <WrenButton
                    key={candidate.id}
                    label={
                      candidate.id === chain?.id
                        ? `${candidate.name} · selected`
                        : candidate.name
                    }
                    onPress={() => {
                      cancelReview();
                      setChain(candidate);
                      closeNetworkPicker();
                      setMessage(undefined);
                    }}
                    variant={candidate.id === chain?.id ? "primary" : "secondary"}
                  />
                ))}
                <WrenButton
                  label="Cancel"
                  onPress={() => closeNetworkPicker()}
                  variant="secondary"
                />
              </ScrollView>
            </View>
          </Modal>
        </View>
      ) : evidence ? (
        <View style={styles.flow}>
          <Text
            ref={reviewHeading}
            accessibilityRole="header"
            style={styles.reviewHeading}
          >
            Review token
          </Text>
          <View style={styles.tokenHero}>
            <AssetMark
              chainId={evidence.definition.chainId}
              contractAddress={evidence.definition.contractAddress}
              symbol={evidence.definition.symbol}
            />
            <View style={styles.tokenHeroCopy}>
              <Text style={styles.tokenNetwork}>
                {chain?.name ?? evidence.definition.chainId}
              </Text>
              <Text style={styles.tokenName}>{evidence.definition.name}</Text>
              <Text style={styles.tokenSymbol}>
                {evidence.definition.symbol}
              </Text>
            </View>
          </View>
          <View style={styles.section}>
            <AssetSectionLabel>Token details</AssetSectionLabel>
            <View style={styles.facts}>
              <AssetFact
                label="Decimals"
                value={String(evidence.definition.decimals)}
              />
              <AssetFact
                label="Contract"
                mono
                value={evidence.definition.contractAddress}
              />
            </View>
          </View>
          <View style={styles.section}>
            <AssetSectionLabel>Observation</AssetSectionLabel>
            <View style={styles.facts}>
              <AssetFact
                label="Network"
                value={chain?.name ?? evidence.definition.chainId}
              />
              <AssetFact
                label="Block"
                value={String(evidence.anchor.number)}
                mono
              />
            </View>
          </View>
          <View style={styles.warning}>
            <WrenEvidenceText trust="configured-rpc">
              Contract-reported token
            </WrenEvidenceText>
            <Text style={styles.warningBody}>
              Name and symbol came from this contract through your RPC. They are
              not verified by Wren.
            </Text>
          </View>
          {message ? (
            <Text accessibilityRole="alert" style={styles.error}>
              {message}
            </Text>
          ) : null}
          <View style={styles.actions}>
            <WrenButton
              accessibilityHint="Adds only this reviewed local token definition"
              busy={loading === "adding"}
              busyLabel="Adding…"
              disabled={Boolean(loading)}
              label={`Add ${evidence.definition.symbol}`}
              onPress={() => void admit()}
            />
            <WrenButton
              disabled={Boolean(loading)}
              label="Check another address"
              onPress={returnToAddress}
              variant="secondary"
            />
          </View>
        </View>
      ) : null}
      </View>
    </WrenScreen>
  );
}

const styles = StyleSheet.create({
  flow: { gap: wrenSpace[6] },
  body: {
    ...wrenTextStyles.body,
    color: wrenColors.textMuted,
  },
  reviewHeading: {
    ...wrenTextStyles.heading,
    color: wrenColors.textPrimary,
  },
  section: { gap: wrenSpace[3] },
  facts: { borderTopColor: wrenColors.borderSubtle, borderTopWidth: 1 },
  network: {
    ...wrenTextStyles.heading,
  },
  networkPicker: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
    minHeight: 48,
  },
  networkPickerHint: { ...wrenTextStyles.small, color: wrenColors.gold },
  networkEscape: { gap: wrenSpace[2] },
  contextMuted: { ...wrenTextStyles.small, color: wrenColors.textMuted },
  inlineError: { gap: wrenSpace[3] },
  tokenHero: {
    alignItems: "center",
    flexDirection: "row",
    gap: wrenSpace[3],
    minHeight: 64,
  },
  tokenHeroCopy: { flex: 1, minWidth: 0 },
  tokenNetwork: {
    ...wrenTextStyles.caption,
    color: wrenColors.textMuted,
    textTransform: "uppercase",
  },
  tokenName: { ...wrenTextStyles.heading, marginTop: 2 },
  tokenSymbol: {
    ...wrenTextStyles.small,
    color: wrenColors.textSecondary,
    marginTop: 2,
  },
  actions: { gap: wrenSpace[2] },
  warning: {
    backgroundColor: wrenColors.warningSoft,
    padding: wrenSpace[4],
  },
  warningBody: {
    ...wrenTextStyles.small,
    color: wrenColors.textSecondary,
    marginTop: wrenSpace[2],
  },
  error: {
    ...wrenTextStyles.small,
    color: wrenColors.danger,
    marginTop: wrenSpace[4],
  },
  modalBackdrop: {
    backgroundColor: "rgba(0, 0, 0, 0.56)",
    flex: 1,
    justifyContent: "flex-end",
    padding: wrenSpace[4],
  },
  modalDismiss: { ...StyleSheet.absoluteFill },
  networkSheet: {
    backgroundColor: wrenColors.panelStrong,
    flexGrow: 0,
    maxHeight: "80%",
  },
  networkSheetContent: { gap: wrenSpace[2], padding: wrenSpace[5] },
  sheetTitle: { ...wrenTextStyles.heading, marginBottom: wrenSpace[2] },
  pressed: { opacity: 0.62 },
});
