import {
  useFocusEffect,
  useLocalSearchParams,
  useNavigation,
  useRouter,
} from "expo-router";
import { useSQLiteContext } from "expo-sqlite";
import * as Clipboard from "expo-clipboard";
import { getAddress } from "ethers";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentRef,
} from "react";
import { AppState, RefreshControl, StyleSheet, Text, View } from "react-native";

import {
  deleteCustomErc20Definition,
  listCustomErc20Definitions,
  type StoredCustomErc20Definition,
} from "../../src/adapters/sqlite/customErc20Definitions";
import { notifyAssetPortfolioRegistryChanged } from "../../src/application/assetPortfolioRegistryEvents";
import {
  readAccountRegistry,
  subscribeToAccountRegistry,
} from "../../src/application/accountRegistry";
import { readChainRegistry } from "../../src/application/chainRegistry";
import {
  assetPortfolioTokenDefinition,
  formatAssetAmount,
} from "../../src/application/assetPortfolio";
import { useAssetPortfolio } from "../../src/application/useAssetPortfolio";
import {
  AssetFact,
  AssetSectionLabel,
} from "../../src/components/assets/AssetFacts";
import { AssetMark } from "../../src/components/assets/AssetMark";
import {
  MASKED_BALANCE_VALUE,
  useBalancePrivacyPresentation,
} from "../../src/components/assets/useBalancePrivacyPresentation";
import { WrenButton } from "../../src/components/WrenButton";
import { WrenActionShelf } from "../../src/components/WrenActionShelf";
import { WrenEvidenceText } from "../../src/components/WrenEvidenceText";
import { WrenScreen } from "../../src/components/WrenScreen";
import {
  WrenFilmFrame,
  WrenSunkenWell,
} from "../../src/components/WrenSurface";
import { WrenReviewOverlay } from "../../src/components/WrenReviewOverlay";
import { WrenStateView } from "../../src/components/WrenStateView";
import { useSingleAction } from "../../src/components/useSingleAction";
import { useSingleNavigation } from "../../src/components/useSingleNavigation";
import { canonicalizeEip155ChainId } from "../../src/domain/chain";
import type { Erc20AssetDefinition } from "../../src/domain/asset";
import { isSendSupportedChain } from "../../src/domain/sendRouteAsset";
import {
  revalidateBalancePrivacyScope,
  type BalancePrivacyScope,
} from "../../src/domain/balancePrivacy";
import {
  findReviewedTokenCatalogEntry,
  type ReviewedTokenCatalogEntry,
} from "../../src/domain/reviewedTokenCatalog";
import { wrenColors, wrenSpace, wrenTextStyles } from "../../src/design/wren";
import { networkPresentationName } from "../../src/design/networkPresentation";

type DetailState =
  | Readonly<{
      kind: "custom";
      definition: Erc20AssetDefinition;
      record: StoredCustomErc20Definition;
      networkName: string;
      networkEnabled: boolean;
      accountId: string | undefined;
      canSend: boolean;
    }>
  | Readonly<{
      kind: "reviewed";
      definition: Erc20AssetDefinition;
      catalog: ReviewedTokenCatalogEntry;
      networkName: string;
      networkEnabled: boolean;
      accountId: string | undefined;
      canSend: boolean;
    }>;

