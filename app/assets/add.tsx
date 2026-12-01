import {
  useFocusEffect,
  useLocalSearchParams,
  useNavigation,
  useRouter,
} from "expo-router";
import { getAddress } from "ethers";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AccessibilityInfo,
  AppState,
  Pressable,
  findNodeHandle,
  Keyboard,
  StyleSheet,
  Text,
  type TextInput,
  View,
} from "react-native";

import { usePublicDatabase } from "../../src/components/PublicDatabaseProvider";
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
import { WrenFormSection } from "../../src/components/WrenLedger";
import { WrenInput } from "../../src/components/WrenInput";
import { WrenScreen } from "../../src/components/WrenScreen";
import {
  WrenSelectionGroup,
  WrenSelectionOption,
} from "../../src/components/WrenSelection";
import { WrenSheet } from "../../src/components/WrenSheet";
import {
  WrenFilmFrame,
  WrenSunkenWell,
} from "../../src/components/WrenSurface";
import { useSingleAction } from "../../src/components/useSingleAction";
import { useSingleNavigation } from "../../src/components/useSingleNavigation";
import type { EvmChainConfig } from "../../src/domain/chain";
import { searchTokenDiscovery } from "../../src/domain/tokenDiscovery";
import { listCustomErc20Definitions } from "../../src/adapters/sqlite/customErc20Definitions";
import { wrenColors, wrenSpace, wrenTextStyles } from "../../src/design/wren";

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
  const database = usePublicDatabase();
  const { chainId, contractAddress: discoveredAddress } = useLocalSearchParams<{
    chainId?: string | string[];
    contractAddress?: string;
  }>();
  const prefilledAddress =
    typeof chainId === "string" &&
    typeof discoveredAddress === "string" &&
    /^0x[0-9a-f]{40}$/u.test(discoveredAddress)
      ? discoveredAddress
      : undefined;
  const navigation = useNavigation();
  const router = useRouter();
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
  const [address, setAddress] = useState(prefilledAddress ?? "");
  const [knownTokens, setKnownTokens] = useState<ReadonlySet<string>>(
    new Set(),
  );
  const discovery = useMemo(
    () => searchTokenDiscovery(chain?.id, address),
    [address, chain?.id],
  );
  const addressEntered = /^0x[0-9a-fA-F]{40}$/u.test(address.trim());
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
  const reviewHeading = useRef<React.ElementRef<typeof Text>>(null);
  const allowRemoval = useRef(false);

  const closeNetworkPicker = useCallback(
    (restoreFocus = true) => {
      setNetworkPickerOpen(false);
      networkPickerFlight.release();
      if (!restoreFocus) return;
      setTimeout(() => {
        const node = findNodeHandle(networkLauncher.current);
        if (node !== null) AccessibilityInfo.setAccessibilityFocus(node);
      }, 0);
    },
    [networkPickerFlight],
  );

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
      const records = await listCustomErc20Definitions(database);
      if (!focused.current || requestGeneration !== generation.current) return;
      setKnownTokens(
        new Set(
          records.map(
            ({ observation: { definition } }) =>
              `${definition.chainId}/${definition.contractAddress.toLowerCase()}`,
          ),
        ),
      );
      const available = registry.chains.filter(
        (candidate) => candidate.enabled,
      );
      const requested = available.find(({ id }) => id === chainId);
      if (prefilledAddress && !requested) {
        throw new Error("Discovery network unavailable");
      }
      setChain(requested ?? registry.selected);
      setEnabledChains(available);
      setChainStatus("ready");
      setMessage(undefined);
    } catch {
      if (!focused.current || requestGeneration !== generation.current) return;
      setChain(undefined);
      setEnabledChains([]);
      setKnownTokens(new Set());
      setChainStatus("error");
    }
  }, [chainId, database, prefilledAddress]);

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

  const checkContract = useCallback(
    async (candidate?: string) => {
      if (
        !chain ||
        loading ||
        controller.current ||
        !focused.current ||
        AppState.currentState !== "active"
      )
        return;
      let contractAddress: string;
      try {
        const trimmed = (candidate ?? address).trim();
        contractAddress = getAddress(trimmed);
        if (contractAddress === "0x0000000000000000000000000000000000000000") {
          throw new Error("zero");
        }
      } catch {
        setMessage("Enter a valid token contract address.");
        return;
      }
      if (knownTokens.has(`${chain.id}/${contractAddress.toLowerCase()}`)) {
        navigateOnce({
          pathname: "/assets/[contractAddress]",
          params: { chainId: chain.id, contractAddress },
        });
        return;
      }
      cancelReview();
      if (candidate) setAddress(contractAddress);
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
    },
    [address, cancelReview, chain, loading, service, knownTokens, navigateOnce],
  );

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
        if (prefilledAddress) router.dismissTo("/assets");
        else router.replace("/assets");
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
  }, [loading, prefilledAddress, router, service]);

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
          <WrenFormSection title="Find token">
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
              ) : prefilledAddress ? (
                <Text style={styles.network}>{chain?.name}</Text>
              ) : (
                <Pressable
                  ref={networkLauncher}
                  accessibilityHint="Choose an enabled network before checking a token"
                  accessibilityLabel={`Network: ${chain?.name ?? "not selected"}`}
                  accessibilityRole="button"
                  onPress={() =>
                    networkPickerFlight.run(() => setNetworkPickerOpen(true))
                  }
                  style={({ pressed }) => [
                    styles.networkPicker,
                    pressed && styles.pressed,
                  ]}
                >
                  <Text style={styles.network}>{chain?.name}</Text>
                  <Text style={styles.networkPickerHint}>Change</Text>
                </Pressable>
              )}
            </View>
            <View style={styles.section}>
              <WrenInput
                ref={addressInput}
                autoCapitalize="none"
                autoComplete="off"
                autoCorrect={false}
                editable={!loading && chainStatus === "ready"}
                {...(message ? { error: message } : {})}
                label="Name, symbol or contract"
                accessibilityHint="Search this network’s bundled token candidates, or paste a contract address"
                leadingIcon="search"
                maxLength={128}
                onChangeText={(value) => {
                  setAddress(value);
                  setMessage(undefined);
                }}
                onSubmitEditing={() => {
                  addressInput.current?.blur();
                  if (addressEntered) void checkContract();
                }}
                placeholder="Search tokens or paste 0x…"
                valueRole={
                  address.trim().startsWith("0x") ? "technical" : "text"
                }
                returnKeyType={addressEntered ? "done" : "search"}
                spellCheck={false}
                value={address}
              />
            </View>
            {!addressEntered && address.trim().length >= 2 ? (
              <View style={styles.candidates}>
                {discovery.entries.map((candidate) => (
                  <Pressable
                    key={candidate.contractAddress}
                    accessibilityRole="button"
                    accessibilityLabel={`${knownTokens.has(`${chain?.id}/${candidate.contractAddress}`) ? "Open" : "Check"} ${candidate.name}, ${candidate.symbol}, ${candidate.contractAddress} on ${chain?.name}`}
                    accessibilityHint={
                      knownTokens.has(
                        `${chain?.id}/${candidate.contractAddress}`,
                      )
                        ? "Opens the token you already added"
                        : "Reads fresh contract metadata before you can add this token"
                    }
                    disabled={Boolean(loading) || chainStatus !== "ready"}
                    onPress={() =>
                      void checkContract(candidate.contractAddress)
                    }
                    style={({ pressed }) => [
                      styles.candidate,
                      pressed && styles.pressed,
                    ]}
                  >
                    <Text style={styles.candidateName}>
                      {candidate.name} · {candidate.symbol}
                    </Text>
                    <Text style={styles.candidateAddress}>
                      {candidate.contractAddress}
                    </Text>
                    {knownTokens.has(
                      `${chain?.id}/${candidate.contractAddress}`,
                    ) ? (
                      <Text style={styles.contextMuted}>
                        Already added · Open token
                      </Text>
                    ) : null}
                  </Pressable>
                ))}
                <Text style={styles.contextMuted}>
                  {discovery.entries.length === 0
                    ? "No local matches. Try another name or paste a contract."
                    : discovery.hasMore
                      ? "More matches. Narrow your search."
                      : "Catalog labels. Contract details are checked before adding."}
                </Text>
              </View>
            ) : null}
            {addressEntered || address.trim().length < 2 ? (
              <WrenButton
                busy={loading === "checking"}
                busyLabel="Checking…"
                disabled={
                  chainStatus !== "ready" || Boolean(loading) || !addressEntered
                }
                label={
                  knownTokens.has(
                    `${chain?.id}/${address.trim().toLowerCase()}`,
                  )
                    ? "Open token"
                    : "Check contract"
                }
                onPress={() => void checkContract()}
              />
            ) : null}
            <WrenSheet
              onClose={() => closeNetworkPicker()}
              onShown={networkPickerFlight.release}
              title="Choose network"
              visible={networkPickerOpen}
            >
              <WrenSelectionGroup style={styles.networkSheetContent}>
                {enabledChains.map((candidate) => (
                  <WrenSelectionOption
                    key={candidate.id}
                    label={candidate.name}
                    onPress={() => {
                      cancelReview();
                      setChain(candidate);
                      closeNetworkPicker();
                      setMessage(undefined);
                    }}
                    selected={candidate.id === chain?.id}
                  />
                ))}
              </WrenSelectionGroup>
              <WrenButton
                label="Manage networks"
                onPress={() => {
                  closeNetworkPicker(false);
                  void navigateOnce("/networks");
                }}
                variant="secondary"
              />
            </WrenSheet>
          </WrenFormSection>
        ) : evidence ? (
          <View style={styles.flow}>
            <WrenFilmFrame contentStyle={styles.tokenHero}>
              <AssetMark
                chainId={evidence.definition.chainId}
                contractAddress={evidence.definition.contractAddress}
                symbol={evidence.definition.symbol}
              />
              <View style={styles.tokenHeroCopy}>
                <Text style={styles.tokenNetwork}>
                  {chain?.name ?? evidence.definition.chainId}
                </Text>
                <Text
                  ref={reviewHeading}
                  accessibilityRole="header"
                  style={styles.tokenName}
                >
                  {evidence.definition.name}
                </Text>
                <Text style={styles.tokenSymbol}>
                  {evidence.definition.symbol}
                </Text>
              </View>
            </WrenFilmFrame>
            <View style={styles.section}>
              <WrenFilmFrame>
                <WrenSunkenWell style={styles.facts}>
                  <AssetSectionLabel>Token details</AssetSectionLabel>
                  <AssetFact
                    label="Decimals"
                    value={String(evidence.definition.decimals)}
                  />
                  <AssetFact
                    label="Contract"
                    mono
                    value={evidence.definition.contractAddress}
                  />
                </WrenSunkenWell>
              </WrenFilmFrame>
            </View>
            <View style={styles.warning}>
              <WrenEvidenceText trust="configured-rpc">
                Contract-reported token metadata
              </WrenEvidenceText>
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
  flow: { gap: wrenSpace[4] },
  body: {
    ...wrenTextStyles.body,
    color: wrenColors.textMuted,
  },
  section: { gap: wrenSpace[3] },
  candidates: { gap: wrenSpace[2] },
  candidate: {
    minHeight: 52,
    paddingVertical: wrenSpace[3],
    gap: wrenSpace[1],
  },
  candidateName: { ...wrenTextStyles.body, color: wrenColors.textPrimary },
  candidateAddress: { ...wrenTextStyles.mono, color: wrenColors.textSecondary },
  facts: {
    paddingHorizontal: 14,
    paddingTop: wrenSpace[3],
  },
  network: {
    ...wrenTextStyles.body,
  },
  networkPicker: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
    minHeight: 48,
  },
  networkPickerHint: { ...wrenTextStyles.small, color: wrenColors.gold },
  contextMuted: { ...wrenTextStyles.small, color: wrenColors.textMuted },
  inlineError: { gap: wrenSpace[3] },
  tokenHero: {
    alignItems: "center",
    flexDirection: "row",
    gap: wrenSpace[3],
    minHeight: 64,
    padding: wrenSpace[4],
  },
  tokenHeroCopy: { flex: 1, minWidth: 0 },
  tokenNetwork: {
    ...wrenTextStyles.caption,
    color: wrenColors.textMuted,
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
  error: {
    ...wrenTextStyles.small,
    color: wrenColors.danger,
    marginTop: wrenSpace[4],
  },
  networkSheetContent: { gap: wrenSpace[2] },
  pressed: { opacity: 0.62 },
});
