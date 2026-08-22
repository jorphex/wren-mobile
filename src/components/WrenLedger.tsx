import type { PropsWithChildren, ReactNode } from "react";
import type { StyleProp, ViewStyle } from "react-native";
import { StyleSheet, Text, View } from "react-native";

import {
  useWrenLargeTextLayout,
  wrenColors,
  wrenFonts,
  wrenRadii,
  wrenShadows,
  wrenSpace,
  wrenTargets,
  wrenTextStyles,
} from "../design/wren";

export type WrenLedgerSectionProps = PropsWithChildren<{
  readonly title?: string;
  readonly accessory?: ReactNode;
  /** Use for notices and controls that need rhythm instead of row dividers. */
  readonly flow?: boolean;
  /** Actions or supporting copy that belongs after the grouped facts. */
  readonly footer?: ReactNode;
  readonly style?: StyleProp<ViewStyle>;
}>;

export type WrenListSectionProps = PropsWithChildren<{
  readonly title?: string;
  readonly accessory?: ReactNode;
  readonly footer?: ReactNode;
  readonly style?: StyleProp<ViewStyle>;
}>;

/** Repeated navigation and data rows grouped by rhythm, never by divider lines or cards. */
export function WrenListSection({
  accessory,
  children,
  footer,
  style,
  title,
}: WrenListSectionProps) {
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
      <View style={styles.listRows}>{children}</View>
      {footer ? <View style={styles.footer}>{footer}</View> : null}
    </View>
  );
}

/** A quiet grouped evidence surface with no repeated divider clutter. */
export function WrenLedgerSection({
  accessory,
  children,
  flow = false,
  footer,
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
      <View style={flow ? styles.flow : styles.rows}>{children}</View>
      {footer ? <View style={styles.footer}>{footer}</View> : null}
    </View>
  );
}

export type WrenFactRowProps = Readonly<{
  readonly label: string;
  readonly value: ReactNode;
  readonly detail?: string;
  readonly valueRole?: "text" | "technical";
  readonly emphasis?: "default" | "positive" | "warning" | "danger";
  readonly style?: StyleProp<ViewStyle>;
}>;

/** A readable label/value fact with enough room for long addresses and fees. */
export function WrenFactRow({
  detail,
  emphasis = "default",
  label,
  style,
  value,
  valueRole = "text",
}: WrenFactRowProps) {
  const largeText = useWrenLargeTextLayout();
  return (
    <View style={[styles.fact, largeText && styles.factLargeText, style]}>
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
              largeText && styles.valueLargeText,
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
    ...wrenShadows.control,
    backgroundColor: wrenColors.card,
    borderColor: wrenColors.borderSubtle,
    borderRadius: wrenRadii.emphasized,
    borderWidth: 1,
    gap: wrenSpace[1],
    overflow: "hidden",
    paddingHorizontal: wrenSpace[3],
  },
  listRows: { gap: wrenSpace[1] },
  flow: { gap: wrenSpace[3] },
  footer: { gap: wrenSpace[2], paddingTop: wrenSpace[2] },
  fact: {
    alignItems: "flex-start",
    flexDirection: "row",
    gap: wrenSpace[4],
    justifyContent: "space-between",
    minHeight: wrenTargets.action,
    paddingVertical: wrenSpace[2],
  },
  factLargeText: { flexDirection: "column", gap: wrenSpace[2] },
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
  valueLargeText: { textAlign: "left" },
  technicalValue: { fontFamily: wrenFonts.monoRegular },
  positiveValue: { color: wrenColors.success },
  warningValue: { color: wrenColors.warning },
  dangerValue: { color: wrenColors.danger },
});
