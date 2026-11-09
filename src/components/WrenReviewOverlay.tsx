import type { PropsWithChildren, RefObject } from "react";
import { useEffect, useRef } from "react";
import { AppState, Modal, StyleSheet, Text, View } from "react-native";
import {
  initialWindowMetrics,
  SafeAreaProvider,
} from "react-native-safe-area-context";

import {
  useWrenReducedMotion,
  wrenColors,
  wrenMotion,
  wrenSpace,
  wrenTextStyles,
} from "../design/wren";
import { WrenActionShelf } from "./WrenActionShelf";
import { WrenButton } from "./WrenButton";
import { WrenIcon } from "./WrenIcon";
import { useWrenAccessibilityFocus } from "./WrenFocus";
import { WrenScreen } from "./WrenScreen";
import { WrenFilmFrame } from "./WrenSurface";

export type WrenReviewOverlayProps = PropsWithChildren<{
  readonly title: string;
  readonly visible: boolean;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
  readonly confirmLabel: string;
  readonly confirmDisabled?: boolean;
  readonly cancelLabel?: string;
  readonly kind?: "review" | "destructive";
  readonly pending?: boolean;
  readonly pendingLabel?: string;
  readonly restoreFocusRef?: RefObject<unknown>;
  /** Optional surviving target used only when the overlay closes successfully. */
  readonly dismissRestoreFocusRef?: RefObject<unknown>;
  readonly consequence?: string;
}>;

/**
 * App-level, focus-managed confirmation for reversible product decisions.
 * Do not use for secret, signature, or native WalletCall authority: those
 * flows must continue through their dedicated native reviewers.
 */
export function WrenReviewOverlay({
  cancelLabel = "Cancel",
  children,
  confirmDisabled = false,
  confirmLabel,
  consequence,
  dismissRestoreFocusRef,
  kind = "review",
  onCancel,
  onConfirm,
  pending = false,
  pendingLabel,
  restoreFocusRef,
  title,
  visible,
}: WrenReviewOverlayProps) {
  const reduceMotion = useWrenReducedMotion();
  const focusAccessibility = useWrenAccessibilityFocus();
  const titleRef = useRef<Text>(null);
  const previousVisible = useRef(visible);
  const launcherTarget = useRef<unknown>(undefined);
  const inactiveCancelled = useRef(false);
  const onCancelRef = useRef(onCancel);

  useEffect(() => {
    onCancelRef.current = onCancel;
  }, [onCancel]);

  useEffect(() => {
    if (!visible) {
      inactiveCancelled.current = false;
      return;
    }

    const cancelForInactiveApp = () => {
      if (inactiveCancelled.current) return;
      inactiveCancelled.current = true;
      onCancelRef.current();
    };

    if (AppState.currentState !== "active") {
      cancelForInactiveApp();
      return;
    }
    const subscription = AppState.addEventListener("change", (nextState) => {
      if (nextState !== "active") cancelForInactiveApp();
    });
    return () => subscription.remove();
  }, [visible]);

  useEffect(() => {
    const wasVisible = previousVisible.current;
    previousVisible.current = visible;
    if (visible) {
      launcherTarget.current = restoreFocusRef?.current;
      return;
    }
    if (!wasVisible) return;
    const target = dismissRestoreFocusRef?.current ?? launcherTarget.current;
    launcherTarget.current = undefined;
    if (!target) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const restoreFocus = () => {
      timer = setTimeout(
        () => focusAccessibility(target),
        reduceMotion ? 0 : wrenMotion.standard,
      );
    };
    if (AppState.currentState === "active") {
      restoreFocus();
      return () => {
        if (timer !== undefined) clearTimeout(timer);
      };
    }
    const subscription = AppState.addEventListener("change", (nextState) => {
      if (nextState !== "active") return;
      subscription.remove();
      restoreFocus();
    });
    return () => {
      subscription.remove();
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [
    dismissRestoreFocusRef,
    focusAccessibility,
    reduceMotion,
    restoreFocusRef,
    visible,
  ]);

  return (
    <Modal
      animationType={reduceMotion ? "none" : "fade"}
      onRequestClose={() => {
        if (!pending) onCancel();
      }}
      onShow={() => {
        focusAccessibility(titleRef.current);
      }}
      presentationStyle="overFullScreen"
      statusBarTranslucent
      transparent
      visible={visible}
    >
      <SafeAreaProvider initialMetrics={initialWindowMetrics}>
        <View
          accessibilityViewIsModal
          importantForAccessibility="yes"
          style={styles.root}
        >
          <WrenScreen
            actionShelf={
              <WrenActionShelf>
                <WrenButton
                  disabled={pending}
                  label={cancelLabel}
                  onPress={onCancel}
                  variant="secondary"
                />
                <WrenButton
                  busy={pending}
                  disabled={confirmDisabled}
                  label={confirmLabel}
                  onPress={onConfirm}
                  variant={kind === "destructive" ? "danger" : "primary"}
                  {...(pendingLabel === undefined
                    ? {}
                    : { busyLabel: pendingLabel })}
                />
              </WrenActionShelf>
            }
            hero={
              <View style={styles.hero}>
                <View style={styles.heading}>
                  <WrenIcon
                    accessibilityElementsHidden
                    color={
                      kind === "destructive"
                        ? wrenColors.danger
                        : wrenColors.gold
                    }
                    name={kind === "destructive" ? "alert" : "info"}
                    size={24}
                  />
                  <Text
                    accessibilityRole="header"
                    ref={titleRef}
                    style={styles.title}
                  >
                    {title}
                  </Text>
                </View>
                {consequence ? (
                  <WrenFilmFrame contentStyle={styles.consequenceCard}>
                    <Text style={styles.consequence}>{consequence}</Text>
                  </WrenFilmFrame>
                ) : null}
              </View>
            }
            title={title}
          >
            {children ? <View style={styles.content}>{children}</View> : null}
          </WrenScreen>
        </View>
      </SafeAreaProvider>
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: { backgroundColor: wrenColors.walletCanvas, flex: 1 },
  hero: { gap: wrenSpace[4] },
  heading: {
    alignItems: "flex-start",
    flexDirection: "row",
    gap: wrenSpace[3],
  },
  title: { ...wrenTextStyles.title, flex: 1, minWidth: 0 },
  consequenceCard: { padding: wrenSpace[4] },
  consequence: { ...wrenTextStyles.body, color: wrenColors.textSecondary },
  content: { gap: wrenSpace[3] },
});
