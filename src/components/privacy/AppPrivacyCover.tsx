import * as LocalAuthentication from "expo-local-authentication";
import { usePreventScreenCapture } from "expo-screen-capture";
import type { SQLiteDatabase } from "expo-sqlite";
import type { PropsWithChildren } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  AccessibilityInfo,
  AppState,
  Platform,
  StyleSheet,
  Text,
  View,
} from "react-native";

import { nativeAuthorityCoordinator } from "../../application/nativeSecretAccounts";
import { WrenButton } from "../WrenButton";
import { WrenMark } from "../WrenMark";
import { wrenColors, wrenSpace, wrenTextStyles } from "../../design/wren";
import { useAppPrivacyCoverPreference } from "./useAppPrivacyCoverPreference";

/**
 * Covers wallet presentation after the app becomes inactive. The native vault
 * is always locked on that boundary; this cover is deliberately only a visual
 * and accessibility privacy layer, never a claim about secret storage.
 */
export function AppPrivacyCover({
  children,
  database,
}: PropsWithChildren<Readonly<{ database: SQLiteDatabase }>>) {
  const preference = useAppPrivacyCoverPreference(database);
  const preferenceRef = useRef(true);
  const initialPreferenceResolved = useRef(false);
  const [covered, setCovered] = useState(true);
  const [authenticating, setAuthenticating] = useState(false);
  const [message, setMessage] = useState<string>();
  const wasActive = useRef(AppState.currentState === "active");
  const boundaryGeneration = useRef(0);
  const preferenceGeneration = useRef(0);
  const lockTask = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    const generation = ++preferenceGeneration.current;
    preferenceRef.current = preference.loaded ? preference.enabled : true;
    if (!preference.loaded) return;
    queueMicrotask(() => {
      if (generation !== preferenceGeneration.current) return;
      if (!initialPreferenceResolved.current) {
        initialPreferenceResolved.current = true;
        setCovered(preference.enabled);
      } else if (!preference.enabled) {
        setCovered(false);
      }
    });
    return () => {
      preferenceGeneration.current += 1;
    };
  }, [preference.enabled, preference.loaded]);

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (nextState) => {
      if (nextState === "active") {
        wasActive.current = true;
        return;
      }
      if (!wasActive.current) return;
      wasActive.current = false;
      boundaryGeneration.current += 1;
      setAuthenticating(false);
      if (Platform.OS === "android") {
        void LocalAuthentication.cancelAuthenticate().catch(() => {
          // The lifecycle token below remains authoritative if cancellation races.
        });
      }
      // Show the opaque layer without waiting for asynchronous native work, but
      // do not permit it to clear until this lock task has settled successfully.
      if (preferenceRef.current) setCovered(true);
      lockTask.current = nativeAuthorityCoordinator.lockAndInvalidate();
    });
    return () => subscription.remove();
  }, []);

  const unlock = useCallback(async () => {
    if (authenticating) return;
    const generation = boundaryGeneration.current;
    const isCurrent = () =>
      AppState.currentState === "active" &&
      generation === boundaryGeneration.current;
    setAuthenticating(true);
    setMessage(undefined);
    try {
      await lockTask.current;
      if (!isCurrent()) return;
      const result = await LocalAuthentication.authenticateAsync({
        biometricsSecurityLevel: "strong",
        cancelLabel: "Cancel",
        promptMessage: "Unlock Wren",
      });
      if (!result.success) {
        if (isCurrent()) {
          setMessage("Authentication was cancelled. Wallet stays hidden.");
        }
        return;
      }
      if (!isCurrent()) return;
      setCovered(false);
      AccessibilityInfo.announceForAccessibility("Wren unlocked");
    } catch {
      if (isCurrent()) {
        setMessage("Device authentication is unavailable. Wren stays hidden.");
      }
    } finally {
      if (generation === boundaryGeneration.current) setAuthenticating(false);
    }
  }, [authenticating]);

  return (
    <View style={styles.root}>
      <View
        importantForAccessibility={covered ? "no-hide-descendants" : "auto"}
        style={styles.content}
      >
        {children}
      </View>
      {covered || preference.enabled || !preference.loaded ? (
        <PrivacyCoverCaptureGuard />
      ) : null}
      {covered ? (
        <>
          <View
            accessibilityViewIsModal
            importantForAccessibility="yes"
            style={styles.cover}
          >
            <View accessibilityElementsHidden style={styles.mark}>
              <WrenMark size={52} />
            </View>
            <Text
              accessible
              accessibilityLiveRegion="assertive"
              accessibilityRole="header"
              style={styles.title}
            >
              Wren is hidden
            </Text>
            <Text style={styles.body}>
              Hidden for privacy. Authenticate to reveal Wren.
            </Text>
            <WrenButton
              accessibilityHint="Opens device authentication"
              accessibilityLabel="Unlock Wren"
              busy={authenticating}
              busyLabel="Authenticating…"
              label="Unlock"
              onPress={() => void unlock()}
              style={styles.action}
            />
            {message ? (
              <Text accessibilityLiveRegion="assertive" style={styles.message}>
                {message}
              </Text>
            ) : null}
            <Text style={styles.note}>
              This cover hides app content. Your vault remains protected by its
              native controls.
            </Text>
          </View>
        </>
      ) : null}
    </View>
  );
}

/** Enabled before lifecycle loss so Android's task snapshot cannot race the cover. */
function PrivacyCoverCaptureGuard() {
  usePreventScreenCapture("wren-privacy-cover");
  return null;
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  content: { flex: 1 },
  cover: {
    alignItems: "center",
    backgroundColor: wrenColors.walletCanvas,
    bottom: 0,
    justifyContent: "center",
    left: 0,
    padding: wrenSpace[6],
    position: "absolute",
    right: 0,
    top: 0,
  },
  mark: { marginBottom: wrenSpace[5] },
  title: { ...wrenTextStyles.title, textAlign: "center" },
  body: {
    ...wrenTextStyles.body,
    color: wrenColors.textSecondary,
    marginTop: wrenSpace[2],
    maxWidth: 300,
    textAlign: "center",
  },
  action: { marginTop: wrenSpace[6], minWidth: 180 },
  message: {
    ...wrenTextStyles.small,
    color: wrenColors.warning,
    marginTop: wrenSpace[3],
    textAlign: "center",
  },
  note: {
    ...wrenTextStyles.caption,
    color: wrenColors.textMuted,
    marginTop: wrenSpace[6],
    maxWidth: 300,
    textAlign: "center",
  },
});