function one(value: string | string[] | undefined): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export default function AssetDetailScreen() {
  const database = useSQLiteContext();
  const navigation = useNavigation();
  const router = useRouter();
  const navigateOnce = useSingleNavigation();
  const removalAlert = useSingleAction();
  const hideAlert = useSingleAction();
  const params = useLocalSearchParams<{
    contractAddress?: string | string[];
    chainId?: string | string[];
  }>();
  const portfolio = useAssetPortfolio(database);
  const [detail, setDetail] = useState<DetailState>();
  const [message, setMessage] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [loadRetryable, setLoadRetryable] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [review, setReview] = useState<"hide" | "remove">();
  const [hideSaving, setHideSaving] = useState(false);
  const [copyFeedback, setCopyFeedback] = useState(false);
  const generation = useRef(0);
  const copyGeneration = useRef(0);
  const copyFeedbackTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const visibilityLauncherRef = useRef<ComponentRef<typeof WrenButton>>(
    null,
  );
  const removalLauncherRef = useRef<ComponentRef<typeof WrenButton>>(
    null,
  );
  const focused = useRef(false);
  const allowRemoval = useRef(false);

  const identity = useMemo(() => {
    const chainIdCandidate = one(params.chainId);
    const candidate = one(params.contractAddress);
    if (
      !chainIdCandidate ||
      chainIdCandidate.length > 85 ||
      !candidate ||
      candidate.length !== 42
    ) {
      return;
    }
    try {
      const chainId = canonicalizeEip155ChainId(chainIdCandidate);
      const contractAddress = getAddress(candidate);
      return Object.freeze({ chainId, contractAddress });
    } catch {
      return;
    }
  }, [params.chainId, params.contractAddress]);

  const load = useCallback(
    async (preserveMessage = false) => {
      const requestGeneration = ++generation.current;
      setLoading(true);
      if (!preserveMessage) setMessage(undefined);
      setLoadRetryable(false);
      if (!identity) {
        setDetail(undefined);
        setMessage("Invalid token route.");
        setLoading(false);
        return;
      }
      try {
        const [records, registry, accountRegistry] = await Promise.all([
          listCustomErc20Definitions(database),
          readChainRegistry(database),
          readAccountRegistry(database),
        ]);
        if (requestGeneration !== generation.current) return;
        const record = records.find(
          (candidate) =>
            candidate.observation.definition.chainId === identity.chainId &&
            candidate.observation.definition.contractAddress ===
              identity.contractAddress,
        );
        const chain = registry.chains.find(
          (candidate) => candidate.id === identity.chainId,
        );
        const catalog = findReviewedTokenCatalogEntry(
          identity.chainId,
          identity.contractAddress,
        );
        if ((!record && !catalog) || !chain) {
          setDetail(undefined);
          setMessage("This token is no longer available.");
        } else if (record) {
          setDetail({
            kind: "custom",
            definition: record.observation.definition,
            record,
            networkName: networkPresentationName(chain.id, chain.name),
            networkEnabled: chain.enabled,
            accountId: accountRegistry.selected?.id,
            canSend:
              accountRegistry.selected != null &&
              accountRegistry.selected.type !== "watch",
          });
        } else {
          setDetail({
            kind: "reviewed",
            definition: catalog!.definition,
            catalog: catalog!,
            networkName: networkPresentationName(chain.id, chain.name),
            networkEnabled: chain.enabled,
            accountId: accountRegistry.selected?.id,
            canSend:
              accountRegistry.selected != null &&
              accountRegistry.selected.type !== "watch",
          });
        }
      } catch {
        if (requestGeneration !== generation.current) return;
        setDetail(undefined);
        setMessage("Token details could not be loaded.");
        setLoadRetryable(true);
      } finally {
        if (requestGeneration === generation.current) setLoading(false);
      }
    },
    [database, identity],
  );

  useFocusEffect(
    useCallback(() => {
      focused.current = true;
      void load();
      return () => {
        focused.current = false;
        generation.current += 1;
        copyGeneration.current += 1;
        if (copyFeedbackTimer.current) clearTimeout(copyFeedbackTimer.current);
        setCopyFeedback(false);
        setReview(undefined);
        setHideSaving(false);
        removalAlert.release();
        hideAlert.release();
      };
    }, [hideAlert, load, removalAlert]),
  );

  useFocusEffect(
    useCallback(
      () =>
        subscribeToAccountRegistry(() => {
          if (focused.current) void load(true);
        }),
      [load],
    ),
  );

  useEffect(
    () =>
      navigation.addListener("beforeRemove", (event) => {
        if (removing && !allowRemoval.current) event.preventDefault();
      }),
    [navigation, removing],
  );

  const remove = useCallback(() => {
    if (!detail || detail.kind !== "custom" || removing || review) return;
    removalAlert.run(() => {
      setReview("remove");
    });
  }, [detail, removalAlert, removing, review]);

  const confirmRemove = useCallback(() => {
    if (!detail || detail.kind !== "custom" || removing) return;
    const definition = detail.definition;
    allowRemoval.current = false;
    setRemoving(true);
    setMessage(undefined);
    void deleteCustomErc20Definition(database, {
      chainId: definition.chainId,
      contractAddress: definition.contractAddress,
      evidenceFingerprint: detail.record.observation.evidenceFingerprint,
      expectedUpdatedAtMs: detail.record.updatedAtMs,
    })
      .then(() => {
        notifyAssetPortfolioRegistryChanged();
        if (focused.current) {
          allowRemoval.current = true;
          router.replace("/assets");
        }
      })
      .catch(() => {
        allowRemoval.current = false;
        setRemoving(false);
        setReview(undefined);
        removalAlert.release();
        setMessage(
          "Token changed or was already removed. Review the current record before trying again.",
        );
        void load(true);
      });
  }, [database, detail, load, removalAlert, removing, router]);

  const definition = detail?.definition;
  const selectedBalance =
    portfolio.phase === "ready" && definition
      ? portfolio.portfolio.tokens.find(
          (candidate) =>
            assetPortfolioTokenDefinition(candidate).assetId === definition.assetId,
        )?.balance
      : undefined;
  const selectedNetworkMatches =
    portfolio.phase === "ready" &&
    definition !== undefined &&
    portfolio.portfolio.chain.id === definition.chainId;
  const privacyScopes = useMemo<readonly BalancePrivacyScope[]>(
    () =>
      definition && detail?.accountId
        ? [
            revalidateBalancePrivacyScope({
              accountId: detail.accountId,
              chainId: definition.chainId,
              assetId: definition.assetId,
            }),
          ]
        : [],
    [definition, detail],
  );
  const privacy = useBalancePrivacyPresentation(database, privacyScopes);
  const privacyScope = privacyScopes[0];
  const copyContract = useCallback(async () => {
    if (!definition) return;
    try {
      await Clipboard.setStringAsync(definition.contractAddress);
      copyGeneration.current += 1;
      const current = copyGeneration.current;
      if (copyFeedbackTimer.current) clearTimeout(copyFeedbackTimer.current);
      setCopyFeedback(true);
      copyFeedbackTimer.current = setTimeout(() => {
        if (copyGeneration.current === current) setCopyFeedback(false);
      }, 1_800);
    } catch {
      setMessage("Could not copy the contract address.");
    }
  }, [definition]);
  useEffect(
    () => () => {
      copyGeneration.current += 1;
      if (copyFeedbackTimer.current) clearTimeout(copyFeedbackTimer.current);
    },
    [],
  );
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (nextState) => {
      if (nextState === "active" || removing || hideSaving) return;
      setReview(undefined);
      removalAlert.release();
      hideAlert.release();
    });
    return () => subscription.remove();
  }, [hideAlert, hideSaving, removalAlert, removing]);
  const changeTokenVisibility = useCallback(() => {
    if (!privacyScope || privacy.saving || hideSaving || review) return;
    const hidden = privacy.hiddenAssetIds.has(privacyScope.assetId);
    if (hidden) {
      hideAlert.run(() => privacy.setAssetHidden(privacyScope, false));
      return;
    }
    hideAlert.run(() => {
      setReview("hide");
    });
  }, [hideAlert, hideSaving, privacy, privacyScope, review]);
  const confirmHide = useCallback(async () => {
    if (!privacyScope || privacy.saving || hideSaving) return;
    setHideSaving(true);
    await privacy.setAssetHidden(privacyScope, true);
    if (focused.current) {
      setHideSaving(false);
      setReview(undefined);
      hideAlert.release();
    }
  }, [hideAlert, hideSaving, privacy, privacyScope]);
  const cancelReview = useCallback(() => {
    if (removing || hideSaving) return;
    setReview(undefined);
    removalAlert.release();
    hideAlert.release();
  }, [hideAlert, hideSaving, removalAlert, removing]);
  const goBack = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace("/assets");
  }, [router]);

  return (
    <>
      <WrenScreen
        actionShelf={
          detail?.canSend &&
          detail.networkEnabled &&
          isSendSupportedChain(detail.definition.chainId) ? (
            <WrenActionShelf>
              <WrenButton
                label={`Send ${detail.definition.symbol}`}
                onPress={() =>
                  navigateOnce({
                    pathname: "/send",
                    params: {
                      asset: "erc20",
                      chainId: detail.definition.chainId,
                      contractAddress: detail.definition.contractAddress,
                    },
                  })
                }
              />
            </WrenActionShelf>
          ) : undefined
        }
        backDisabled={removing}
        onBack={goBack}
        refreshControl={
          detail ? (
            <RefreshControl
              colors={[wrenColors.gold]}
              onRefresh={() => {
                void load();
                portfolio.refresh();
              }}
              progressBackgroundColor={wrenColors.panelStrong}
              refreshing={loading || portfolio.phase === "loading"}
              tintColor={wrenColors.gold}
            />
          ) : undefined
        }
        title={definition?.symbol ?? "Token"}
      >
      {loading ? (
        <WrenStateView
          kind="loading"
          message="Reading token details on this device."
          title="Loading token…"
        />
      ) : !detail || !definition ? (
        <WrenStateView
          actionLabel={loadRetryable ? "Try again" : "Back to assets"}
          kind="error"
          message={message ?? "Token unavailable."}
          onAction={() => {
            if (loadRetryable) void load();
            else router.replace("/assets");
          }}
          title="Token unavailable"
        />
      ) : (
        <View style={styles.flow}>
          <View style={styles.hero}>
            <AssetMark
              chainId={definition.chainId}
              contractAddress={definition.contractAddress}
              symbol={definition.symbol}
            />
            <View style={styles.heroCopy}>
              <Text style={styles.network}>{detail.networkName}</Text>
              <Text style={styles.name}>{definition.name}</Text>
              <Text style={styles.symbol}>{definition.symbol}</Text>
            </View>
          </View>
          <View
            accessibilityLiveRegion="polite"
            accessibilityState={{ busy: portfolio.phase === "loading" }}
            style={styles.balanceGroup}
          >
            <Text style={styles.balance}>
              {privacy.accountValuesHidden
                ? MASKED_BALANCE_VALUE
                : selectedBalance?.phase === "ready"
                ? formatAssetAmount(
                    selectedBalance.snapshot.baseUnits,
                    definition.decimals,
                    definition.symbol,
                  )
                : portfolio.phase === "loading"
                  ? "Reading balance…"
                  : portfolio.phase === "ready" && !selectedNetworkMatches
                    ? `Switch to ${detail.networkName} to load`
                    : "Balance unavailable"}
            </Text>
            {selectedBalance?.phase === "ready" ? (
              <Text style={styles.anchor}>
                Block {String(selectedBalance.snapshot.anchor.number)}
              </Text>
            ) : null}
            {portfolio.phase === "error" ? (
              <View style={styles.inlineError}>
                <Text accessibilityRole="alert" style={styles.error}>
                  {portfolio.message}
                </Text>
                <WrenButton
                  label="Try again"
                  onPress={portfolio.refresh}
                  variant="secondary"
                />
              </View>
            ) : null}
          </View>

          <View style={styles.section}>
            <AssetSectionLabel>Token details</AssetSectionLabel>
            <WrenFilmFrame seed={2}>
              <WrenSunkenWell style={styles.facts}>
                <AssetFact
                  label="Contract"
                  mono
                  value={definition.contractAddress}
                />
                <AssetFact
                  label="Decimals"
                  value={String(definition.decimals)}
                />
              </WrenSunkenWell>
            </WrenFilmFrame>
          </View>
          <WrenButton
            label={copyFeedback ? "Contract copied" : "Copy contract"}
            onPress={() => void copyContract()}
            variant="secondary"
          />
          {copyFeedback ? (
            <Text accessibilityLiveRegion="polite" style={styles.visuallyHidden}>
              Contract address copied.
            </Text>
          ) : null}

          {detail.kind === "custom" ? (
            <View style={styles.section}>
              <AssetSectionLabel>Added to Wren</AssetSectionLabel>
              <WrenFilmFrame seed={4}>
                <WrenSunkenWell style={styles.facts}>
                <AssetFact
                  label="Observed block"
                  mono
                  value={String(detail.record.observation.anchor.number)}
                />
                <AssetFact
                  label="Added"
                  value={new Date(
                    detail.record.userAcceptedAtMs,
                  ).toLocaleString()}
                />
                </WrenSunkenWell>
              </WrenFilmFrame>
            </View>
          ) : (
            <View style={styles.section}>
              <AssetSectionLabel>Discovery</AssetSectionLabel>
              <WrenFilmFrame seed={5}>
                <WrenSunkenWell style={styles.facts}>
                <AssetFact label="Source" value="Wren reviewed catalog" />
                <AssetFact
                  label="Catalog revision"
                  value={String(detail.catalog.catalogRevision)}
                />
                </WrenSunkenWell>
              </WrenFilmFrame>
            </View>
          )}
          <View style={styles.sourceNote}>
            <WrenEvidenceText
              trust={detail.kind === "custom" ? "configured-rpc" : "reviewed"}
            >
              {detail.kind === "custom"
                ? "Contract-reported through your configured RPC"
                : "Reviewed discovery candidate"}
            </WrenEvidenceText>
            <Text style={styles.note}>
              {detail.kind === "custom"
                ? "Name and symbol were read from this contract through your RPC. They are not verified by Wren."
                : "Wren only shows this bundled candidate after your configured RPC reports a nonzero balance for the selected account."}
            </Text>
          </View>
          {!selectedNetworkMatches && portfolio.phase === "ready" ? (
            <Text style={styles.note}>
              {detail.networkEnabled
                ? `Switch to ${detail.networkName} to read this balance.`
                : `Enable ${detail.networkName} to read this balance.`}
            </Text>
          ) : null}
          {message ? (
            <Text accessibilityRole="alert" style={styles.errorInline}>
              {message}
            </Text>
          ) : null}
          {privacy.error ? (
            <Text accessibilityRole="alert" style={styles.errorInline}>
              {privacy.error}
            </Text>
          ) : null}
          {privacyScope ? (
            <WrenButton
              busy={privacy.saving}
              busyLabel="Saving…"
              label={
                privacy.hiddenAssetIds.has(privacyScope.assetId)
                  ? "Show token"
                  : "Hide token"
              }
              onPress={changeTokenVisibility}
              ref={visibilityLauncherRef}
              variant="secondary"
            />
          ) : null}
          {detail.kind === "custom" ? (
            <View style={styles.removeAction}>
              <WrenButton
                busy={removing}
                busyLabel="Removing…"
                label="Remove local token"
                onPress={remove}
                ref={removalLauncherRef}
                variant="danger"
              />
            </View>
          ) : null}
        </View>
      )}
      </WrenScreen>
      <WrenReviewOverlay
        confirmLabel={review === "remove" ? "Remove token" : "Hide token"}
        consequence={
          review === "remove"
            ? "This removes only Wren’s local token record. It does not move or change on-chain assets."
            : "The token stays hidden until you show it again. On-chain assets are not affected."
        }
        kind={review === "remove" ? "destructive" : "review"}
        onCancel={cancelReview}
        onConfirm={review === "remove" ? confirmRemove : () => void confirmHide()}
        pending={review === "remove" ? removing : hideSaving}
        pendingLabel={review === "remove" ? "Removing…" : "Hiding…"}
        restoreFocusRef={
          review === "remove" ? removalLauncherRef : visibilityLauncherRef
        }
        title={`${review === "remove" ? "Remove" : "Hide"} ${definition?.symbol ?? "token"}?`}
        visible={review !== undefined}
      />
    </>
  );
}

