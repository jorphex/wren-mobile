import * as Clipboard from "expo-clipboard";
import * as Linking from "expo-linking";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useSQLiteContext } from "expo-sqlite";
import { useCallback, useRef, useState } from "react";
import { AppState, Pressable, StyleSheet, Text, View } from "react-native";

import { subscribeToAccountRegistry } from "../../../src/application/accountRegistry";
import { activityExplorerTransactionUrl } from "../../../src/application/activityDetailConvenience";
import { subscribeToChainRegistry } from "../../../src/application/chainRegistry";
import {
  readIncomingActivityDetail,
  type IncomingActivityDetail,
} from "../../../src/application/incomingActivityDetail";
import { wrenCopyFeedback } from "../../../src/components/WrenHaptics";
import { WrenButton } from "../../../src/components/WrenButton";
import { WrenIcon } from "../../../src/components/WrenIcon";
import {
  WrenFactRow,
  WrenLedgerSection,
} from "../../../src/components/WrenLedger";
import { WrenNotice } from "../../../src/components/WrenNotice";
import { WrenScreen } from "../../../src/components/WrenScreen";
import { WrenStateView } from "../../../src/components/WrenStateView";
import {
  useBalancePrivacyPresentation,
  MASKED_BALANCE_VALUE,
} from "../../../src/components/assets/useBalancePrivacyPresentation";
import { useSingleNavigation } from "../../../src/components/useSingleNavigation";
import { useWrenFocusEffect } from "../../../src/components/useWrenFocusEffect";
import {
  wrenColors,
  wrenFonts,
  wrenSpace,
  wrenTargets,
  wrenTextStyles,
} from "../../../src/design/wren";
import { networkPresentationName } from "../../../src/design/networkPresentation";
import { formatBaseUnits } from "../../../src/domain/balance";

const NO_SCOPES = Object.freeze([]);
type CopyLabel = "To" | "Token contract" | "Transaction hash";

