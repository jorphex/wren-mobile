import type { RefObject } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import {
  useWrenLargeTextLayout,
  wrenColors,
  wrenFonts,
  wrenRadii,
  wrenSpace,
} from "../../design/wren";
import { WrenIcon, type WrenIconName } from "../WrenIcon";

type LauncherRef = RefObject<React.ElementRef<typeof Pressable> | null>;

export function HomeQuickActions({
  canConnect,
  canSend,
  connectLauncherRef,
  onConnect,
  onEarn,
  onReceive,
  onSend,
}: Readonly<{
  canConnect: boolean;
  canSend: boolean;
  connectLauncherRef: LauncherRef;
  onConnect: () => void;
  onEarn: () => void;
  onReceive: () => void;
  onSend: () => void;
}>) {
  const largeText = useWrenLargeTextLayout();
  return (
    <View
      accessibilityLabel="Wallet actions"
      style={[styles.root, largeText && styles.rootLargeText]}
    >
      <HomeQuickAction
        accessibilityHint="Requires an unlocked local signing wallet"
        disabled={!canSend}
        icon="send"
        label="Send"
        onPress={onSend}
        wide={largeText}
      />
      <HomeQuickAction
        icon="receive"
        label="Receive"
        onPress={onReceive}
        wide={largeText}
      />
      <HomeQuickAction
        icon="earn"
        label="Earn"
        onPress={onEarn}
        wide={largeText}
      />
      <HomeQuickAction
        accessibilityHint="Connect an app with WalletConnect"
        disabled={!canConnect}
        icon="qr"
        label="Connect"
        onPress={onConnect}
        ref={connectLauncherRef}
        wide={largeText}
      />
    </View>
  );
}

function HomeQuickAction({
  accessibilityHint,
  disabled = false,
  icon,
  label,
  onPress,
  ref,
  wide = false,
}: Readonly<{
  accessibilityHint?: string;
  disabled?: boolean;
  icon: WrenIconName;
  label: string;
  onPress: () => void;
  ref?: LauncherRef;
  wide?: boolean;
}>) {
  return (
    <Pressable
      ref={ref}
      accessibilityHint={accessibilityHint}
      accessibilityLabel={label}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.action,
        wide && styles.actionWide,
        disabled && styles.disabled,
        pressed && !disabled && styles.pressed,
      ]}
    >
      <WrenIcon color={wrenColors.gold} name={icon} size={22} />
      <Text style={styles.actionLabel}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: { flexDirection: "row", gap: wrenSpace[2] },
  rootLargeText: { flexWrap: "wrap" },
  action: {
    alignItems: "center",
    borderRadius: wrenRadii.control,
    flex: 1,
    gap: wrenSpace[1],
    justifyContent: "center",
    minHeight: 58,
    minWidth: 0,
    paddingHorizontal: wrenSpace[1],
  },
  actionWide: { flexBasis: "46%" },
  actionLabel: {
    color: wrenColors.textSecondary,
    fontFamily: wrenFonts.uiMedium,
    fontSize: 13,
    lineHeight: 18,
  },
  pressed: { backgroundColor: wrenColors.hover },
  disabled: { opacity: 0.42 },
});