const styles = StyleSheet.create({
  flow: { gap: wrenSpace[6] },
  hero: {
    alignItems: "center",
    flexDirection: "row",
    gap: wrenSpace[3],
    minHeight: 64,
  },
  heroCopy: { flex: 1, minWidth: 0 },
  network: {
    ...wrenTextStyles.caption,
    color: wrenColors.textMuted,
    textTransform: "uppercase",
  },
  name: {
    ...wrenTextStyles.heading,
    marginTop: 2,
  },
  symbol: {
    ...wrenTextStyles.small,
    color: wrenColors.textSecondary,
    marginTop: 2,
  },
  balanceGroup: { gap: 2 },
  inlineError: { alignItems: "flex-start", gap: wrenSpace[2], marginTop: wrenSpace[2] },
  error: { ...wrenTextStyles.small, color: wrenColors.danger },
  balance: {
    ...wrenTextStyles.heading,
    fontFamily: wrenTextStyles.mono.fontFamily,
  },
  anchor: {
    ...wrenTextStyles.mono,
    color: wrenColors.textMuted,
  },
  section: { gap: wrenSpace[3] },
  facts: {
    paddingHorizontal: wrenSpace[3],
  },
  sourceNote: { gap: wrenSpace[2] },
  visuallyHidden: {
    height: 1,
    opacity: 0,
    position: "absolute",
    width: 1,
  },
  note: {
    ...wrenTextStyles.small,
    color: wrenColors.textMuted,
  },
  errorInline: {
    ...wrenTextStyles.small,
    color: wrenColors.danger,
    marginTop: wrenSpace[4],
  },
  removeAction: { marginTop: wrenSpace[2] },
});
