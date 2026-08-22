import type { ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";

import {
  wrenColors,
  wrenFonts,
  wrenRadii,
  wrenShadows,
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
      <View style={styles.options}>{children}</View>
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
    letterSpacing: 0.2,
    textTransform: "uppercase",
  },
  options: {
    ...wrenShadows.control,
    backgroundColor: wrenColors.card,
    borderColor: wrenColors.borderSubtle,
    borderRadius: wrenRadii.emphasized,
    borderWidth: 1,
    gap: wrenSpace[1],
    paddingHorizontal: wrenSpace[3],
    paddingVertical: wrenSpace[1],
  },
  icon: {
    alignItems: "center",
    backgroundColor: wrenColors.goldSoft,
    borderRadius: wrenRadii.control,
    height: 36,
    justifyContent: "center",
    width: 36,
  },
  working: { ...wrenTextStyles.caption, color: wrenColors.textMuted },
});
