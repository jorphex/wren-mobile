import { useEffect, useState, type ReactNode } from "react";
import type { StyleProp, ViewStyle } from "react-native";
import { Animated, Pressable, StyleSheet, Text, View } from "react-native";

import {
  useWrenLargeTextLayout,
  useWrenReducedMotion,
  wrenColors,
  wrenMotion,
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
  showChevron?: boolean;
  divided?: boolean;
  style?: StyleProp<ViewStyle>;
}>;

export function WrenListRow({
  accessibilityHint,
  accessibilityLabel,
  disabled = false,
  divided = true,
  leading,
  onPress,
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
        <Text style={styles.title}>{title}</Text>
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
    divided && styles.divided,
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
      accessibilityState={{ disabled }}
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
                  scale: pressProgress.interpolate({
                    inputRange: [0, 1],
                    outputRange: [0.992, 1],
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
    minHeight: 64,
    paddingVertical: wrenSpace[3],
    width: "100%",
  },
  rowLargeText: {
    alignItems: "flex-start",
    flexWrap: "wrap",
    paddingVertical: wrenSpace[4],
  },
  divided: {
    borderBottomColor: wrenColors.borderSubtle,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  leading: {
    alignItems: "center",
    justifyContent: "center",
    minHeight: wrenTargets.action,
    width: 32,
  },
  copy: { flex: 1, gap: wrenSpace[1], minWidth: 0 },
  title: wrenTextStyles.body,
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
