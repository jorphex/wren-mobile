import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useState } from "react";
import {
  Linking,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  View,
} from "react-native";

import {
  defaultEarnDisplayVariant,
  earnVariantObservation,
  earnVaultExternalUrls,
  formatEarnDuration,
  formatEarnBaseUnits,
  formatUntrustedEarnPercent,
  formatUntrustedEarnRisk,
  formatUntrustedEarnUsd,
  visibleEarnPositionVariants,
} from "../../src/application/earnReadOnlyCatalog";
import {
  EarnAccountSelector,
  EarnFact,
  EarnNotice,
  EarnSection,
} from "../../src/components/earn/EarnPrimitives";
import { useEarnCatalog } from "../../src/components/earn/useEarnCatalog";
import { useEarnPosition } from "../../src/components/earn/useEarnPosition";
import { EarnWorkflowActions } from "../../src/components/earn/EarnWorkflowActions";
import { WrenEvidenceText } from "../../src/components/WrenEvidenceText";
import { WrenScreen } from "../../src/components/WrenScreen";
import { WrenStateView } from "../../src/components/WrenStateView";
import { useSingleAction } from "../../src/components/useSingleAction";
import { useSingleNavigation } from "../../src/components/useSingleNavigation";
import { AssetMark } from "../../src/components/assets/AssetMark";
import {
  EARN_CATALOG_VERSION,
  getEarnVariants,
  getEarnVault,
  type EarnVariantId,
} from "../../src/domain/earn";
import type {
  EarnPositionCooldown,
  EarnVaultPositionSnapshot,
} from "../../src/domain/earnPosition";
import { wrenColors, wrenSpace, wrenTextStyles } from "../../src/design/wren";

