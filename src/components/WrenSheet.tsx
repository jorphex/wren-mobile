import type { PropsWithChildren, RefObject } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { StyleProp, ViewStyle } from "react-native";
import {
  AccessibilityInfo,
  Animated,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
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
  const { height } = useWindowDimensions();
  const focusAccessibility = useWrenAccessibilityFocus();
  const titleRef = useRef<Text>(null);
  const previousTitle = useRef(title);
  const previousAnnouncement = useRef(announcement);
  const previousVisible = useRef(visible);
  const [mounted, setMounted] = useState(visible);
  const [backdropProgress] = useState(
    () => new Animated.Value(visible ? 1 : 0),
  );
  const [sheetProgress] = useState(() => new Animated.Value(visible ? 1 : 0));
  const [retainedPresentation, setRetainedPresentation] = useState({
    announcement,
    children,
    contentStyle,
    scroll,
    title,
  });
  const presented = visible
    ? { announcement, children, contentStyle, scroll, title }
    : retainedPresentation;
  const focusTitle = useCallback(() => {
    focusAccessibility(titleRef.current);
  }, [focusAccessibility]);

  useEffect(() => {
    if (!visible) return undefined;
    const frame = requestAnimationFrame(() => {
      setRetainedPresentation({
        announcement,
        children,
        contentStyle,
        scroll,
        title,
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [announcement, children, contentStyle, scroll, title, visible]);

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

  useEffect(() => {
    backdropProgress.stopAnimation();
    sheetProgress.stopAnimation();
    if (visible) {
      if (!mounted) {
        const mountFrame = requestAnimationFrame(() => setMounted(true));
        return () => cancelAnimationFrame(mountFrame);
      }
      if (reduceMotion) {
        backdropProgress.setValue(1);
        sheetProgress.setValue(1);
        return undefined;
      }
      backdropProgress.setValue(0);
      sheetProgress.setValue(0);
      Animated.parallel([
        Animated.timing(backdropProgress, {
          duration: wrenMotion.fast,
          toValue: 1,
          useNativeDriver: true,
        }),
        Animated.timing(sheetProgress, {
          duration: wrenMotion.standard,
          toValue: 1,
          useNativeDriver: true,
        }),
      ]).start();
      return () => {
        backdropProgress.stopAnimation();
        sheetProgress.stopAnimation();
      };
    }
    if (!mounted) return undefined;
    if (reduceMotion) {
      backdropProgress.setValue(0);
      sheetProgress.setValue(0);
      const unmountFrame = requestAnimationFrame(() => setMounted(false));
      return () => cancelAnimationFrame(unmountFrame);
    }
    Animated.parallel([
      Animated.timing(backdropProgress, {
        duration: wrenMotion.fast,
        toValue: 0,
        useNativeDriver: true,
      }),
      Animated.timing(sheetProgress, {
        duration: wrenMotion.fast,
        toValue: 0,
        useNativeDriver: true,
      }),
    ]).start(({ finished }) => {
      if (finished) setMounted(false);
    });
    return () => {
      backdropProgress.stopAnimation();
      sheetProgress.stopAnimation();
    };
  }, [backdropProgress, mounted, reduceMotion, sheetProgress, visible]);

  if (!mounted) return null;

  const content = presented.scroll ? (
    <ScrollView
      automaticallyAdjustKeyboardInsets
      contentContainerStyle={[styles.content, presented.contentStyle]}
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}
    >
      {presented.children}
    </ScrollView>
  ) : (
    <View style={[styles.staticContent, presented.contentStyle]}>
      {presented.children}
    </View>
  );

  return (
    <Modal
      animationType="none"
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
      visible={mounted}
    >
      <SafeAreaProvider initialMetrics={initialWindowMetrics}>
        <KeyboardAvoidingView
          behavior={Platform.OS === "ios" ? "padding" : "height"}
          style={styles.root}
        >
          <AnimatedPressable
            accessible={false}
            accessibilityElementsHidden
            disabled={dismissDisabled || !visible}
            importantForAccessibility="no"
            onPress={onClose}
            style={[
              styles.backdrop,
              {
                opacity: backdropProgress.interpolate({
                  inputRange: [0, 1],
                  outputRange: [0, 0.78],
                }),
              },
            ]}
          />
          <AnimatedSafeAreaView
            accessibilityViewIsModal
            edges={["bottom"]}
            importantForAccessibility={visible ? "yes" : "no-hide-descendants"}
            style={[
              styles.sheet,
              {
                transform: [
                  {
                    translateY: sheetProgress.interpolate({
                      inputRange: [0, 1],
                      outputRange: [Math.min(120, height * 0.18), 0],
                    }),
                  },
                ],
              },
            ]}
          >
            <View style={[styles.header, largeText && styles.headerLargeText]}>
              <Text
                accessibilityRole="header"
                ref={titleRef}
                style={[styles.title, largeText && styles.titleLargeText]}
              >
                {presented.title}
              </Text>
              <Pressable
                accessibilityLabel={`Close ${presented.title}`}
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
          </AnimatedSafeAreaView>
        </KeyboardAvoidingView>
      </SafeAreaProvider>
    </Modal>
  );
}

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);
const AnimatedSafeAreaView = Animated.createAnimatedComponent(SafeAreaView);

const styles = StyleSheet.create({
  root: {
    backgroundColor: "transparent",
    flex: 1,
    justifyContent: "flex-end",
  },
  backdrop: {
    ...StyleSheet.absoluteFill,
    backgroundColor: wrenColors.overlay,
  },
  sheet: {
    backgroundColor: wrenColors.walletCanvas,
    borderTopColor: wrenColors.filmFrameBorder,
    borderTopLeftRadius: wrenRadii.emphasized,
    borderTopRightRadius: wrenRadii.emphasized,
    borderTopWidth: StyleSheet.hairlineWidth,
    maxHeight: "88%",
    overflow: "hidden",
  },
  header: {
    alignItems: "center",
    borderBottomColor: wrenColors.separator,
    borderBottomWidth: StyleSheet.hairlineWidth,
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
    flexGrow: 1,
    flexShrink: 1,
    fontFamily: wrenFonts.uiHeadingSemibold,
    fontSize: wrenType.sheetTitle,
    lineHeight: wrenLineHeights.sheetTitle,
  },
  titleLargeText: {
    flexGrow: 0,
    flexShrink: 0,
    width: "100%",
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
