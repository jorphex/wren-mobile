import * as LocalAuthentication from "expo-local-authentication";
import { usePreventScreenCapture } from "expo-screen-capture";
import type { SQLiteDatabase } from "expo-sqlite";
import type { PropsWithChildren } from "react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  AccessibilityInfo,
  AppState,
  Image,
  Platform,
  StyleSheet,
  Text,
  View,
} from "react-native";

import {
  nativeAuthorityCoordinator,
  refreshNativeSecretAccountAuthority,
} from "../../application/nativeSecretAccounts";
import {
  isProtectedNativePresentationActive,
  waitForProtectedNativePresentations,
  withProtectedNativePresentation,
} from "../../adapters/nativeVault/nativePresentation";
import { WrenButton } from "../WrenButton";
import { wrenColors, wrenSpace, wrenTextStyles } from "../../design/wren";

const wrenMascot =
  require("../../../assets/ui/wren-control-center-v1.png") as number;

const AppPrivacyCoveredContext = createContext(false);

export function useAppPrivacyCovered(): boolean {
  return useContext(AppPrivacyCoveredContext);
}

/**
 * Covers wallet presentation after the app becomes inactive. The native vault
 * is always locked on that boundary; this cover is deliberately only a visual
 * and accessibility privacy layer, never a claim about secret storage.
 */
export function AppPrivacyCover({
  children,
  database,
  required,
}: PropsWithChildren<
  Readonly<{ database: SQLiteDatabase; required: boolean }>
>) {
  const [unlocked, setUnlocked] = useState(false);
  const covered = required && !unlocked;
  const [authenticating, setAuthenticating] = useState(false);
  const [message, setMessage] = useState<string>();
  const wasActive = useRef(AppState.currentState === "active");
  const requiredRef = useRef(required);
  const coveredRef = useRef(required);
  const authenticationInFlight = useRef(false);
  const boundaryGeneration = useRef(0);
  const lockTask = useRef<Promise<void>>(Promise.resolve());

  const lockAndCover = useCallback(() => {
    boundaryGeneration.current += 1;
    coveredRef.current = true;
    setUnlocked(false);
    setMessage(undefined);
    lockTask.current = nativeAuthorityCoordinator.lockForLifecycle();
  }, []);

  const unlock = useCallback(async () => {
    if (
      authenticationInFlight.current ||
      !requiredRef.current ||
      AppState.currentState !== "active"
    )
      return;
    const generation = boundaryGeneration.current;
    const isCurrent = () =>
      AppState.currentState === "active" &&
      generation === boundaryGeneration.current &&
      requiredRef.current;
    authenticationInFlight.current = true;
    setAuthenticating(true);
    setMessage(undefined);
    try {
      await lockTask.current;
      await waitForProtectedNativePresentations();
      if (!isCurrent()) return;
      const result = await withProtectedNativePresentation(
        () =>
          LocalAuthentication.authenticateAsync({
            biometricsSecurityLevel: "strong",
            cancelLabel: "Cancel",
            disableDeviceFallback: false,
            promptDescription: "Authenticate to continue.",
            promptMessage: "Unlock Wren",
          }),
        // A cancelled app-entry prompt must leave native authority locked.
        // Successful authentication performs its own exact reconciliation.
        { refreshLifecycle: false },
      );
      if (!result.success) {
        if (isCurrent()) {
          setMessage("Wren stays locked.");
        }
        return;
      }
      if (!isCurrent()) return;
      try {
        await refreshNativeSecretAccountAuthority(database);
      } catch {
        if (isCurrent()) {
          setMessage("Wallet access could not be restored.");
        }
        return;
      }
      if (!isCurrent()) return;
      coveredRef.current = false;
      setUnlocked(true);
      AccessibilityInfo.announceForAccessibility("Wren unlocked");
    } catch {
      if (isCurrent()) {
        setMessage("Device authentication is unavailable.");
      }
    } finally {
      authenticationInFlight.current = false;
      if (generation === boundaryGeneration.current) setAuthenticating(false);
    }
  }, [database]);

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (nextState) => {
      if (nextState === "active") {
        wasActive.current = true;
        if (
          requiredRef.current &&
          coveredRef.current &&
          !authenticationInFlight.current
        ) {
          void unlock();
        }
        return;
      }
      if (!wasActive.current) return;
      wasActive.current = false;
      // Android's credential prompt temporarily makes the activity inactive.
      // It is already covered and locked, so do not cancel or invalidate the
      // exact authentication attempt that may reveal it on return.
      if (
        authenticationInFlight.current ||
        isProtectedNativePresentationActive()
      )
        return;
      if (requiredRef.current) lockAndCover();
    });
    return () => {
      subscription.remove();
      boundaryGeneration.current += 1;
      if (Platform.OS === "android") {
        void LocalAuthentication.cancelAuthenticate().catch(() => undefined);
      }
    };
  }, [lockAndCover, unlock]);

  useEffect(() => {
    requiredRef.current = required;
    const generation = ++boundaryGeneration.current;
    if (!required) {
      coveredRef.current = false;
      queueMicrotask(() => {
        if (generation !== boundaryGeneration.current) return;
        setUnlocked(false);
        setMessage(undefined);
      });
      return;
    }
    coveredRef.current = true;
    lockTask.current = nativeAuthorityCoordinator.lockForLifecycle();
    queueMicrotask(() => {
      if (generation !== boundaryGeneration.current) return;
      setUnlocked(false);
      setMessage(undefined);
      void unlock();
    });
  }, [required, unlock]);

  return (
    <View style={styles.root}>
      <View
        importantForAccessibility={covered ? "no-hide-descendants" : "auto"}
        style={styles.content}
      >
        <AppPrivacyCoveredContext.Provider value={covered}>
          {children}
        </AppPrivacyCoveredContext.Provider>
      </View>
      {covered ? <PrivacyCoverCaptureGuard /> : null}
      {covered ? (
        <>
          <View
            accessibilityViewIsModal
            importantForAccessibility="yes"
            style={styles.cover}
          >
            <View accessibilityElementsHidden style={styles.mark}>
              <Image
                resizeMode="contain"
                source={wrenMascot}
                style={styles.mascot}
              />
            </View>
            <Text
              accessible
              accessibilityLiveRegion="assertive"
              accessibilityRole="header"
              style={styles.title}
            >
              Wren locked
            </Text>
            <Text style={styles.body}>Authenticate to continue.</Text>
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
  mark: {
    alignItems: "center",
    justifyContent: "center",
    marginBottom: wrenSpace[4],
  },
  mascot: { height: 72, width: 72 },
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
});
