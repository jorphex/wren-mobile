import type { PropsWithChildren, ReactNode } from "react";
import type { ScrollViewProps, StyleProp, ViewStyle } from "react-native";
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import {
  wrenColors,
  wrenSpace,
  wrenTargets,
  wrenTextStyles,
} from "../design/wren";
import { WrenBackground } from "./WrenBackground";
import { WrenIcon } from "./WrenIcon";

export type WrenScreenProps = PropsWithChildren<{
  title: string;
  subtitle?: string;
  onBack?: () => void;
  backLabel?: string;
  backDisabled?: boolean;
  headerAction?: ReactNode;
  hero?: ReactNode;
  footer?: ReactNode;
  scroll?: boolean;
  contentStyle?: StyleProp<ViewStyle>;
  keyboardShouldPersistTaps?: ScrollViewProps["keyboardShouldPersistTaps"];
  refreshControl?: ScrollViewProps["refreshControl"];
  testID?: string;
  presentation?: "route" | "tab";
  backgroundMotionSeed?: number;
}>;

/** Shared pushed-route shell; account switching remains the only Home-owned sheet. */
export function WrenScreen({
  backLabel = "Back",
  backDisabled = false,
  backgroundMotionSeed = 3,
  children,
  contentStyle,
  footer,
  headerAction,
  hero,
  keyboardShouldPersistTaps = "handled",
  onBack,
  presentation = "route",
  refreshControl,
  scroll = true,
  subtitle,
  testID,
  title,
}: WrenScreenProps) {
  const tabRoot = presentation === "tab";
  const content = (
    <View style={[styles.content, tabRoot && styles.tabContent, contentStyle]}>
      {hero ?? (
        <View style={tabRoot ? styles.tabTitleRow : undefined}>
          <View
            accessible
            accessibilityRole="header"
            style={[styles.titleBlock, tabRoot && styles.tabTitleBlock]}
          >
            <Text style={[styles.title, tabRoot && styles.tabTitle]}>
              {title}
            </Text>
            {subtitle ? <Text style={styles.subtitle}>{subtitle}</Text> : null}
          </View>
          {tabRoot && headerAction ? (
            <View style={styles.tabHeaderAction}>{headerAction}</View>
          ) : null}
        </View>
      )}
      {children}
    </View>
  );

  return (
    <WrenBackground
      motionSeed={backgroundMotionSeed}
      {...(testID === undefined ? {} : { testID })}
      variant="dashboard"
    >
      <SafeAreaView style={styles.safeArea}>
        {!tabRoot ? (
          <View style={styles.header}>
            {onBack ? (
              <Pressable
                accessibilityLabel={backLabel}
                accessibilityRole="button"
                accessibilityState={{ disabled: backDisabled }}
                disabled={backDisabled}
                hitSlop={8}
                onPress={onBack}
                style={({ pressed }) => [
                  styles.back,
                  pressed && styles.pressed,
                  backDisabled && styles.disabled,
                ]}
              >
                <WrenIcon
                  color={wrenColors.textSecondary}
                  name="chevron-left"
                  size={19}
                  style={styles.backChevron}
                />
                <Text style={styles.backLabel}>{backLabel}</Text>
              </Pressable>
            ) : (
              <View style={styles.headerSide} />
            )}
            <View style={styles.headerAction}>{headerAction}</View>
          </View>
        ) : null}
        <KeyboardAvoidingView
          behavior={Platform.OS === "ios" ? "padding" : undefined}
          style={styles.keyboard}
        >
          {scroll ? (
            <ScrollView
              automaticallyAdjustKeyboardInsets
              contentContainerStyle={styles.scrollContent}
              keyboardShouldPersistTaps={keyboardShouldPersistTaps}
              refreshControl={refreshControl}
              showsVerticalScrollIndicator={false}
            >
              {content}
            </ScrollView>
          ) : (
            <View style={styles.staticContent}>{content}</View>
          )}
          {footer ? <View style={styles.footer}>{footer}</View> : null}
        </KeyboardAvoidingView>
      </SafeAreaView>
    </WrenBackground>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1 },
  keyboard: { flex: 1 },
  header: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
    minHeight: wrenTargets.action,
    paddingHorizontal: wrenSpace[5],
  },
  headerSide: { minHeight: wrenTargets.action, minWidth: 72 },
  headerAction: {
    alignItems: "flex-end",
    justifyContent: "center",
    minHeight: wrenTargets.action,
    minWidth: 72,
  },
  back: {
    alignItems: "center",
    flexDirection: "row",
    gap: wrenSpace[1],
    minHeight: wrenTargets.action,
    maxWidth: "60%",
  },
  backChevron: { transform: [{ translateX: -wrenSpace[1] }] },
  backLabel: {
    ...wrenTextStyles.small,
    color: wrenColors.textSecondary,
    flexShrink: 1,
    fontFamily: wrenTextStyles.caption.fontFamily,
  },
  scrollContent: { flexGrow: 1 },
  staticContent: { flex: 1 },
  content: {
    gap: wrenSpace[6],
    paddingBottom: wrenSpace[12],
    paddingHorizontal: wrenSpace[5],
    paddingTop: wrenSpace[2],
  },
  tabContent: {
    gap: wrenSpace[5],
    paddingTop: wrenSpace[2],
  },
  tabTitleRow: {
    alignItems: "flex-start",
    flexDirection: "row",
    gap: wrenSpace[4],
  },
  tabTitleBlock: { flex: 1 },
  tabHeaderAction: {
    alignItems: "flex-end",
    justifyContent: "flex-start",
    minHeight: wrenTargets.action,
    minWidth: wrenTargets.action,
  },
  titleBlock: { gap: wrenSpace[2] },
  title: wrenTextStyles.title,
  tabTitle: { fontSize: 28, lineHeight: 34 },
  subtitle: {
    ...wrenTextStyles.body,
    color: wrenColors.textTertiary,
  },
  footer: {
    borderTopColor: wrenColors.borderSubtle,
    borderTopWidth: StyleSheet.hairlineWidth,
    padding: wrenSpace[5],
  },
  pressed: { opacity: 0.68 },
  disabled: { opacity: 0.42 },
});
