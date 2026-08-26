import { useFonts } from "expo-font";
import { Stack } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import * as SystemUI from "expo-system-ui";
import { SQLiteProvider, useSQLiteContext } from "expo-sqlite";
import { StatusBar } from "expo-status-bar";
import {
  Component,
  type ReactNode,
  useCallback,
  useEffect,
  useState,
} from "react";
import { StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import WrenVaultModule from "../modules/wren-vault";
import { readProductState } from "../src/adapters/sqlite/productState";
import { BOOTSTRAP_WATCHDOG_MS } from "../src/application/bootstrapWatchdog";
import { bootstrapProductForProvider } from "../src/application/productBootstrap";
import { AssetPortfolioPresentationProvider } from "../src/application/assetPortfolioPresentation";
import { subscribeToProductState } from "../src/application/productOnboarding";
import { WrenScreen } from "../src/components/WrenScreen";
import { WrenStateView } from "../src/components/WrenStateView";
import { TransactionNotificationMonitor } from "../src/components/TransactionNotificationMonitor";
import { PendingAccountActivationMonitor } from "../src/components/PendingAccountActivationMonitor";
import { AppPrivacyCover } from "../src/components/privacy/AppPrivacyCover";
import { EarnWorkflowRecoveryMonitor } from "../src/components/earn/EarnWorkflowRecoveryMonitor";
import { WalletConnectProvider } from "../src/components/walletConnect/WalletConnectProvider";
import {
  useWrenReducedMotion,
  wrenColors,
  wrenFonts,
  wrenSpace,
  wrenTextStyles,
} from "../src/design/wren";
import { SweepRecoveryMonitor } from "../src/components/sweep/SweepRecoveryMonitor";

// SDK 57 SystemUI owns the native root behind React. Match the wallet canvas
// before any route can transition so Android never exposes its light default.
// Activity replacement can invalidate this best-effort presentation call while
// the dev client or Android is recreating the host. It must never surface as an
// unhandled product error.
void SystemUI.setBackgroundColorAsync(wrenColors.walletCanvas).catch(
  () => undefined,
);

// SDK 57 requires this at module scope so the native splash cannot disappear
// before the local, fail-closed bootstrap decision is usable.
void SplashScreen.preventAutoHideAsync();

export default function RootLayout() {
  const qualificationBuild = WrenVaultModule.qualificationBuild === true;
  const [fontsLoaded, fontError] = useFonts({
    FiraCodeDesktop_400Regular: require("../assets/fonts/FiraCode-Regular.ttf"),
    FiraCodeDesktop_500Medium: require("../assets/fonts/FiraCode-Medium.ttf"),
    FiraCodeDesktop_600SemiBold: require("../assets/fonts/FiraCode-SemiBold.ttf"),
    RecursiveBody_400Regular: require("../assets/fonts/RecursiveBody-Regular.ttf"),
    RecursiveBody_500Medium: require("../assets/fonts/RecursiveBody-Medium.ttf"),
    RecursiveBody_600SemiBold: require("../assets/fonts/RecursiveBody-SemiBold.ttf"),
    RecursiveBody_700Bold: require("../assets/fonts/RecursiveBody-Bold.ttf"),
    RecursiveHeading_600SemiBold: require("../assets/fonts/RecursiveHeading-SemiBold.ttf"),
    RecursiveHeading_700Bold: require("../assets/fonts/RecursiveHeading-Bold.ttf"),
  });

  const [databaseAttempt, setDatabaseAttempt] = useState(0);
  const [bootstrapSettled, setBootstrapSettled] = useState(false);
  const [splashReleased, setSplashReleased] = useState(false);
  const [watchdogExpired, setWatchdogExpired] = useState(false);
  const markBootstrapSettled = useCallback(() => {
    setBootstrapSettled(true);
    setSplashReleased(true);
  }, []);
  const retryDatabase = useCallback(() => {
    setBootstrapSettled(false);
    setWatchdogExpired(false);
    setDatabaseAttempt((attempt) => attempt + 1);
  }, []);

  useEffect(() => {
    if (bootstrapSettled || fontError) return;
    const task = setTimeout(() => {
      setWatchdogExpired(true);
      setSplashReleased(true);
    }, BOOTSTRAP_WATCHDOG_MS);
    return () => clearTimeout(task);
  }, [bootstrapSettled, fontError]);

  useEffect(() => {
    if (splashReleased) void SplashScreen.hideAsync();
  }, [splashReleased]);

  if (fontError) {
    return (
      <BootstrapProblem
        message="Wren could not load. Restart the app to try again."
        onVisible={markBootstrapSettled}
      />
    );
  }
  if (!fontsLoaded) {
    return watchdogExpired || splashReleased ? (
      <SystemFontStartupPending />
    ) : null;
  }

  return (
    <View style={styles.root}>
      <StatusBar style={qualificationBuild ? "dark" : "light"} />
      <BootstrapBoundary
        key={databaseAttempt}
        onRetry={retryDatabase}
        onVisible={markBootstrapSettled}
      >
        <SQLiteProvider
          databaseName="wren-public.db"
          onInit={initializeBootstrap}
        >
          <BootstrapGate
            qualificationBuild={qualificationBuild}
            onDecision={markBootstrapSettled}
            onRetry={retryDatabase}
          />
        </SQLiteProvider>
        {!bootstrapSettled && (watchdogExpired || splashReleased) ? (
          <BootstrapPending />
        ) : null}
      </BootstrapBoundary>
      {qualificationBuild ? <QualificationStatusMarker /> : null}
    </View>
  );
}

/**
 * Qualification identity occupies the status-bar inset already reserved by
 * each route. It must never become another layout row above the app.
 */
function QualificationStatusMarker() {
  const insets = useSafeAreaInsets();
  return (
    <View
      accessibilityLabel="Qualification build. Test funds only."
      accessibilityRole="alert"
      pointerEvents="none"
      style={[styles.qualificationStatus, { height: insets.top }]}
    >
      {insets.top >= 20 ? (
        <Text numberOfLines={1} style={styles.qualificationText}>
          TEST FUNDS
        </Text>
      ) : null}
    </View>
  );
}

async function initializeBootstrap(
  database: Parameters<typeof bootstrapProductForProvider>[0],
) {
  await bootstrapProductForProvider(database);
}

function SystemFontStartupPending() {
  return (
    <View style={styles.systemPending}>
      <Text accessibilityRole="header" style={styles.systemPendingTitle}>
        Starting Wren
      </Text>
      <Text accessibilityLiveRegion="polite" style={styles.systemPendingBody}>
        Keep Wren open while the interface loads.
      </Text>
    </View>
  );
}

function BootstrapPending() {
  return (
    <View style={styles.watchdog}>
      <WrenScreen scroll={false} title="Starting Wren">
        <WrenStateView
          kind="loading"
          message="Keep Wren open while local data is checked."
          title="Checking local data…"
        />
      </WrenScreen>
    </View>
  );
}

function BootstrapGate({
  qualificationBuild,
  onDecision,
  onRetry,
}: Readonly<{
  qualificationBuild: boolean;
  onDecision: () => void;
  onRetry: () => void;
}>) {
  const database = useSQLiteContext();
  const [state, setState] = useState<
    | Readonly<{ phase: "loading" }>
    | Readonly<{
        phase: "ready";
        returning: boolean;
      }>
    | Readonly<{ phase: "error" }>
  >({ phase: "loading" });

  const load = useCallback(
    async (preserveReady = false) => {
      if (!preserveReady) setState({ phase: "loading" });
      try {
        const productState = await readProductState(database);
        setState({
          phase: "ready",
          returning: productState.onboarding === "complete",
        });
      } catch {
        setState({ phase: "error" });
      }
    },
    [database],
  );

  useEffect(() => {
    const unsubscribe = subscribeToProductState(() => {
      void load(true);
    });
    const task = setTimeout(() => {
      void load();
    }, 0);
    return () => {
      unsubscribe();
      clearTimeout(task);
    };
  }, [load]);

  useEffect(() => {
    if (state.phase !== "loading") onDecision();
  }, [onDecision, state.phase]);

  if (state.phase === "loading") return null;
  if (state.phase === "error") {
    return (
      <BootstrapProblem
        message="Wren could not verify local setup, so your wallet did not open."
        onRetry={() => void load(true)}
      />
    );
  }

  return (
    <ProductRuntimeBoundary onRetry={onRetry}>
      <ProductStack
        qualificationBuild={qualificationBuild}
        returning={state.returning}
      />
    </ProductRuntimeBoundary>
  );
}

function ProductStack({
  qualificationBuild,
  returning,
}: Readonly<{ qualificationBuild: boolean; returning: boolean }>) {
  const database = useSQLiteContext();
  const reduceMotion = useWrenReducedMotion();
  const routeAnimation = reduceMotion ? "none" : "slide_from_right";
  const productStack = (
    <Stack
      screenOptions={{
        animation: routeAnimation,
        contentStyle: { backgroundColor: wrenColors.walletCanvas },
        freezeOnBlur: false,
        headerShown: false,
      }}
    >
      <Stack.Protected guard={returning}>
        <Stack.Screen name="(tabs)" />
        <Stack.Screen name="activity" />
        <Stack.Screen name="accounts" />
        <Stack.Screen name="assets" />
        <Stack.Screen name="contacts" />
        <Stack.Screen name="earn" />
        <Stack.Screen name="inspector" />
        <Stack.Screen name="networks" />
        <Stack.Screen name="receive" />
        <Stack.Screen name="send" />
        <Stack.Screen name="settings" />
        <Stack.Screen name="vaults" />
      </Stack.Protected>
      <Stack.Protected guard={!returning}>
        <Stack.Screen name="onboarding" />
      </Stack.Protected>
    </Stack>
  );
  return (
    <AssetPortfolioPresentationProvider>
      <AppPrivacyCover database={database} required={returning}>
        {returning ? <TransactionNotificationMonitor /> : null}
        {returning ? <EarnWorkflowRecoveryMonitor /> : null}
        {returning && qualificationBuild ? <SweepRecoveryMonitor /> : null}
        {returning ? (
          <WalletConnectProvider>
            <PendingAccountActivationMonitor />
            {productStack}
          </WalletConnectProvider>
        ) : (
          productStack
        )}
      </AppPrivacyCover>
    </AssetPortfolioPresentationProvider>
  );
}

function BootstrapProblem({
  message,
  onRetry,
  onVisible,
  title = "Wren could not start",
}: Readonly<{
  message: string;
  onRetry?: () => void;
  onVisible?: () => void;
  title?: string;
}>) {
  useEffect(() => {
    onVisible?.();
  }, [onVisible]);
  return (
    <WrenScreen scroll={false} title="Wren">
      <WrenStateView
        icon="alert"
        kind="error"
        message={message}
        {...(onRetry ? { actionLabel: "Try again" } : {})}
        {...(onRetry ? { onAction: onRetry } : {})}
        title={title}
      />
    </WrenScreen>
  );
}

class ProductRuntimeBoundary extends Component<
  Readonly<{ children: ReactNode; onRetry: () => void }>,
  Readonly<{ failed: boolean }>
> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override render() {
    if (this.state.failed) {
      return (
        <BootstrapProblem
          message="This screen stopped unexpectedly. Reopen Wren and try again."
          onRetry={this.props.onRetry}
          title="Wren could not continue"
        />
      );
    }
    return this.props.children;
  }
}

