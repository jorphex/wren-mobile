import type { PropsWithChildren, ReactNode, RefObject } from "react";
import type {
  LayoutChangeEvent,
  ScrollViewProps,
  StyleProp,
  ViewStyle,
} from "react-native";
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import {
  wrenColors,
  wrenLineHeights,
  wrenSpace,
  wrenTargets,
  wrenTextStyles,
  wrenType,
} from "../design/wren";
import { WrenIcon } from "./WrenIcon";

export type WrenScreenProps = PropsWithChildren<{
  title: string;
  titleRef?: RefObject<Text | null>;
  subtitle?: string;
  onBack?: () => void;
  backLabel?: string;
  backDisabled?: boolean;
  headerAction?: ReactNode;
  hero?: ReactNode;
  footer?: ReactNode;
  /** Fixed, safe-area-aware action area below the route's only scroll owner. */
  actionShelf?: ReactNode;
  onActionShelfLayout?: (event: LayoutChangeEvent) => void;
  scroll?: boolean;
  contentStyle?: StyleProp<ViewStyle>;
  keyboardShouldPersistTaps?: ScrollViewProps["keyboardShouldPersistTaps"];
  refreshControl?: ScrollViewProps["refreshControl"];
  testID?: string;
  presentation?: "route" | "tab";
}>;

/** Shared pushed-route shell with one scroll owner and an optional fixed action shelf. */
export function WrenScreen({
  backLabel = "Back",
  backDisabled = false,
  children,
  actionShelf,
  contentStyle,
  footer,
  headerAction,
  hero,
  keyboardShouldPersistTaps = "handled",
  onActionShelfLayout,
  onBack,
  presentation = "route",
  refreshControl,
  scroll = true,
  subtitle,
  testID,
  title,
  titleRef,
}: WrenScreenProps) {
  const tabRoot = presentation === "tab";
  const insets = useSafeAreaInsets();
  const safeAreaPadding = {
    paddingBottom: tabRoot ? 0 : insets.bottom,
    paddingLeft: insets.left,
    paddingRight: insets.right,
    paddingTop: insets.top,
  };
  const fixedShelf = actionShelf ?? footer;
  const hasRouteHeader = !tabRoot && (onBack !== undefined || headerAction);
  // All screens share the single static root WrenBackground.
  const Background = View;
  const content = (
    <View style={[styles.content, tabRoot && styles.tabContent, contentStyle]}>
      {hero ? (
        tabRoot ? (
          <View style={styles.tabHeader}>{hero}</View>
        ) : (
          hero
        )
      ) : hasRouteHeader ? null : (
        <View
          style={[
            tabRoot ? styles.tabTitleRow : undefined,
            tabRoot && styles.tabHeader,
          ]}
        >
          <View
            accessible
            accessibilityRole="header"
            style={[styles.titleBlock, tabRoot && styles.tabTitleBlock]}
          >
            <Text
              ref={titleRef}
              style={[styles.title, tabRoot && styles.tabTitle]}
            >
              {title}
            </Text>
            {subtitle ? <Text style={styles.subtitle}>{subtitle}</Text> : null}
          </View>
          {tabRoot && headerAction ? (
            <View style={styles.tabHeaderAction}>{headerAction}</View>
          ) : null}
        </View>
      )}
      {hasRouteHeader && subtitle ? (
        <Text style={styles.routeSubtitle}>{subtitle}</Text>
      ) : null}
      {children}
    </View>
  );

  return (
    <Background
      style={styles.safeArea}
      {...(testID === undefined ? {} : { testID })}
    >
      <View style={[styles.safeArea, safeAreaPadding]}>
        {hasRouteHeader ? (
          <View style={styles.header}>
            <View style={styles.headerLead}>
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
                  />
                </Pressable>
              ) : null}
              <Text
                accessibilityRole="header"
                ref={titleRef}
                style={styles.routeTitle}
              >
                {title}
              </Text>
            </View>
            <View style={styles.headerAction}>{headerAction}</View>
          </View>
        ) : null}
        <KeyboardAvoidingView
          behavior={Platform.OS === "ios" ? "padding" : "height"}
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
            <View onLayout={onActionShelfLayout} style={styles.actionShelf}>
              {fixedShelf}
            </View>
          ) : null}
        </KeyboardAvoidingView>
      </View>
    </Background>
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
    borderBottomColor: wrenColors.separator,
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: wrenSpace[4],
  },
  headerLead: {
    alignItems: "center",
    flex: 1,
    flexDirection: "row",
    gap: wrenSpace[2],
    minWidth: 0,
  },
  headerAction: {
    alignItems: "flex-end",
    justifyContent: "center",
    minHeight: wrenTargets.action,
    minWidth: wrenTargets.action,
  },
  back: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "center",
    minHeight: wrenTargets.action,
    minWidth: 32,
  },
  routeTitle: { ...wrenTextStyles.title, flexShrink: 1 },
  scrollContent: { flexGrow: 1 },
  staticContent: { flex: 1 },
  content: {
    gap: wrenSpace[3],
    paddingBottom: wrenSpace[3],
    paddingHorizontal: wrenSpace[4],
    paddingTop: wrenSpace[2],
  },
  tabContent: {
    gap: wrenSpace[3],
    paddingTop: 0,
  },
  tabHeader: {
    borderBottomColor: wrenColors.separator,
    borderBottomWidth: StyleSheet.hairlineWidth,
    marginHorizontal: -wrenSpace[4],
    paddingBottom: wrenSpace[2],
    paddingHorizontal: wrenSpace[4],
    paddingTop: wrenSpace[1],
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
  routeSubtitle: {
    ...wrenTextStyles.small,
    color: wrenColors.textTertiary,
  },
  actionShelf: {
    borderTopColor: wrenColors.separator,
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingBottom: wrenSpace[3],
    paddingHorizontal: wrenSpace[4],
    paddingTop: wrenSpace[2],
  },
  pressed: { opacity: 0.68 },
  disabled: { opacity: 0.42 },
});