export default function ReceivedTokenRoute() {
  const database = useSQLiteContext();
  const router = useRouter();
  const navigate = useSingleNavigation();
  const { receiptId: candidate } = useLocalSearchParams<{
    receiptId?: string | string[];
  }>();
  const receiptId = typeof candidate === "string" ? candidate : "";
  const privacy = useBalancePrivacyPresentation(database, NO_SCOPES);
  const [phase, setPhase] = useState<
    "loading" | "ready" | "missing" | "error" | "private"
  >("loading");
  const [detail, setDetail] = useState<IncomingActivityDetail>();
  const [feedback, setFeedback] = useState<string>();
  const [failure, setFailure] = useState<string>();
  const active = useRef(false);
  const generation = useRef(0);
  const currentDetail = useRef<IncomingActivityDetail | undefined>(undefined);
  const copyGeneration = useRef(0);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );

  const withdraw = useCallback(() => {
    generation.current += 1;
    copyGeneration.current += 1;
    currentDetail.current = undefined;
    if (copyTimer.current) clearTimeout(copyTimer.current);
    setDetail(undefined);
    setFeedback(undefined);
    setFailure(undefined);
    setPhase("private");
  }, []);

  const load = useCallback(async () => {
    if (!active.current || AppState.currentState !== "active") return;
    withdraw();
    const current = generation.current;
    setPhase("loading");
    try {
      const next = await readIncomingActivityDetail(database, receiptId);
      if (
        !active.current ||
        current !== generation.current ||
        AppState.currentState !== "active"
      )
        return;
      currentDetail.current = next ?? undefined;
      setDetail(currentDetail.current);
      setPhase(next ? "ready" : "missing");
    } catch {
      if (
        active.current &&
        current === generation.current &&
        AppState.currentState === "active"
      )
        setPhase("error");
    }
  }, [database, receiptId, withdraw]);

  useWrenFocusEffect(
    useCallback(() => {
      active.current = true;
      void load();
      const refresh = () => {
        withdraw();
        void load();
      };
      const accounts = subscribeToAccountRegistry(refresh);
      const chains = subscribeToChainRegistry(refresh);
      const app = AppState.addEventListener("change", (state) => {
        if (state !== "active") withdraw();
        else void load();
      });
      return () => {
        active.current = false;
        withdraw();
        accounts();
        chains();
        app.remove();
      };
    }, [load, withdraw]),
  );

  const copy = async (value: string, label: CopyLabel) => {
    if (
      !active.current ||
      !detail ||
      currentDetail.current !== detail ||
      AppState.currentState !== "active"
    )
      return;
    const current = generation.current;
    const copyRequest = ++copyGeneration.current;
    if (copyTimer.current) clearTimeout(copyTimer.current);
    setFeedback(undefined);
    setFailure(undefined);
    try {
      if (!(await Clipboard.setStringAsync(value)))
        throw new Error("clipboard-write-failed");
      if (
        !active.current ||
        current !== generation.current ||
        copyRequest !== copyGeneration.current ||
        AppState.currentState !== "active"
      )
        return;
      wrenCopyFeedback();
      setFeedback(`${label} copied`);
      copyTimer.current = setTimeout(() => setFeedback(undefined), 2_000);
    } catch {
      if (
        active.current &&
        current === generation.current &&
        copyRequest === copyGeneration.current &&
        AppState.currentState === "active"
      )
        setFailure("Could not copy. Try again.");
    }
  };

  const explorer = detail
    ? activityExplorerTransactionUrl(detail.explorer, detail.transactionHash)
    : undefined;
  const openExplorer = async () => {
    if (
      !active.current ||
      !explorer ||
      !detail ||
      currentDetail.current !== detail ||
      AppState.currentState !== "active"
    )
      return;
    const current = generation.current;
    setFailure(undefined);
    try {
      await Linking.openURL(explorer);
    } catch {
      if (
        active.current &&
        currentDetail.current === detail &&
        current === generation.current &&
        AppState.currentState === "active"
      )
        setFailure("The network explorer could not be opened. Try again.");
    }
  };
  const back = () =>
    router.canGoBack() ? router.back() : router.replace("/(tabs)/activity");
  const amount = privacy.accountValuesHidden
    ? MASKED_BALANCE_VALUE
    : detail
      ? detail.token
        ? `${formatBaseUnits(detail.amountBaseUnits, detail.token.decimals)} ${detail.token.symbol}`
        : `${detail.amountBaseUnits.toString()} token base units`
      : "";

  return (
    <WrenScreen onBack={back} title="Token received">
      {phase === "ready" && detail ? (
        <>
          <WrenLedgerSection title="Received">
            <View style={styles.amount}>
              <WrenIcon color={wrenColors.success} name="receive" size={24} />
              <Text
                selectable={!privacy.accountValuesHidden}
                style={styles.amountText}
              >
                {amount}
              </Text>
            </View>
            <WrenFactRow
              label="Network"
              value={networkPresentationName(
                detail.chainId,
                detail.networkName,
              )}
            />
          </WrenLedgerSection>
          <WrenLedgerSection title="Transfer">
            <CopyFact
              label="To"
              value={detail.accountAddress}
              feedback={feedback}
              onCopy={copy}
            />
            <CopyFact
              label="Token contract"
              value={detail.contractAddress}
              feedback={feedback}
              onCopy={copy}
            />
          </WrenLedgerSection>
          <WrenLedgerSection title="Recorded observation">
            <CopyFact
              label="Transaction hash"
              value={detail.transactionHash}
              feedback={feedback}
              onCopy={copy}
            />
            <WrenFactRow
              label="Block"
              value={detail.blockNumber.toString()}
              valueRole="technical"
            />
            <WrenFactRow
              label="Observed"
              value={new Date(detail.observedAt).toLocaleString()}
            />
          </WrenLedgerSection>
          <Text style={styles.provenance}>
            Saved from the configured RPC. Open the explorer for current network
            status.
          </Text>
          <View accessibilityLiveRegion="polite">
            {feedback ? <Text style={styles.feedback}>{feedback}</Text> : null}
            {failure ? (
              <WrenNotice
                title="Action unavailable"
                message={failure}
                tone="danger"
              />
            ) : null}
          </View>
          {detail.token ? (
            <WrenButton
              label="Open token"
              onPress={() => {
                if (
                  active.current &&
                  currentDetail.current === detail &&
                  AppState.currentState === "active"
                )
                  void navigate({
                    pathname: "/assets/[contractAddress]",
                    params: {
                      contractAddress: detail.contractAddress,
                      chainId: detail.chainId,
                    },
                  });
              }}
              variant="secondary"
            />
          ) : null}
          {explorer ? (
            <WrenButton
              label="View in explorer"
              onPress={() => void openExplorer()}
              variant="secondary"
            />
          ) : null}
        </>
      ) : (
        <WrenStateView
          title={
            phase === "loading"
              ? "Loading receipt…"
              : phase === "error"
                ? "Receipt unavailable"
                : phase === "private"
                  ? "Receipt hidden"
                  : "Receipt not found"
          }
          message={
            phase === "loading"
              ? "Reading the saved token transfer."
              : phase === "error"
                ? "The saved receipt could not be read. Try again."
                : phase === "private"
                  ? "Receipt details are hidden while Wren is inactive."
                  : "This receipt is not available for the selected account and network."
          }
          {...(phase === "loading"
            ? { kind: "loading" as const }
            : phase === "error"
              ? {
                  kind: "error" as const,
                  actionLabel: "Try again",
                  onAction: () => void load(),
                }
              : {})}
        />
      )}
    </WrenScreen>
  );
}

