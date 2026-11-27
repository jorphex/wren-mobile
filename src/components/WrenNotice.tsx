import type { ReactNode } from "react";
import type { StyleProp, ViewStyle } from "react-native";
import { StyleSheet, Text, View } from "react-native";

import {
  wrenColors,
  wrenRadii,
  wrenSpace,
  wrenTextStyles,
} from "../design/wren";
import { WrenIcon, type WrenIconName } from "./WrenIcon";

export type WrenNoticeTone =
  "info" | "success" | "warning" | "danger" | "pending" | "uncertain";

export type WrenNoticeProps = Readonly<{
  readonly title: string;
  readonly message?: string;
  readonly tone?: WrenNoticeTone;
  readonly children?: ReactNode;
  readonly trailing?: ReactNode;
  readonly style?: StyleProp<ViewStyle>;
}>;

const presentation: Record<
  WrenNoticeTone,
  Readonly<{ color: string; icon: WrenIconName; surface: string }>
> = {
  danger: {
    color: wrenColors.danger,
    icon: "failed",
    surface: wrenColors.dangerSoft,
  },
  info: { color: wrenColors.info, icon: "info", surface: wrenColors.infoSoft },
  pending: {
    color: wrenColors.warning,
    icon: "pending",
    surface: wrenColors.warningSoft,
  },
  success: {
    color: wrenColors.success,
    icon: "check",
    surface: wrenColors.successSoft,
  },
  uncertain: {
    color: wrenColors.warning,
    icon: "alert",
    surface: wrenColors.warningSoft,
  },
  warning: {
    color: wrenColors.warning,
    icon: "alert",
    surface: wrenColors.warningSoft,
  },
};

/** Inline, non-card status copy with a non-color icon and an honest state label. */
export function WrenNotice({
  children,
  message,
  style,
  title,
  tone = "info",
  trailing,
}: WrenNoticeProps) {
  const current = presentation[tone];
  const alert = tone === "danger" || tone === "warning" || tone === "uncertain";
  return (
    <View
      accessibilityLiveRegion={
        tone === "pending" || tone === "success" ? "polite" : undefined
      }
      accessibilityRole={alert ? "alert" : undefined}
      style={[styles.root, { backgroundColor: current.surface }, style]}
    >
      <WrenIcon
        accessibilityElementsHidden
        color={current.color}
        name={current.icon}
        size={18}
      />
      <View style={styles.copy}>
        <Text style={[styles.title, { color: current.color }]}>{title}</Text>
        {message ? <Text style={styles.message}>{message}</Text> : null}
        {children ? <View style={styles.children}>{children}</View> : null}
      </View>
      {trailing}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    alignItems: "flex-start",
    borderColor: wrenColors.borderSubtle,
    borderRadius: wrenRadii.control,
    borderWidth: 1,
    flexDirection: "row",
    gap: wrenSpace[3],
    padding: wrenSpace[3],
  },
  copy: { flex: 1, gap: wrenSpace[1], minWidth: 0 },
  title: wrenTextStyles.small,
  message: { ...wrenTextStyles.small, color: wrenColors.textTertiary },
  children: { marginTop: wrenSpace[1] },
});
