import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { RefreshControl, StyleSheet, Text, View } from "react-native";

import {
  formatEarnBaseUnits,
  formatUntrustedEarnPercent,
  formatUntrustedEarnRisk,
  formatUntrustedEarnUsd,
} from "../../src/application/earnReadOnlyCatalog";
import {
  EarnAccountSelector,
  EarnFact,
  EarnNotice,
  EarnSection,
} from "../../src/components/earn/EarnPrimitives";
import { useEarnCatalog } from "../../src/components/earn/useEarnCatalog";
import { useEarnPosition } from "../../src/components/earn/useEarnPosition";
import { WrenEvidenceText } from "../../src/components/WrenEvidenceText";
import { WrenScreen } from "../../src/components/WrenScreen";
import { WrenStateView } from "../../src/components/WrenStateView";
import { AssetMark } from "../../src/components/assets/AssetMark";
import { getEarnVariants, getEarnVault } from "../../src/domain/earn";
import type {
  EarnPositionCooldown,
  EarnVaultPositionSnapshot,
} from "../../src/domain/earnPosition";
import { wrenColors, wrenSpace, wrenTextStyles } from "../../src/design/wren";

export default function EarnVaultDetailScreen() {
  const router = useRouter();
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
    item?.metadata?.eligibility === "eligible"
      ? item.metadata.observation
      : null;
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
      subtitle={`${vault.chainName} · view only`}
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
                label="Risk"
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
                  router.push({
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
              />
            </>
          )}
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
          <EarnFact label="Built into Wren" value="Catalog version 2" />
        </EarnSection>

        <Text style={styles.boundary}>
          View only · no approvals, transactions, signing, or broadcasting.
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
}) {
  if (state === "no-account") {
    return <EarnNotice text="Add an account to read this position." />;
  }
  if (state === "network-unavailable") {
    return (
      <EarnNotice text="This network is off. Position data was not requested." />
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
      {snapshot.hasPosition
        ? snapshot.variants.map((variant) => {
            const policy = policies.find(({ id }) => id === variant.id);
            if (!policy) return null;
            return (
              <View key={variant.id} style={styles.variantBlock}>
                <EarnFact
                  label={variantLabel(vaultId, variant.id, policy.name)}
                  mono
                  value={`${formatEarnBaseUnits(
                    variant.assetsBaseUnits,
                    policy.asset.decimals,
                  )} ${policy.asset.symbol}`}
                />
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
      {!snapshot.hasPosition ? (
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
    return <EarnFact label="Cooldown" value="None" />;
  }
  return (
    <>
      <EarnFact label="Cooldown" value={cooldownLabel(cooldown.status)} />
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

function formatUnixSeconds(value: bigint): string {
  const milliseconds = value * 1_000n;
  if (milliseconds > 8_640_000_000_000_000n) {
    return `Unix ${value.toString()}`;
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