class BootstrapBoundary extends Component<
  Readonly<{ children: ReactNode; onRetry: () => void; onVisible: () => void }>,
  Readonly<{ failed: boolean }>
> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override render() {
    if (this.state.failed) {
      return (
        <BootstrapProblem
          message="Wren could not open local data, so your wallet did not open."
          onRetry={this.props.onRetry}
          onVisible={this.props.onVisible}
        />
      );
    }
    return this.props.children;
  }
}

const styles = StyleSheet.create({
  root: { backgroundColor: wrenColors.walletCanvas, flex: 1 },
  qualificationStatus: {
    alignItems: "center",
    backgroundColor: wrenColors.danger,
    left: 0,
    justifyContent: "center",
    position: "absolute",
    right: 0,
    top: 0,
    zIndex: 100,
  },
  qualificationText: {
    color: wrenColors.textInverse,
    fontFamily: wrenFonts.uiBold,
    fontSize: 12,
    letterSpacing: 0.6,
    lineHeight: 16,
    textAlign: "center",
  },
  systemPending: {
    backgroundColor: wrenColors.walletCanvas,
    flex: 1,
    gap: wrenSpace[3],
    justifyContent: "center",
    padding: wrenSpace[6],
  },
  systemPendingBody: {
    ...wrenTextStyles.body,
    color: wrenColors.textTertiary,
  },
  systemPendingTitle: {
    ...wrenTextStyles.title,
  },
  watchdog: {
    bottom: 0,
    left: 0,
    position: "absolute",
    right: 0,
    top: 0,
    zIndex: 1,
  },
});
