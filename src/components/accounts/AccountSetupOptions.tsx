import { Children, type ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";

import {
  wrenColors,
  wrenFonts,
  wrenSpace,
  wrenTextStyles,
} from "../../design/wren";
import { WrenIcon, type WrenIconName } from "../WrenIcon";
import { WrenListRow } from "../WrenListRow";

export function AccountSetupGroup({
  children,
  title,
}: Readonly<{ children: ReactNode; title: string }>) {
  return (
    <View style={styles.group}>
      <Text accessibilityRole="header" style={styles.groupTitle}>
        {title}
      </Text>
      <View>
        {Children.toArray(children).map((child, index) => (
          <View key={index} style={index > 0 ? styles.optionSpaced : undefined}>
            {child}
          </View>
        ))}
      </View>
    </View>
  );
}

export function AccountSetupOption({
  disabled = false,
  icon,
  onPress,
  subtitle,
  title,
  working = false,
}: Readonly<{
  disabled?: boolean;
  icon: WrenIconName;
  onPress: () => void;
  subtitle: string;
  title: string;
  working?: boolean;
}>) {
  return (
    <WrenListRow
      accessibilityLabel={`${title}, ${subtitle}`}
      {...(working
        ? { accessibilityHint: "A protected native flow is opening" }
        : {})}
      disabled={disabled}
      leading={
        <View style={styles.icon}>
          <WrenIcon color={wrenColors.gold} name={icon} size={19} />
        </View>
      }
      leadingTreatment="flat"
      onPress={onPress}
      subtitle={subtitle}
      title={title}
      trailing={
        working ? <Text style={styles.working}>Opening…</Text> : undefined
      }
    />
  );
}

const styles = StyleSheet.create({
  group: { gap: wrenSpace[2] },
  groupTitle: {
    ...wrenTextStyles.caption,
    color: wrenColors.textMuted,
    fontFamily: wrenFonts.uiSemibold,
    fontSize: 11,
    letterSpacing: 1.5,
    lineHeight: 15,
    textTransform: "uppercase",
  },
  optionSpaced: {
    borderTopColor: wrenColors.separator,
    borderTopWidth: 1,
  },
  icon: {
    alignItems: "center",
    justifyContent: "center",
  },
  working: { ...wrenTextStyles.caption, color: wrenColors.textMuted },
});
