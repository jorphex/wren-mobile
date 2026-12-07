import { LinearGradient } from "expo-linear-gradient";
import type { RefObject } from "react";
import { Animated, Pressable, StyleSheet, Text, View } from "react-native";

import {
  useWrenLargeTextLayout,
  wrenColors,
  wrenFonts,
  wrenPressedBevels,
  wrenRadii,
  wrenShadows,
  wrenSpace,
  wrenTactileBevels,
} from "../../design/wren";
import { WrenIcon, type WrenIconName } from "../WrenIcon";
import { wrenTactileFeedback } from "../WrenHaptics";
import { useWrenPressFeedback } from "../useWrenPressFeedback";

type LauncherRef = RefObject<React.ElementRef<typeof Pressable> | null>;

export function HomeQuickActions({
  canConnect,
  canSend,
  connectLauncherRef,
  onConnect,
  onReceive,
  onSend,
}: Readonly<{
  canConnect: boolean;
  canSend: boolean;
  connectLauncherRef: LauncherRef;
  onConnect: () => void;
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
        primary
        wide={largeText}
      />
      <HomeQuickAction
        icon="receive"
        label="Receive"
        onPress={onReceive}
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
  primary = false,
  ref,
  wide = false,
}: Readonly<{
  accessibilityHint?: string;
  disabled?: boolean;
  icon: WrenIconName;
  label: string;
  onPress: () => void;
  primary?: boolean;
  ref?: LauncherRef;
  wide?: boolean;
}>) {
  const pressFeedback = useWrenPressFeedback(disabled);
  return (
    <AnimatedPressable
      {...(ref ? { ref } : {})}
      accessibilityHint={accessibilityHint}
      accessibilityLabel={label}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={() => {
        wrenTactileFeedback();
        onPress();
      }}
      onPressIn={pressFeedback.onPressIn}
      onPressOut={pressFeedback.onPressOut}
      style={[
        styles.action,
        primary && styles.actionPrimary,
        wide && styles.actionWide,
        disabled && styles.disabled,
        pressFeedback.style,
        pressFeedback.pressed && !disabled && styles.pressed,
        pressFeedback.pressed && !disabled && primary && styles.pressedPrimary,
      ]}
    >
      {!disabled && !pressFeedback.pressed ? (
        <View pointerEvents="none" style={styles.sheenClip}>
          <LinearGradient
            colors={
              primary
                ? ["rgba(250, 245, 233, 0.14)", "rgba(250, 245, 233, 0)"]
                : ["rgba(255, 255, 255, 0.04)", "rgba(255, 255, 255, 0)"]
            }
            end={{ x: 0.5, y: primary ? 0.52 : 0.55 }}
            start={{ x: 0.5, y: 0 }}
            style={StyleSheet.absoluteFill}
          />
        </View>
      ) : null}
      <WrenIcon
        color={
          primary && !disabled
            ? wrenColors.textInverse
            : wrenColors.textSecondary
        }
        name={icon}
        size={19}
      />
      <Text
        style={[
          styles.actionLabel,
          primary && !disabled && styles.actionLabelPrimary,
        ]}
      >
        {label}
      </Text>
    </AnimatedPressable>
  );
}

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

const styles = StyleSheet.create({
  root: { flexDirection: "row", gap: wrenSpace[2] },
  rootLargeText: { flexWrap: "wrap" },
  action: {
    ...wrenShadows.control,
    ...wrenTactileBevels.neutral,
    alignItems: "center",
    borderRadius: wrenRadii.control,
    flex: 1,
    gap: 2,
    justifyContent: "center",
    minHeight: 54,
    minWidth: 0,
    paddingHorizontal: wrenSpace[1],
  },
  actionWide: { flexBasis: "46%" },
  actionPrimary: {
    ...wrenTactileBevels.primary,
  },
  actionLabel: {
    color: wrenColors.textSecondary,
    fontFamily: wrenFonts.uiMedium,
    fontSize: 13,
    lineHeight: 16,
  },
  actionLabelPrimary: { color: wrenColors.textInverse },
  sheenClip: {
    borderRadius: wrenRadii.control - 1,
    bottom: 0,
    left: 0,
    overflow: "hidden",
    position: "absolute",
    right: 0,
    top: 0,
  },
  pressed: {
    ...wrenPressedBevels.neutral,
    backgroundColor: wrenColors.active,
    elevation: 0,
  },
  pressedPrimary: {
    ...wrenPressedBevels.primary,
    backgroundColor: wrenColors.goldActive,
  },
  disabled: {
    ...wrenTactileBevels.neutral,
    opacity: 0.62,
    elevation: 0,
    shadowOpacity: 0,
  },
});