export default function EarnVaultDetailScreen() {
  const router = useRouter();
  const externalLauncher = useSingleAction();
  const navigateOnce = useSingleNavigation();
  const params = useLocalSearchParams<{ id?: string | string[] }>();
  const vaultId =
    typeof params.id === "string" &&
    params.id.length <= 64 &&
    /^[a-z0-9-]+$/.test(params.id)
      ? params.id
      : "";
  const vault = getEarnVault(vaultId);
  const variants = vault ? getEarnVariants(vault.id) : undefined;
  const catalog = useEarnCatalog();
  const item = catalog.view?.items.find(
    ({ vault: candidate }) => candidate.id === vault?.id,
  );
  const position = useEarnPosition(
    catalog.selectedAccount,
    item?.chain ?? null,
    vault?.id ?? "",
  );
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [requestedVariant, setRequestedVariant] = useState<EarnVariantId>();
  const [externalError, setExternalError] = useState<string>();
  const positionObservedAt =
    position.phase === "ready" ? position.snapshot.retrievedAtMs : null;
  useEffect(() => {
    if (positionObservedAt === null) return;
    const timer = setInterval(() => setNowMs(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, [positionObservedAt]);
  const leaveDetail = () => {
    if (router.canGoBack()) router.back();
    else router.replace("/earn");
  };

  if (!vault || !variants) {
    return (
      <WrenScreen
        backLabel="Earn"
        onBack={leaveDetail}
        subtitle="Read only"
        title="Vault not found"
      >
        <WrenStateView
          actionLabel="Back to Earn"
          kind="error"
          message="This vault is not in Wren's local catalog."
          onAction={() => router.replace("/earn")}
          title="Unknown vault"
        />
      </WrenScreen>
    );
  }

  const observation =
    item && variants
      ? earnVariantObservation(
          item,
          variants.some(({ id }) => id === requestedVariant)
            ? requestedVariant
            : defaultEarnDisplayVariant(vault),
        )
      : null;
  const selectedVariant = variants.some(({ id }) => id === requestedVariant)
    ? requestedVariant!
    : defaultEarnDisplayVariant(vault);
  const externalUrls = earnVaultExternalUrls(vault, item?.chain ?? null);
  const lockedCooldown =
    position.phase === "ready"
      ? position.snapshot.variants.find(({ id }) => id === "locked")?.cooldown
      : null;
  const openExternal = (url: string) =>
    externalLauncher.run(async () => {
      setExternalError(undefined);
      try {
        await Linking.openURL(url);
      } catch {
        setExternalError("The external link could not be opened.");
      }
    });
  return (
    <WrenScreen
      backLabel="Earn"
      onBack={leaveDetail}
      refreshControl={
        <RefreshControl
          colors={[wrenColors.gold]}
          onRefresh={() => {
            catalog.refresh();
            position.refresh();
          }}
          refreshing={
            catalog.phase === "loading" ||
            catalog.metadataPhase === "loading" ||
            position.phase === "loading"
          }
          tintColor={wrenColors.gold}
        />
      }
      subtitle={`${vault.chainName} · position and actions`}
      title={vault.name}
    >
      <View style={styles.content}>
        <View style={styles.hero}>
          <AssetMark
            chainId={vault.chainId}
            contractAddress={vault.address}
            showChain={false}
            size="hero"
            symbol={vault.symbol}
          />
          <View style={styles.heroCopy}>
            <Text style={styles.heroNetwork}>{vault.chainName}</Text>
            <Text style={styles.heroAsset}>{vault.asset.symbol}</Text>
          </View>
        </View>
        <Text style={styles.description}>{vault.description}</Text>

        <EarnSection label="Yearn data">
          {vault.kind === "yvUSD" || vault.kind === "yBOLD" ? (
            <View style={styles.variantChoices}>
              <Text style={styles.variantHeading}>Choose how to earn</Text>
              {variants.map((variant) => {
                const selected = selectedVariant === variant.id;
                const variantObservation = earnVariantObservation(
                  item,
                  variant.id,
                );
                return (
                  <Pressable
                    accessibilityLabel={`${earnVariantTitle(vault.kind, variant.id)}, ${formatUntrustedEarnPercent(variantObservation?.apy.value ?? null)}`}
                    accessibilityRole="button"
                    accessibilityState={{ selected }}
                    key={variant.id}
                    onPress={() => setRequestedVariant(variant.id)}
                    style={({ pressed }) => [
                      styles.variantChoice,
                      selected && styles.variantChoiceSelected,
                      pressed && styles.pressed,
                    ]}
                  >
                    <Text style={styles.variantChoiceTitle}>
                      {earnVariantTitle(vault.kind, variant.id)}
                    </Text>
                    <Text style={styles.variantChoiceValue}>
                      {formatUntrustedEarnPercent(
                        variantObservation?.apy.value ?? null,
                      )}
                    </Text>
                    <Text style={styles.variantChoiceDescription}>
                      {earnVariantDescription(
                        vault.kind,
                        variant.id,
                        lockedCooldown,
                      )}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          ) : null}
          {observation ? (
            <>
              <EarnFact
                label={observation.apy.label}
                mono
                value={formatUntrustedEarnPercent(observation.apy.value)}
              />
              <EarnFact
                label="TVL"
                mono
                value={formatUntrustedEarnUsd(observation.tvlUsd)}
              />
              <EarnFact
                label={
                  selectedVariant === "locked"
                    ? "Underlying vault risk"
                    : "Risk"
                }
                value={
                  observation.riskLevel === null
                    ? "Unrated"
                    : `${formatUntrustedEarnRisk(observation.riskLevel)} · Yearn level ${observation.riskLevel}/5`
                }
              />
              <WrenEvidenceText trust="third-party">
                {`Yearn Kong · updated ${formatObservationTime(catalog.view?.metadataFetchedAtMs ?? null)} · APY is not a return guarantee`}
              </WrenEvidenceText>
            </>
          ) : catalog.metadataPhase === "loading" ? (
            <EarnNotice busy text="Fetching Yearn data…" />
          ) : catalog.metadataPhase === "suspended" ? (
            <EarnNotice text="Yearn data pauses in the background." />
          ) : (
            <EarnNotice text="APY, TVL, and risk are unavailable. Vault details remain local." />
          )}
          {vault.kind === "yBOLD" ? (
            <EarnNotice text="Deposits finish staked as ysyBOLD. Existing unstaked yBOLD is shown separately." />
          ) : null}
        </EarnSection>

        <EarnSection label="Position">
          {catalog.phase === "loading" ? (
            <EarnNotice busy text="Loading accounts and networks…" />
          ) : catalog.phase === "error" ? (
            <EarnNotice
              action={{ label: "Try again", onPress: catalog.refresh }}
              text="Accounts and networks are unavailable."
              tone="error"
            />
          ) : (
            <>
              <EarnAccountSelector
                onManage={() =>
                  navigateOnce({
                    pathname: "/",
                    params: { origin: "earn", sheet: "accounts" },
                  })
                }
                selected={catalog.selectedAccount}
              />
              {position.phase === "loading" ? (
                <Text style={styles.privacy}>
                  Your public address is being sent to your configured{" "}
                  {vault.chainName} RPC.
                </Text>
              ) : position.phase === "ready" || position.phase === "error" ? (
                <Text style={styles.privacy}>
                  This position request sent your public address to your
                  configured {vault.chainName} RPC.
                </Text>
              ) : null}
              <PositionState
                nowMs={nowMs}
                onRetry={position.refresh}
                snapshot={
                  position.phase === "ready" ? position.snapshot : undefined
                }
                state={position.phase}
                vaultId={vault.id}
                onManageNetworks={() => navigateOnce("/networks")}
              />
            </>
          )}
        </EarnSection>

        <EarnWorkflowActions
          account={catalog.selectedAccount}
          onRefresh={() => {
            catalog.refresh();
            position.refresh();
          }}
          snapshot={position.phase === "ready" ? position.snapshot : undefined}
          variantId={selectedVariant}
          vault={vault}
        />

        <EarnSection label="Risk and external references">
          <Text style={styles.riskDisclosure}>
            Yearn vaults involve smart-contract and strategy risk. APY and TVL
            are third-party observations, not guarantees.
          </Text>
          <Pressable
            accessibilityHint="Leaves Wren"
            accessibilityRole="link"
            onPress={() => openExternal(externalUrls.yearn)}
            style={({ pressed }) => [
              styles.externalLink,
              pressed && styles.pressed,
            ]}
          >
            <Text style={styles.externalLinkText}>
              View on Yearn (external)
            </Text>
          </Pressable>
          {externalUrls.explorer ? (
            <Pressable
              accessibilityHint="Leaves Wren"
              accessibilityRole="link"
              onPress={() => openExternal(externalUrls.explorer!)}
              style={({ pressed }) => [
                styles.externalLink,
                pressed && styles.pressed,
              ]}
            >
              <Text style={styles.externalLinkText}>
                View vault contract (external)
              </Text>
            </Pressable>
          ) : null}
          {externalError ? (
            <Text accessibilityRole="alert" style={styles.error}>
              {externalError}
            </Text>
          ) : null}
        </EarnSection>

        <EarnSection label="Technical details">
          <EarnFact label="Network" value={vault.chainName} />
          <EarnFact label="Asset" value={vault.asset.symbol} />
          <EarnFact label="Vault" mono selectable value={vault.address} />
          <EarnFact
            label="Asset contract"
            mono
            selectable
            value={vault.asset.address}
          />
          <EarnFact
            label="Built into Wren"
            value={`Catalog version ${EARN_CATALOG_VERSION}`}
          />
        </EarnSection>

        <Text style={styles.boundary}>
          {vault.chainId === "eip155:1"
            ? "Built-in vault rules apply. Every transaction opens a separate secure review."
            : "View only · no approvals, transactions, signing, or broadcasting."}
        </Text>
      </View>
    </WrenScreen>
  );
}

function PositionState({
  state,
  snapshot,
  onRetry,
  vaultId,
  nowMs,
  onManageNetworks,
}: {
  readonly state:
    | "no-account"
    | "network-unavailable"
    | "suspended"
    | "loading"
    | "ready"
    | "error";
  readonly snapshot: EarnVaultPositionSnapshot | undefined;
  readonly onRetry: () => void;
  readonly vaultId: string;
  readonly nowMs: number;
  readonly onManageNetworks: () => void;
}) {
  if (state === "no-account") {
    return <EarnNotice text="Add an account to read this position." />;
  }
  if (state === "network-unavailable") {
    return (
      <EarnNotice
        action={{ label: "Manage networks", onPress: onManageNetworks }}
        text="This network is off. Position data was not requested."
      />
    );
  }
  if (state === "suspended") {
    return (
      <EarnNotice text="Position reads pause while Wren is in the background." />
    );
  }
  if (state === "loading") {
    return (
      <EarnNotice busy text="Reading this position from your configured RPC…" />
    );
  }
  if (state === "error" || !snapshot) {
    return (
      <EarnNotice
        action={{ label: "Try again", onPress: onRetry }}
        text="Position data is unavailable. No partial RPC result is shown."
        tone="error"
      />
    );
  }

  const vault = getEarnVault(vaultId);
  const policies = getEarnVariants(vaultId) ?? [];
  const visibleVariants = visibleEarnPositionVariants(snapshot);
  const stale = nowMs - snapshot.retrievedAtMs > 5 * 60_000;
  return (
    <>
      {stale ? (
        <EarnNotice
          text="Position data is over five minutes old. Pull to refresh."
          tone="warning"
        />
      ) : null}
      <EarnFact
        label="Wallet balance"
        mono
        value={`${formatEarnBaseUnits(
          snapshot.assetBalanceBaseUnits,
          vault?.asset.decimals ?? 0,
        )} ${vault?.asset.symbol ?? ""}`}
      />
      {visibleVariants.length > 0
        ? visibleVariants.map((variant) => {
            const policy = policies.find(({ id }) => id === variant.id);
            if (!policy) return null;
            return (
              <View key={variant.id} style={styles.variantBlock}>
                {variant.sharesBaseUnits !== 0n ? (
                  <EarnFact
                    label={variantLabel(vaultId, variant.id, policy.name)}
                    mono
                    value={`${formatEarnBaseUnits(
                      variant.assetsBaseUnits,
                      policy.asset.decimals,
                    )} ${policy.asset.symbol}`}
                  />
                ) : null}
                {variant.sharesBaseUnits !== 0n ? (
                  <EarnFact
                    label="Vault shares"
                    mono
                    value={`${formatEarnBaseUnits(
                      variant.sharesBaseUnits,
                      policy.decimals,
                    )} ${policy.symbol}`}
                  />
                ) : null}
                {variant.cooldown ? (
                  <CooldownFacts
                    cooldown={variant.cooldown}
                    decimals={policy.decimals}
                    symbol={policy.symbol}
                  />
                ) : null}
              </View>
            );
          })
        : null}
      {visibleVariants.length === 0 ? (
        <EarnNotice text="No vault shares were found for this account." />
      ) : null}
      <EarnFact label="Block" mono value={snapshot.anchor.number.toString()} />
      <EarnFact
        label="Observed"
        value={new Date(snapshot.retrievedAtMs).toLocaleString()}
      />
      <WrenEvidenceText trust="configured-rpc">
        Balance, position, and cooldown
      </WrenEvidenceText>
    </>
  );
}

function CooldownFacts({
  cooldown,
  decimals,
  symbol,
}: {
  readonly cooldown: EarnPositionCooldown;
  readonly decimals: number;
  readonly symbol: string;
}) {
  if (cooldown.status === "none") {
    return (
      <>
        <EarnFact label="Cooldown" value="Not started" />
        <EarnFact
          label="Cooldown duration"
          value={formatEarnDuration(cooldown.cooldownDuration)}
        />
        <EarnFact
          label="Withdrawal window"
          value={formatEarnDuration(cooldown.withdrawalWindow)}
        />
      </>
    );
  }
  return (
    <>
      <EarnFact label="Cooldown" value={cooldownLabel(cooldown.status)} />
      <EarnNotice
        text={cooldownExplanation(cooldown.status)}
        tone={cooldown.status === "expired" ? "warning" : "neutral"}
      />
      <EarnFact
        label="Held shares"
        mono
        value={`${formatEarnBaseUnits(
          cooldown.sharesBaseUnits,
          decimals,
        )} ${symbol}`}
      />
      <EarnFact
        label="Cooldown ends"
        value={formatUnixSeconds(cooldown.cooldownEnd)}
      />
      <EarnFact
        label="Window ends"
        value={formatUnixSeconds(cooldown.windowEnd)}
      />
      <EarnFact
        label="Cooldown duration"
        value={formatEarnDuration(cooldown.cooldownDuration)}
      />
      <EarnFact
        label="Withdrawal window"
        value={formatEarnDuration(cooldown.withdrawalWindow)}
      />
    </>
  );
}

function variantLabel(vaultId: string, id: string, fallback: string): string {
  if (vaultId === "ethereum-yvusd") {
    return id === "locked" ? "Locked" : "Flexible";
  }
  if (vaultId === "ethereum-ybold") {
    return id === "staked" ? "Staked" : "Unstaked";
  }
  return fallback;
}

function earnVariantTitle(kind: string, id: EarnVariantId): string {
  if (kind === "yBOLD") return id === "direct" ? "Stake yBOLD" : "BOLD zap";
  return id === "locked" ? "Locked" : "Flexible";
}

function earnVariantDescription(
  kind: string,
  id: EarnVariantId,
  cooldown: EarnPositionCooldown | null | undefined,
): string {
  if (kind === "yBOLD") {
    return id === "direct"
      ? "Stake existing yBOLD directly."
      : "Deposit BOLD through the fixed zap, or withdraw staked yBOLD.";
  }
  if (id !== "locked") return "Deposit and withdraw without a cooldown.";
  return cooldown
    ? `Higher displayed APY with a ${formatEarnDuration(cooldown.cooldownDuration)} cooldown and ${formatEarnDuration(cooldown.withdrawalWindow)} withdrawal window.`
    : "Higher displayed APY with a cooldown and a limited withdrawal window.";
}

function cooldownLabel(status: EarnPositionCooldown["status"]): string {
  switch (status) {
    case "none":
      return "None";
    case "cooling-down":
      return "Cooling down";
    case "withdrawal-window":
      return "Withdrawal window";
    case "expired":
      return "Window expired";
  }
}

function cooldownExplanation(status: EarnPositionCooldown["status"]): string {
  switch (status) {
    case "none":
      return "No locked shares are cooling down.";
    case "cooling-down":
      return "Locked shares are cooling down and are not yet in the withdrawal window.";
    case "withdrawal-window":
      return "The withdrawal window is open for these cooled-down shares.";
    case "expired":
      return "The withdrawal window expired. A new cooldown is required before withdrawal.";
  }
}

function formatUnixSeconds(value: bigint): string {
  const milliseconds = value * 1_000n;
  if (milliseconds > 8_640_000_000_000_000n) {
    return "Time outside supported range";
  }
  return new Date(Number(milliseconds)).toLocaleString();
}

function formatObservationTime(value: number | null): string {
  return value === null ? "time unavailable" : new Date(value).toLocaleString();
}

const styles = StyleSheet.create({
  content: { gap: wrenSpace[6] },
  hero: {
    alignItems: "center",
    flexDirection: "row",
    gap: wrenSpace[3],
  },
  heroCopy: { flex: 1, gap: 2 },
  heroNetwork: {
    ...wrenTextStyles.caption,
    color: wrenColors.textMuted,
    textTransform: "uppercase",
  },
  heroAsset: { ...wrenTextStyles.heading, color: wrenColors.textPrimary },
  description: {
    ...wrenTextStyles.small,
    color: wrenColors.textTertiary,
  },
  variantChoices: { gap: wrenSpace[2], marginBottom: wrenSpace[2] },
  variantHeading: {
    ...wrenTextStyles.small,
    color: wrenColors.textSecondary,
  },
  variantChoice: {
    borderColor: wrenColors.border,
    borderWidth: StyleSheet.hairlineWidth,
    gap: 3,
    minHeight: 76,
    padding: wrenSpace[3],
  },
  variantChoiceSelected: {
    backgroundColor: wrenColors.goldSoft,
    borderColor: wrenColors.gold,
  },
  variantChoiceTitle: {
    ...wrenTextStyles.small,
    color: wrenColors.textPrimary,
  },
  variantChoiceValue: {
    ...wrenTextStyles.mono,
    color: wrenColors.textPrimary,
  },
  variantChoiceDescription: {
    ...wrenTextStyles.caption,
    color: wrenColors.textTertiary,
  },
  riskDisclosure: {
    ...wrenTextStyles.small,
    color: wrenColors.textTertiary,
    marginBottom: wrenSpace[1],
  },
  externalLink: {
    alignItems: "flex-start",
    justifyContent: "center",
    minHeight: 44,
    paddingVertical: wrenSpace[2],
  },
  externalLinkText: {
    ...wrenTextStyles.small,
    color: wrenColors.gold,
    textDecorationLine: "underline",
  },
  error: { ...wrenTextStyles.small, color: wrenColors.danger },
  pressed: { opacity: 0.72 },
  privacy: {
    color: wrenColors.textMuted,
    fontFamily: wrenTextStyles.caption.fontFamily,
    fontSize: 12,
    lineHeight: 17,
    marginTop: wrenSpace[1],
  },
  variantBlock: { marginTop: wrenSpace[2] },
  boundary: {
    ...wrenTextStyles.small,
    color: wrenColors.textTertiary,
  },
});
