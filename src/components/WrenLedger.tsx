import type { PropsWithChildren, ReactNode } from "react";
import type { StyleProp, ViewStyle } from "react-native";
import { StyleSheet, Text, View } from "react-native";

import {
  useWrenLargeTextLayout,
  wrenColors,
  wrenFonts,
  wrenSpace,
  wrenTextStyles,
} from "../design/wren";

export type WrenLedgerSectionProps = PropsWithChildren<{
  readonly title?: string;
  readonly accessory?: ReactNode;
  readonly style?: StyleProp<ViewStyle>;
}>;

/** A flat, divided section — intentionally not a floating card. */
export function WrenLedgerSection({
  accessory,
  children,
  style,
  title,
}: WrenLedgerSectionProps) {
  const largeText = useWrenLargeTextLayout();
  return (
    <View style={[styles.section, style]}>
      {title || accessory ? (
        <View
          style={[styles.sectionHeader, largeText && styles.headerLargeText]}
        >
          {title ? (
            <Text accessibilityRole="header" style={styles.sectionTitle}>
              {title}
            </Text>
          ) : (
            <View />
          )}
          {accessory ? <View style={styles.accessory}>{accessory}</View> : null}
        </View>
      ) : null}
      <View style={styles.rows}>{children}</View>
    </View>
  );
}

export type WrenFactRowProps = Readonly<{
  readonly label: string;
  readonly value: ReactNode;
  readonly detail?: string;
  readonly valueRole?: "text" | "technical";
  readonly emphasis?: "default" | "positive" | "warning" | "danger";
  readonly divided?: boolean;
  readonly style?: StyleProp<ViewStyle>;
}>;

/** A readable label/value fact with enough room for long addresses and fees. */
export function WrenFactRow({
  detail,
  divided = true,
  emphasis = "default",
  label,
  style,
  value,
  valueRole = "text",
}: WrenFactRowProps) {
  const largeText = useWrenLargeTextLayout();
  return (
    <View
      style={[
        styles.fact,
        divided && styles.divided,
        largeText && styles.factLargeText,
        style,
      ]}
    >
      <View style={styles.factLabel}>
        <Text style={styles.label}>{label}</Text>
        {detail ? <Text style={styles.detail}>{detail}</Text> : null}
      </View>
      <View
        style={[styles.valueGroup, largeText && styles.valueGroupLargeText]}
      >
        {typeof value === "string" || typeof value === "number" ? (
          <Text
            selectable={valueRole === "technical"}
            style={[
              styles.value,
              valueRole === "technical" && styles.technicalValue,
              emphasis !== "default" && styles[`${emphasis}Value`],
            ]}
          >
            {value}
          </Text>
        ) : (
          value
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  section: { gap: wrenSpace[2] },
  sectionHeader: {
    alignItems: "center",
    flexDirection: "row",
    gap: wrenSpace[3],
    justifyContent: "space-between",
    minHeight: 28,
  },
  headerLargeText: { alignItems: "flex-start", flexDirection: "column" },
  sectionTitle: {
    ...wrenTextStyles.caption,
    color: wrenColors.textMuted,
    fontFamily: wrenFonts.uiSemibold,
    letterSpacing: 0.2,
    textTransform: "uppercase",
  },
  accessory: { flexShrink: 1 },
  rows: {
    borderTopColor: wrenColors.borderSubtle,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  fact: {
    alignItems: "flex-start",
    flexDirection: "row",
    gap: wrenSpace[4],
    justifyContent: "space-between",
    minHeight: 56,
    paddingVertical: wrenSpace[3],
  },
  factLargeText: { flexDirection: "column", gap: wrenSpace[2] },
  divided: {
    borderBottomColor: wrenColors.borderSubtle,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  factLabel: { flex: 1, gap: wrenSpace[1], minWidth: 0 },
  label: { ...wrenTextStyles.body, color: wrenColors.textSecondary },
  detail: { ...wrenTextStyles.caption, color: wrenColors.textMuted },
  valueGroup: { alignItems: "flex-end", flexShrink: 1, maxWidth: "58%" },
  valueGroupLargeText: { alignItems: "flex-start", maxWidth: "100%" },
  value: {
    ...wrenTextStyles.body,
    color: wrenColors.textPrimary,
    textAlign: "right",
  },
  technicalValue: { fontFamily: wrenFonts.monoRegular },
  positiveValue: { color: wrenColors.success },
  warningValue: { color: wrenColors.warning },
  dangerValue: { color: wrenColors.danger },
});
