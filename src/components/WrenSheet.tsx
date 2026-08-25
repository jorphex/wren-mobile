import type { PropsWithChildren, RefObject } from "react";
import { useCallback, useEffect, useRef } from "react";
import type { StyleProp, ViewStyle } from "react-native";
import {
  AccessibilityInfo,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import {
  initialWindowMetrics,
  SafeAreaProvider,
  SafeAreaView,
} from "react-native-safe-area-context";

import {
  useWrenLargeTextLayout,
  useWrenReducedMotion,
  wrenColors,
  wrenFonts,
  wrenLineHeights,
  wrenMotion,
  wrenRadii,
  wrenSpace,
  wrenTextStyles,
  wrenType,
} from "../design/wren";
import { useWrenAccessibilityFocus } from "./WrenFocus";

export type WrenSheetProps = PropsWithChildren<{
  readonly announcement?: string;
  readonly contentStyle?: StyleProp<ViewStyle>;
  readonly dismissDisabled?: boolean;
  readonly onClose: () => void;
  readonly onShown?: () => void;
  /** Optional launcher focus is restored after a non-pending dismissal. */
  readonly restoreFocusRef?: RefObject<unknown>;
  readonly scroll?: boolean;
  readonly title: string;
  readonly visible: boolean;
}>;

/** One bottom-sheet contract for focus, keyboard, lifecycle, motion, and safe area. */
export function WrenSheet({
  announcement,
  children,
  contentStyle,
  dismissDisabled = false,
  onClose,
  onShown,
  restoreFocusRef,
  scroll = true,
  title,
  visible,
}: WrenSheetProps) {
  const largeText = useWrenLargeTextLayout();
  const reduceMotion = useWrenReducedMotion();
  const focusAccessibility = useWrenAccessibilityFocus();
  const titleRef = useRef<Text>(null);
  const previousTitle = useRef(title);
  const previousAnnouncement = useRef(announcement);
  const previousVisible = useRef(visible);
  const focusTitle = useCallback(() => {
    focusAccessibility(titleRef.current);
  }, [focusAccessibility]);

  useEffect(() => {
    const titleChanged = previousTitle.current !== title;
    const announcementChanged = previousAnnouncement.current !== announcement;
    const wasVisible = previousVisible.current;
    previousTitle.current = title;
    previousAnnouncement.current = announcement;
    previousVisible.current = visible;
    if (!visible) {
      if (!wasVisible || !restoreFocusRef?.current) return;
      const restoreTimer = setTimeout(
        () => focusAccessibility(restoreFocusRef.current),
        reduceMotion ? 0 : wrenMotion.slow,
      );
      return () => clearTimeout(restoreTimer);
    }
    if (!wasVisible || (!titleChanged && !announcementChanged)) return;
    const frame = requestAnimationFrame(() => {
      if (titleChanged) focusTitle();
      AccessibilityInfo.announceForAccessibility(announcement ?? title);
    });
    return () => cancelAnimationFrame(frame);
  }, [
    announcement,
    focusAccessibility,
    focusTitle,
    reduceMotion,
    restoreFocusRef,
    title,
    visible,
  ]);

  const content = scroll ? (
    <ScrollView
      automaticallyAdjustKeyboardInsets
      contentContainerStyle={[styles.content, contentStyle]}
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}
    >
      {children}
    </ScrollView>
  ) : (
    <View style={[styles.staticContent, contentStyle]}>{children}</View>
  );

  return (
    <Modal
      animationType={reduceMotion ? "none" : "slide"}
      onRequestClose={() => {
        if (!dismissDisabled) onClose();
      }}
      onShow={() => {
        onShown?.();
        focusTitle();
        if (announcement) {
          AccessibilityInfo.announceForAccessibility(announcement);
        }
      }}
      statusBarTranslucent
      transparent
      visible={visible}
    >
      <SafeAreaProvider initialMetrics={initialWindowMetrics}>
        <KeyboardAvoidingView
          behavior={Platform.OS === "ios" ? "padding" : "height"}
          style={styles.root}
        >
          <Pressable
            accessible={false}
            accessibilityElementsHidden
            disabled={dismissDisabled}
            importantForAccessibility="no"
            onPress={onClose}
            style={styles.backdrop}
          />
          <SafeAreaView
            accessibilityViewIsModal
            edges={["bottom"]}
            importantForAccessibility="yes"
            style={styles.sheet}
          >
            <View style={[styles.header, largeText && styles.headerLargeText]}>
              <Text
                accessibilityRole="header"
                ref={titleRef}
                style={styles.title}
              >
                {title}
              </Text>
              <Pressable
                accessibilityLabel={`Close ${title}`}
                accessibilityRole="button"
                accessibilityState={{ disabled: dismissDisabled }}
                disabled={dismissDisabled}
                hitSlop={8}
                onPress={onClose}
                style={({ pressed }) => [
                  styles.close,
                  largeText && styles.closeLargeText,
                  pressed && styles.pressed,
                  dismissDisabled && styles.disabled,
                ]}
              >
                <Text style={styles.closeText}>Close</Text>
              </Pressable>
            </View>
            {content}
          </SafeAreaView>
        </KeyboardAvoidingView>
      </SafeAreaProvider>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    backgroundColor: "transparent",
    flex: 1,
    justifyContent: "flex-end",
  },
  backdrop: {
    ...StyleSheet.absoluteFill,
    backgroundColor: wrenColors.overlay,
    opacity: 0.78,
  },
  sheet: {
    backgroundColor: wrenColors.walletCanvas,
    borderTopColor: wrenColors.bevelLight,
    borderTopLeftRadius: wrenRadii.emphasized,
    borderTopRightRadius: wrenRadii.emphasized,
    borderTopWidth: 1,
    maxHeight: "88%",
    overflow: "hidden",
  },
  header: {
    alignItems: "center",
    backgroundColor: wrenColors.subtle,
    borderBottomColor: wrenColors.separator,
    borderBottomWidth: 1,
    flexDirection: "row",
    minHeight: 54,
    paddingHorizontal: wrenSpace[4],
  },
  headerLargeText: {
    alignItems: "flex-start",
    flexDirection: "column",
    gap: wrenSpace[1],
    paddingVertical: wrenSpace[2],
  },
  title: {
    ...wrenTextStyles.body,
    flex: 1,
    fontFamily: wrenFonts.uiSemibold,
    fontSize: wrenType.sheetTitle,
    lineHeight: wrenLineHeights.sheetTitle,
  },
  close: {
    alignItems: "center",
    justifyContent: "center",
    minHeight: 48,
    minWidth: 48,
    paddingLeft: wrenSpace[3],
  },
  closeLargeText: { alignSelf: "flex-end" },
  closeText: {
    ...wrenTextStyles.small,
    color: wrenColors.gold,
    fontFamily: wrenFonts.uiSemibold,
  },
  content: {
    gap: wrenSpace[3],
    padding: wrenSpace[4],
    paddingBottom: wrenSpace[4],
  },
  staticContent: {
    flexShrink: 1,
    minHeight: 0,
    padding: wrenSpace[4],
    paddingBottom: wrenSpace[4],
  },
  pressed: { opacity: 0.68 },
  disabled: { opacity: 0.42 },
});