function CopyFact({
  label,
  value,
  feedback,
  onCopy,
}: {
  readonly label: CopyLabel;
  readonly value: string;
  readonly feedback: string | undefined;
  readonly onCopy: (value: string, label: CopyLabel) => Promise<void>;
}) {
  return (
    <View style={styles.copyFact}>
      <Text style={styles.copyLabel}>{label}</Text>
      <Pressable
        accessibilityLabel={`Copy ${label.toLowerCase()}: ${value}`}
        accessibilityRole="button"
        onPress={() => void onCopy(value, label)}
        style={({ pressed }) => [styles.copy, pressed && styles.pressed]}
      >
        <Text style={styles.technical}>{value}</Text>
        <WrenIcon
          color={wrenColors.textSecondary}
          name={feedback === `${label} copied` ? "check" : "copy"}
          size={16}
        />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  amount: {
    alignItems: "center",
    flexDirection: "row",
    gap: wrenSpace[3],
    padding: wrenSpace[4],
  },
  amountText: {
    ...wrenTextStyles.body,
    color: wrenColors.textPrimary,
    flex: 1,
    fontFamily: wrenFonts.monoRegular,
    fontSize: 22,
    lineHeight: 28,
  },
  copyFact: {
    paddingHorizontal: 14,
    paddingVertical: wrenSpace[2],
  },
  copyLabel: {
    ...wrenTextStyles.caption,
    color: wrenColors.textSecondary,
  },
  copy: {
    alignItems: "center",
    flexDirection: "row",
    gap: wrenSpace[2],
    minHeight: wrenTargets.action,
    paddingVertical: wrenSpace[2],
    width: "100%",
  },
  technical: {
    ...wrenTextStyles.body,
    color: wrenColors.textPrimary,
    flex: 1,
    fontFamily: wrenFonts.monoRegular,
  },
  pressed: { opacity: 0.62 },
  provenance: { ...wrenTextStyles.caption, color: wrenColors.textMuted },
  feedback: { ...wrenTextStyles.caption, color: wrenColors.success },
});
