import { useFonts } from "expo-font";
import { Stack, useGlobalSearchParams, usePathname } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import * as SystemUI from "expo-system-ui";
import { StatusBar } from "expo-status-bar";
import {
  Component,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { AppState, StyleSheet, Text, View } from "react-native";

import WrenVaultModule from "../modules/wren-vault";
import { readProductState } from "../src/adapters/sqlite/productState";
import {
  navigationLocationKey,
  navigationSingleFlight,
} from "../src/application/navigationSingleFlight";
import { AssetPortfolioPresentationProvider } from "../src/application/assetPortfolioPresentation";
import { subscribeToProductState } from "../src/application/productOnboarding";
import { WrenBackground } from "../src/components/WrenBackground";
import { WrenScreen } from "../src/components/WrenScreen";
import { WrenRouteStack } from "../src/components/WrenRouteStack";
import { WrenStateView } from "../src/components/WrenStateView";
import { releaseActiveNavigationFlight } from "../src/components/useSingleNavigation";
import {
  PublicDatabaseProvider,
  usePublicDatabase,
} from "../src/components/PublicDatabaseProvider";
import { TransactionNotificationMonitor } from "../src/components/TransactionNotificationMonitor";
import { PendingAccountActivationMonitor } from "../src/components/PendingAccountActivationMonitor";
import { IncomingActivityRefreshProvider } from "../src/components/IncomingActivityRefreshProvider";
import { AppPrivacyCover } from "../src/components/privacy/AppPrivacyCover";
import { ReceiptRecoveryMonitor } from "../src/components/ReceiptRecoveryMonitor";
import { WalletConnectProvider } from "../src/components/walletConnect/WalletConnectProvider";
import { wrenColors, wrenSpace, wrenTextStyles } from "../src/design/wren";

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

const BOOTSTRAP_WATCHDOG_MS = 5_000;

export default function RootLayout() {
  const qualificationBuild = WrenVaultModule.nativeSigningEnabled === true;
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
  const markBootstrapSettled = useCallback(() => {
    setBootstrapSettled(true);
    setSplashReleased(true);
  }, []);
  const retryDatabase = useCallback(() => {
    setBootstrapSettled(false);
    setDatabaseAttempt((attempt) => attempt + 1);
  }, []);

  useEffect(() => {
    if (bootstrapSettled || fontError || splashReleased) return;
    const task = setTimeout(
      () => setSplashReleased(true),
      BOOTSTRAP_WATCHDOG_MS,
    );
    return () => clearTimeout(task);
  }, [bootstrapSettled, fontError, splashReleased]);

  useEffect(() => {
    if (splashReleased) SplashScreen.hide();
  }, [splashReleased]);

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") navigationSingleFlight.reset();
    });
    return () => {
      subscription.remove();
      navigationSingleFlight.reset();
    };
  }, []);

  if (fontError) {
    return (
      <View style={styles.root}>
        <BootstrapProblem
          message="Wren could not load. Restart the app to try again."
          onVisible={markBootstrapSettled}
        />
      </View>
    );
  }
  if (!fontsLoaded) {
    return splashReleased ? <SystemFontStartupPending /> : null;
  }

  return (
    <View style={styles.root}>
      <StatusBar style="light" />
      <BootstrapBoundary
        key={databaseAttempt}
        onRetry={retryDatabase}
        onVisible={markBootstrapSettled}
      >
        <PublicDatabaseProvider>
          <BootstrapGate
            qualificationBuild={qualificationBuild}
            onDecision={markBootstrapSettled}
            onRetry={retryDatabase}
          />
        </PublicDatabaseProvider>
        {!bootstrapSettled && splashReleased ? <BootstrapPending /> : null}
      </BootstrapBoundary>
    </View>
  );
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
  const database = usePublicDatabase();
  const [state, setState] = useState<
    | Readonly<{ phase: "loading" }>
    | Readonly<{
        phase: "ready";
        returning: boolean;
      }>
    | Readonly<{ phase: "error" }>
  >({ phase: "loading" });
  const generation = useRef(0);

  const load = useCallback(() => {
    const current = ++generation.current;
    void readProductState(database).then(
      (productState) => {
        if (current !== generation.current) return;
        setState({
          phase: "ready",
          returning: productState.onboarding === "complete",
        });
      },
      () => {
        if (current === generation.current) setState({ phase: "error" });
      },
    );
  }, [database]);

  useEffect(() => {
    const unsubscribe = subscribeToProductState(load);
    load();
    return () => {
      generation.current += 1;
      unsubscribe();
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
        onRetry={load}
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

function NavigationLocationObserver() {
  const pathname = usePathname();
  const params = useGlobalSearchParams();
  const locationKey = navigationLocationKey(pathname, params);
  const previousLocation = useRef(locationKey);
  useEffect(() => {
    if (previousLocation.current !== locationKey) {
      previousLocation.current = locationKey;
      releaseActiveNavigationFlight();
    }
  }, [locationKey]);
  return null;
}

function ProductStack({
  qualificationBuild,
  returning,
}: Readonly<{ qualificationBuild: boolean; returning: boolean }>) {
  const database = usePublicDatabase();
  const productStack = (
    <WrenBackground>
      <NavigationLocationObserver />
      <WrenRouteStack>
        <Stack.Protected guard={returning}>
          <Stack.Screen name="(tabs)" />
          <Stack.Screen name="activity" />
          <Stack.Screen name="accounts" />
          <Stack.Screen name="assets" />
          <Stack.Screen name="connections" />
          <Stack.Screen name="contacts" />
          <Stack.Screen name="earn" />
          <Stack.Screen name="inspector" />
          <Stack.Screen name="networks" />
          <Stack.Screen name="receive" />
          <Stack.Screen name="send/index" />
          <Stack.Protected guard={qualificationBuild}>
            <Stack.Screen name="send/sweep" />
          </Stack.Protected>
          <Stack.Screen name="settings" />
          <Stack.Screen name="vaults" />
        </Stack.Protected>
        <Stack.Protected guard={!returning}>
          <Stack.Screen name="onboarding" />
        </Stack.Protected>
      </WrenRouteStack>
    </WrenBackground>
  );
  return (
    <AssetPortfolioPresentationProvider>
      <AppPrivacyCover database={database} required={returning}>
        {returning ? <TransactionNotificationMonitor /> : null}
        {returning && qualificationBuild ? <ReceiptRecoveryMonitor /> : null}
        {returning ? (
          <IncomingActivityRefreshProvider>
            <WalletConnectProvider>
              <PendingAccountActivationMonitor />
              {productStack}
            </WalletConnectProvider>
          </IncomingActivityRefreshProvider>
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
    backgroundColor: wrenColors.walletCanvas,
    bottom: 0,
    left: 0,
    position: "absolute",
    right: 0,
    top: 0,
    zIndex: 1,
  },
});
