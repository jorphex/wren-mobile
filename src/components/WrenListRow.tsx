import { useEffect, useState, type ReactNode } from "react";
import type { StyleProp, ViewStyle } from "react-native";
import { Animated, Pressable, StyleSheet, Text, View } from "react-native";

import {
  useWrenLargeTextLayout,
  useWrenReducedMotion,
  wrenColors,
  wrenFonts,
  wrenMotion,
  wrenSelectedSurface,
  wrenSpace,
  wrenTargets,
  wrenTextStyles,
} from "../design/wren";
import { WrenIcon } from "./WrenIcon";

export type WrenListRowProps = Readonly<{
  title: string;
  subtitle?: string;
  leading?: ReactNode;
  trailing?: ReactNode;
  onPress?: () => void;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  disabled?: boolean;
  selected?: boolean;
  showChevron?: boolean;
  style?: StyleProp<ViewStyle>;
}>;

export function WrenListRow({
  accessibilityHint,
  accessibilityLabel,
  disabled = false,
  leading,
  onPress,
  selected = false,
  showChevron = Boolean(onPress),
  style,
  subtitle,
  title,
  trailing,
}: WrenListRowProps) {
  const largeText = useWrenLargeTextLayout();
  const reduceMotion = useWrenReducedMotion();
  const [pressProgress] = useState(() => new Animated.Value(1));
  const animatePress = (toValue: number) => {
    pressProgress.stopAnimation();
    if (reduceMotion) {
      pressProgress.setValue(1);
      return;
    }
    Animated.timing(pressProgress, {
      duration: wrenMotion.fast,
      toValue,
      useNativeDriver: true,
    }).start();
  };
  useEffect(
    () => () => {
      pressProgress.stopAnimation();
    },
    [pressProgress],
  );
  const body = (
    <>
      {leading ? (
        <View accessibilityElementsHidden style={styles.leading}>
          {leading}
        </View>
      ) : null}
      <View style={styles.copy}>
        <Text style={[styles.title, selected && styles.titleSelected]}>
          {title}
        </Text>
        {subtitle ? <Text style={styles.subtitle}>{subtitle}</Text> : null}
      </View>
      {trailing || showChevron ? (
        <View
          style={[
            styles.endSlot,
            largeText && styles.endSlotLargeText,
            largeText && Boolean(leading) && styles.endSlotLargeTextLeading,
            largeText && !trailing && styles.endSlotLargeTextChevronOnly,
          ]}
        >
          {trailing ? <View style={styles.trailing}>{trailing}</View> : null}
          {showChevron ? (
            <WrenIcon
              accessibilityElementsHidden
              color={wrenColors.textMuted}
              name="chevron-right"
              size={18}
            />
          ) : null}
        </View>
      ) : null}
    </>
  );
  const rowStyle = [
    styles.row,
    selected && styles.rowSelected,
    largeText && styles.rowLargeText,
  ];

  if (!onPress) return <View style={[rowStyle, style]}>{body}</View>;
  return (
    <Pressable
      accessibilityHint={accessibilityHint}
      accessibilityLabel={
        accessibilityLabel ?? [title, subtitle].filter(Boolean).join(", ")
      }
      accessibilityRole="button"
      accessibilityState={{ disabled, selected }}
      disabled={disabled}
      onPress={onPress}
      onPressIn={() => animatePress(0)}
      onPressOut={() => animatePress(1)}
      style={style}
    >
      {({ pressed }) => (
        <Animated.View
          style={[
            rowStyle,
            disabled && styles.disabled,
            pressed && styles.pressed,
            !reduceMotion && {
              opacity: pressProgress.interpolate({
                inputRange: [0, 1],
                outputRange: [0.78, 1],
              }),
              transform: [
                {
                  translateY: pressProgress.interpolate({
                    inputRange: [0, 1],
                    outputRange: [1, 0],
                  }),
                },
              ],
            },
          ]}
        >
          {body}
        </Animated.View>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  row: {
    alignItems: "center",
    flexDirection: "row",
    gap: wrenSpace[3],
    minHeight: 56,
    paddingHorizontal: wrenSpace[2],
    paddingVertical: wrenSpace[2],
    width: "100%",
  },
  rowSelected: { ...wrenSelectedSurface },
  rowLargeText: {
    alignItems: "flex-start",
    flexWrap: "wrap",
    minHeight: 64,
    paddingVertical: wrenSpace[3],
  },
  leading: {
    alignItems: "center",
    justifyContent: "center",
    minHeight: wrenTargets.action,
    width: 32,
  },
  copy: { flex: 1, gap: wrenSpace[1], minWidth: 0 },
  title: wrenTextStyles.body,
  titleSelected: { fontFamily: wrenFonts.uiMedium },
  subtitle: {
    ...wrenTextStyles.small,
    color: wrenColors.textMuted,
  },
  endSlot: {
    alignItems: "center",
    flexDirection: "row",
    flexShrink: 1,
    gap: wrenSpace[2],
  },
  endSlotLargeText: {
    flexBasis: "100%",
    justifyContent: "space-between",
  },
  endSlotLargeTextLeading: {
    paddingLeft: 44,
  },
  endSlotLargeTextChevronOnly: {
    justifyContent: "flex-end",
  },
  trailing: { alignItems: "flex-end", flexShrink: 1 },
  disabled: { opacity: 0.48 },
  pressed: {
    backgroundColor: wrenColors.hover,
  },
});
