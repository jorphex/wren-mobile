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
  useWrenLargeTextLayout,
  wrenColors,
  wrenLineHeights,
  wrenSpace,
  wrenTargets,
  wrenTextStyles,
  wrenType,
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
  /** Fixed, safe-area-aware action area below the route's only scroll owner. */
  actionShelf?: ReactNode;
  scroll?: boolean;
  contentStyle?: StyleProp<ViewStyle>;
  keyboardShouldPersistTaps?: ScrollViewProps["keyboardShouldPersistTaps"];
  refreshControl?: ScrollViewProps["refreshControl"];
  testID?: string;
  presentation?: "route" | "tab";
  backgroundMotionSeed?: number;
}>;

/** Shared pushed-route shell with one scroll owner and an optional fixed action shelf. */
export function WrenScreen({
  backLabel = "Back",
  backDisabled = false,
  backgroundMotionSeed = 3,
  children,
  actionShelf,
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
  const largeText = useWrenLargeTextLayout();
  const fixedShelf = actionShelf ?? footer;
  const hasRouteHeader = !tabRoot && (onBack !== undefined || headerAction);
  const twoRowRouteHeader =
    largeText && onBack !== undefined && headerAction !== undefined;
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
      <SafeAreaView
        {...(tabRoot ? { edges: ["top", "left", "right"] as const } : {})}
        style={styles.safeArea}
      >
        {hasRouteHeader ? (
          <View
            style={[styles.header, twoRowRouteHeader && styles.headerLargeText]}
          >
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
            <View
              style={[
                styles.headerAction,
                twoRowRouteHeader && styles.headerActionLargeText,
              ]}
            >
              {headerAction}
            </View>
          </View>
        ) : null}
        <KeyboardAvoidingView
          behavior={Platform.OS === "ios" ? "padding" : undefined}
          style={styles.keyboard}
        >
          {scroll ? (
            <ScrollView
              alwaysBounceVertical={false}
              automaticallyAdjustKeyboardInsets
              contentContainerStyle={styles.scrollContent}
              keyboardShouldPersistTaps={keyboardShouldPersistTaps}
              overScrollMode="never"
              refreshControl={refreshControl}
              showsVerticalScrollIndicator={false}
            >
              {content}
            </ScrollView>
          ) : (
            <View style={styles.staticContent}>{content}</View>
          )}
          {fixedShelf ? (
            <View style={styles.actionShelf}>{fixedShelf}</View>
          ) : null}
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
  headerLargeText: {
    alignItems: "flex-start",
    flexWrap: "wrap",
    minHeight: wrenTargets.action * 2,
  },
  headerActionLargeText: {
    alignItems: "flex-start",
    flexGrow: 1,
    minWidth: "100%",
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
    gap: wrenSpace[4],
    paddingBottom: wrenSpace[4],
    paddingHorizontal: wrenSpace[5],
    paddingTop: wrenSpace[2],
  },
  tabContent: {
    gap: wrenSpace[4],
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
  tabTitle: {
    fontSize: wrenType.tabTitle,
    lineHeight: wrenLineHeights.tabTitle,
  },
  subtitle: {
    ...wrenTextStyles.body,
    color: wrenColors.textTertiary,
  },
  actionShelf: {
    borderTopColor: wrenColors.borderSubtle,
    borderTopWidth: StyleSheet.hairlineWidth,
    padding: wrenSpace[4],
  },
  pressed: { opacity: 0.68 },
  disabled: { opacity: 0.42 },
});
