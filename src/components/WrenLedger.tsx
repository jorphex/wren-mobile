import {
  Children,
  Fragment,
  isValidElement,
  type PropsWithChildren,
  type ReactNode,
} from "react";
import type { StyleProp, ViewStyle } from "react-native";
import { StyleSheet, Text, View } from "react-native";

import {
  useWrenLargeTextLayout,
  wrenColors,
  wrenFonts,
  wrenSpace,
  wrenTargets,
  wrenTextStyles,
} from "../design/wren";
import { WrenFilmFrame } from "./WrenSurface";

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

export type WrenFormSectionProps = PropsWithChildren<{
  readonly title: string;
  readonly accessory?: ReactNode;
  readonly footer?: ReactNode;
  readonly style?: StyleProp<ViewStyle>;
}>;

function sectionFilmSeed(title: string | undefined): number {
  if (!title) return 0;
  return [...title].reduce(
    (total, character) => total + character.charCodeAt(0),
    0,
  );
}

function flattenRows(children: ReactNode): ReactNode[] {
  return Children.toArray(children).flatMap((child) =>
    isValidElement<{ children?: ReactNode }>(child) && child.type === Fragment
      ? flattenRows(child.props.children)
      : [child],
  );
}

function GroupedRows({ children }: PropsWithChildren) {
  return flattenRows(children).map((child, index) => (
    <View
      key={index}
      style={[styles.rowSlot, index > 0 && styles.rowSeparated]}
    >
      {child}
    </View>
  ));
}

/** Perch's single-card navigation/data collection with quiet row hairlines. */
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
      <WrenFilmFrame
        contentStyle={styles.collection}
        seed={sectionFilmSeed(title)}
      >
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
            {accessory ? (
              <View style={styles.accessory}>{accessory}</View>
            ) : null}
          </View>
        ) : null}
        <GroupedRows>{children}</GroupedRows>
      </WrenFilmFrame>
      {footer ? <View style={styles.footer}>{footer}</View> : null}
    </View>
  );
}

/** Related inputs in one bounded Perch form card. */
export function WrenFormSection({
  accessory,
  children,
  footer,
  style,
  title,
}: WrenFormSectionProps) {
  const largeText = useWrenLargeTextLayout();
  return (
    <View style={[styles.section, style]}>
      <WrenFilmFrame
        contentStyle={styles.collection}
        seed={sectionFilmSeed(title)}
      >
        <View
          style={[styles.sectionHeader, largeText && styles.headerLargeText]}
        >
          <Text accessibilityRole="header" style={styles.sectionTitle}>
            {title}
          </Text>
          {accessory ? <View style={styles.accessory}>{accessory}</View> : null}
        </View>
        <View style={styles.formFlow}>{children}</View>
      </WrenFilmFrame>
      {footer ? <View style={styles.footer}>{footer}</View> : null}
    </View>
  );
}

/** Bounded review/evidence facts; unlike ordinary lists, these keep one card. */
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
      {flow && (title || accessory) ? (
        <View
          style={[
            styles.sectionHeader,
            styles.flowHeader,
            largeText && styles.headerLargeText,
          ]}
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
      {flow ? (
        <View style={styles.flow}>{children}</View>
      ) : (
        <WrenFilmFrame seed={sectionFilmSeed(title)}>
          {title || accessory ? (
            <View
              style={[
                styles.sectionHeader,
                largeText && styles.headerLargeText,
              ]}
            >
              {title ? (
                <Text accessibilityRole="header" style={styles.sectionTitle}>
                  {title}
                </Text>
              ) : (
                <View />
              )}
              {accessory ? (
                <View style={styles.accessory}>{accessory}</View>
              ) : null}
            </View>
          ) : null}
          <GroupedRows>{children}</GroupedRows>
        </WrenFilmFrame>
      )}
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
    minHeight: 32,
    paddingBottom: wrenSpace[1],
    paddingHorizontal: wrenSpace[3],
    paddingTop: wrenSpace[3],
  },
  flowHeader: { paddingHorizontal: 0 },
  headerLargeText: { alignItems: "flex-start", flexDirection: "column" },
  sectionTitle: {
    color: wrenColors.textMuted,
    fontFamily: wrenFonts.uiSemibold,
    fontSize: 12,
    letterSpacing: 1.4,
    lineHeight: 16,
    textTransform: "uppercase",
  },
  accessory: { flexShrink: 1 },
  flow: { gap: wrenSpace[3] },
  formFlow: {
    gap: wrenSpace[3],
    paddingBottom: wrenSpace[3],
    paddingHorizontal: wrenSpace[3],
    paddingTop: wrenSpace[2],
  },
  collection: { minWidth: 0 },
  rowSlot: { minWidth: 0 },
  rowSeparated: { borderTopColor: wrenColors.separator, borderTopWidth: 1 },
  footer: { gap: wrenSpace[2], paddingTop: wrenSpace[2] },
  fact: {
    alignItems: "flex-start",
    flexDirection: "row",
    gap: wrenSpace[4],
    justifyContent: "space-between",
    minHeight: wrenTargets.action,
    paddingHorizontal: wrenSpace[3],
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
