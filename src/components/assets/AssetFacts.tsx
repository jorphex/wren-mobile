import type { PropsWithChildren } from "react";
import { StyleSheet, Text, useWindowDimensions, View } from "react-native";

import {
  wrenColors,
  wrenFonts,
  wrenSpace,
  wrenTextScale,
  wrenTextStyles,
} from "../../design/wren";

export function AssetSectionLabel({ children }: PropsWithChildren) {
  return (
    <Text accessibilityRole="header" style={styles.sectionLabel}>
      {children}
    </Text>
  );
}

export function AssetFact({
  label,
  value,
  mono = false,
}: {
  readonly label: string;
  readonly value: string;
  readonly mono?: boolean;
}) {
  const { fontScale, width } = useWindowDimensions();
  const stacked = fontScale >= wrenTextScale.large || width < 360;
  return (
    <View style={[styles.fact, stacked && styles.factStacked]}>
      <Text accessibilityElementsHidden style={styles.factLabel}>
        {label}
      </Text>
      <Text
        accessibilityLabel={`${label}, ${value}`}
        selectable
        style={[
          styles.factValue,
          stacked && styles.factValueStacked,
          mono && styles.mono,
        ]}
      >
        {value}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  /* Mock section-label recipe, same as WrenLedger/WrenFormSection. */
  sectionLabel: {
    color: wrenColors.textMuted,
    fontFamily: wrenFonts.monoSemibold,
    fontSize: 12,
    letterSpacing: 1.4,
    lineHeight: 16,
    textTransform: "uppercase",
  },
  fact: {
    flexDirection: "row",
    gap: wrenSpace[4],
    minHeight: 44,
    paddingVertical: wrenSpace[3],
  },
  factStacked: { flexDirection: "column", gap: wrenSpace[1] },
  factLabel: {
    ...wrenTextStyles.small,
    color: wrenColors.textMuted,
    width: 84,
  },
  factValue: {
    ...wrenTextStyles.small,
    color: wrenColors.textPrimary,
    flex: 1,
    textAlign: "right",
  },
  factValueStacked: { textAlign: "left" },
  mono: { fontFamily: wrenFonts.monoRegular, fontSize: 12 },
});
