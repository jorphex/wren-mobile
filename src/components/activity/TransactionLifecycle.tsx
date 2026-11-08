import { StyleSheet, Text, View } from "react-native";

import type { ActivityDetail } from "../../application/activityDetail";
import type { TransactionReplacementAttempt } from "../../adapters/sqlite/transactionReplacement";
import {
  useWrenLargeTextLayout,
  wrenColors,
  wrenFonts,
  wrenSpace,
  wrenTextStyles,
} from "../../design/wren";
import { WrenFilmFrame, WrenSunkenWell } from "../WrenSurface";
import { WrenIcon } from "../WrenIcon";
import {
  transactionLifecyclePresentation,
  replacementLifecyclePresentation,
  type TransactionLifecyclePresentation,
} from "./transactionLifecyclePresentation";

export function TransactionLifecycle({
  chainName,
  confirmations,
  replacement,
  status,
}: Readonly<{
  chainName: string;
  confirmations: bigint | null;
  replacement?: TransactionReplacementAttempt | undefined;
  status: ActivityDetail["status"];
}>) {
  const largeText = useWrenLargeTextLayout();
  const presentation = replacement
    ? replacementLifecyclePresentation(replacement)
    : transactionLifecyclePresentation(status, chainName, confirmations);
  const tone = toneColor(presentation.tone);
  const accessibilityLabel = `Transaction progress. ${presentation.title}. ${presentation.detail} ${presentation.steps
    .map((step, index) => `${step}: ${stepState(index, presentation.position)}`)
    .join(". ")}.`;

  return (
    <WrenFilmFrame seed={4}>
      <WrenSunkenWell style={styles.well}>
        <View
          accessibilityLabel={accessibilityLabel}
          accessibilityLiveRegion="polite"
          accessibilityRole="summary"
        >
          <View style={styles.statusLead}>
            <View style={styles.statusMark}>
              <WrenIcon
                color={tone}
                name={
                  presentation.tone === "success"
                    ? "check"
                    : presentation.tone === "danger"
                      ? "failed"
                      : presentation.tone === "warning"
                        ? "alert"
                        : "clock"
                }
                size={23}
              />
            </View>
            <View style={styles.copy}>
              <Text style={[styles.title, { color: tone }]}>
                {presentation.title}
              </Text>
              <Text style={styles.detail}>{presentation.detail}</Text>
            </View>
          </View>
          <View
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={[styles.steps, largeText && styles.stepsLarge]}
          >
            {presentation.steps.map((step, index) => {
              const reached = index <= presentation.position;
              const current = index === presentation.position;
              return (
                <View
                  key={step}
                  style={[styles.step, largeText && styles.stepLarge]}
                >
                  {index > 0 ? (
                    <View
                      style={[
                        styles.line,
                        largeText && styles.lineLarge,
                        index <= presentation.position && {
                          backgroundColor: tone,
                        },
                      ]}
                    />
                  ) : null}
                  <View
                    style={[
                      styles.marker,
                      reached && { backgroundColor: tone, borderColor: tone },
                      current && styles.markerCurrent,
                    ]}
                  />
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.stepLabel,
                      largeText && styles.stepLabelLarge,
                      reached && styles.stepLabelReached,
                      current && { color: tone },
                    ]}
                  >
                    {step}
                  </Text>
                </View>
              );
            })}
          </View>
        </View>
      </WrenSunkenWell>
    </WrenFilmFrame>
  );
}

function stepState(index: number, position: number): string {
  if (index < position) return "complete";
  if (index === position) return "current";
  return "next";
}

function toneColor(tone: TransactionLifecyclePresentation["tone"]): string {
  if (tone === "danger") return wrenColors.danger;
  if (tone === "success") return wrenColors.success;
  if (tone === "warning") return wrenColors.warning;
  if (tone === "muted") return wrenColors.textMuted;
  return wrenColors.gold;
}

const styles = StyleSheet.create({
  well: { gap: wrenSpace[4], padding: wrenSpace[4] },
  statusLead: {
    alignItems: "flex-start",
    flexDirection: "row",
    gap: wrenSpace[3],
  },
  statusMark: {
    alignItems: "center",
    justifyContent: "center",
    height: 42,
    width: 42,
    backgroundColor: wrenColors.panelStrong,
    borderRadius: 9,
  },
  copy: { gap: wrenSpace[1], flex: 1 },
  title: {
    ...wrenTextStyles.heading,
    fontFamily: wrenFonts.uiHeadingSemibold,
  },
  detail: { ...wrenTextStyles.small, color: wrenColors.textSecondary },
  steps: {
    flexDirection: "row",
    paddingTop: wrenSpace[2],
  },
  stepsLarge: { flexDirection: "column" },
  step: { alignItems: "center", flex: 1, minWidth: 0, position: "relative" },
  stepLarge: { flex: 0, flexDirection: "row", minHeight: 36 },
  line: {
    backgroundColor: wrenColors.border,
    height: 1,
    position: "absolute",
    right: "50%",
    top: 4,
    width: "100%",
  },
  lineLarge: {
    bottom: "50%",
    height: 36,
    left: 4,
    right: undefined,
    top: undefined,
    width: 1,
  },
  marker: {
    backgroundColor: wrenColors.inset,
    borderColor: wrenColors.borderStrong,
    borderRadius: 4,
    borderWidth: 1,
    height: 9,
    width: 9,
    zIndex: 1,
  },
  markerCurrent: { transform: [{ scale: 1.2 }] },
  stepLabel: {
    ...wrenTextStyles.caption,
    color: wrenColors.textDisabled,
    marginTop: wrenSpace[2],
    textAlign: "center",
  },
  stepLabelReached: { color: wrenColors.textSecondary },
  stepLabelLarge: {
    marginLeft: wrenSpace[3],
    marginTop: 0,
    textAlign: "left",
  },
});
