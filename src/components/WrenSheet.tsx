import type { PropsWithChildren } from "react";
import { useCallback, useEffect, useRef } from "react";
import type { StyleProp, ViewStyle } from "react-native";
import {
  AccessibilityInfo,
  findNodeHandle,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import {
  useWrenReducedMotion,
  wrenColors,
  wrenFonts,
  wrenRadii,
  wrenShadows,
  wrenSpace,
  wrenTextStyles,
} from "../design/wren";

export type WrenSheetProps = PropsWithChildren<{
  readonly announcement?: string;
  readonly contentStyle?: StyleProp<ViewStyle>;
  readonly dismissDisabled?: boolean;
  readonly onClose: () => void;
  readonly onShown?: () => void;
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
  scroll = true,
  title,
  visible,
}: WrenSheetProps) {
  const reduceMotion = useWrenReducedMotion();
  const titleRef = useRef<Text>(null);
  const previousTitle = useRef(title);
  const previousVisible = useRef(visible);
  const focusTitle = useCallback(() => {
    const node = findNodeHandle(titleRef.current);
    if (node !== null) AccessibilityInfo.setAccessibilityFocus(node);
  }, []);

  useEffect(() => {
    const changed = previousTitle.current !== title;
    const wasVisible = previousVisible.current;
    previousTitle.current = title;
    previousVisible.current = visible;
    if (!visible || !wasVisible || !changed) return;
    const frame = requestAnimationFrame(() => {
      onShown?.();
      focusTitle();
      AccessibilityInfo.announceForAccessibility(announcement ?? title);
    });
    return () => cancelAnimationFrame(frame);
  }, [announcement, focusTitle, onShown, title, visible]);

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
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : "height"}
        style={styles.root}
      >
        <Pressable
          accessibilityLabel={`Close ${title}`}
          accessibilityRole="button"
          accessibilityState={{ disabled: dismissDisabled }}
          disabled={dismissDisabled}
          onPress={onClose}
          style={styles.backdrop}
        />
        <SafeAreaView
          accessibilityViewIsModal
          edges={["bottom"]}
          importantForAccessibility="yes"
          style={styles.sheet}
        >
          <View style={styles.header}>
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
    ...wrenShadows.raised,
    backgroundColor: wrenColors.panel,
    borderTopColor: wrenColors.borderSubtle,
    borderTopLeftRadius: wrenRadii.emphasized,
    borderTopRightRadius: wrenRadii.emphasized,
    borderTopWidth: 1,
    maxHeight: "88%",
    overflow: "hidden",
  },
  header: {
    alignItems: "center",
    borderBottomColor: wrenColors.borderSubtle,
    borderBottomWidth: StyleSheet.hairlineWidth,
    flexDirection: "row",
    minHeight: 54,
    paddingHorizontal: wrenSpace[5],
  },
  title: {
    ...wrenTextStyles.body,
    flex: 1,
    fontFamily: wrenFonts.uiSemibold,
    fontSize: 18,
  },
  close: {
    alignItems: "center",
    justifyContent: "center",
    minHeight: 48,
    minWidth: 48,
    paddingLeft: wrenSpace[3],
  },
  closeText: {
    ...wrenTextStyles.small,
    color: wrenColors.gold,
    fontFamily: wrenFonts.uiSemibold,
  },
  content: {
    gap: wrenSpace[3],
    padding: wrenSpace[5],
    paddingBottom: wrenSpace[8],
  },
  staticContent: {
    flexShrink: 1,
    minHeight: 0,
    padding: wrenSpace[5],
    paddingBottom: wrenSpace[4],
  },
  pressed: { opacity: 0.68 },
  disabled: { opacity: 0.42 },
});
