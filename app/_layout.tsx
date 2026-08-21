import { useFonts } from "expo-font";
import { Stack, useRouter } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { SQLiteProvider, useSQLiteContext } from "expo-sqlite";
import {
  Component,
  type ReactNode,
  useCallback,
  useEffect,
  useState,
} from "react";
import { StyleSheet, Text, View } from "react-native";

import WrenVaultModule from "../modules/wren-vault";
import { readProductState } from "../src/adapters/sqlite/productState";
import { BOOTSTRAP_WATCHDOG_MS } from "../src/application/bootstrapWatchdog";
import { bootstrapProductForProvider } from "../src/application/productBootstrap";
import {
  subscribeToProductState,
  type ProductEntryTarget,
} from "../src/application/productOnboarding";
import { WrenScreen } from "../src/components/WrenScreen";
import { WrenStateView } from "../src/components/WrenStateView";
import { TransactionNotificationMonitor } from "../src/components/TransactionNotificationMonitor";
import { AppPrivacyCover } from "../src/components/privacy/AppPrivacyCover";
import { EarnWorkflowRecoveryMonitor } from "../src/components/earn/EarnWorkflowRecoveryMonitor";
import { useWrenReducedMotion, wrenColors } from "../src/design/wren";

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
      {qualificationBuild ? (
        <View accessible accessibilityRole="alert" style={styles.qualification}>
          <Text style={styles.qualificationText}>
            QUALIFICATION BUILD · TEST FUNDS ONLY
          </Text>
        </View>
      ) : null}
      <BootstrapBoundary
        key={databaseAttempt}
        onRetry={retryDatabase}
        onVisible={markBootstrapSettled}
      >
        <SQLiteProvider
          databaseName="wren-public.db"
          onInit={initializeBootstrap}
        >
          <BootstrapGate onDecision={markBootstrapSettled} />
        </SQLiteProvider>
        {!bootstrapSettled && (watchdogExpired || splashReleased) ? (
          <BootstrapPending />
        ) : null}
      </BootstrapBoundary>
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

function BootstrapGate({ onDecision }: Readonly<{ onDecision: () => void }>) {
  const database = useSQLiteContext();
  const [state, setState] = useState<
    | Readonly<{ phase: "loading" }>
    | Readonly<{
        phase: "ready";
        returning: boolean;
        entryTarget?: ProductEntryTarget;
      }>
    | Readonly<{ phase: "error" }>
  >({ phase: "loading" });

  const load = useCallback(
    async (preserveReady = false, entryTarget?: ProductEntryTarget) => {
      if (!preserveReady) setState({ phase: "loading" });
      try {
        const productState = await readProductState(database);
        setState({
          phase: "ready",
          returning: productState.onboarding === "complete",
          ...(entryTarget === undefined ? {} : { entryTarget }),
        });
      } catch {
        setState({ phase: "error" });
      }
    },
    [database],
  );

  useEffect(() => {
    const unsubscribe = subscribeToProductState((event) => {
      void load(true, event.entryTarget);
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
        message="Wren could not verify local setup. Your wallet did not open."
        onRetry={() => void load(true)}
      />
    );
  }

  return (
    <ProductStack
      {...(state.entryTarget === undefined
        ? {}
        : { entryTarget: state.entryTarget })}
      returning={state.returning}
    />
  );
}

function ProductStack({
  entryTarget,
  returning,
}: Readonly<{
  entryTarget?: ProductEntryTarget;
  returning: boolean;
}>) {
  const database = useSQLiteContext();
  const router = useRouter();
  const reduceMotion = useWrenReducedMotion();
  useEffect(() => {
    if (!returning || entryTarget !== "add-watch") return;
    const frame = requestAnimationFrame(() => {
      router.replace("/accounts/add-watch");
    });
    return () => cancelAnimationFrame(frame);
  }, [entryTarget, returning, router]);
  return (
    <AppPrivacyCover database={database}>
      {returning ? <TransactionNotificationMonitor /> : null}
      {returning ? <EarnWorkflowRecoveryMonitor /> : null}
      <Stack
        screenOptions={{
          animation: reduceMotion ? "none" : "default",
          contentStyle: { backgroundColor: wrenColors.walletCanvas },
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
          <Stack.Screen name="networks" />
          <Stack.Screen name="send" />
          <Stack.Screen name="settings" />
          <Stack.Screen name="vaults" />
        </Stack.Protected>
        <Stack.Protected guard={!returning}>
          <Stack.Screen name="onboarding" />
        </Stack.Protected>
      </Stack>
    </AppPrivacyCover>
  );
}

function BootstrapProblem({
  message,
  onRetry,
  onVisible,
}: Readonly<{
  message: string;
  onRetry?: () => void;
  onVisible?: () => void;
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
        title="Wren could not start"
      />
    </WrenScreen>
  );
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
          message="Wren could not open local data. Your wallet did not open."
          onRetry={this.props.onRetry}
          onVisible={this.props.onVisible}
        />
      );
    }
    return this.props.children;
  }
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  qualification: {
    alignItems: "center",
    backgroundColor: wrenColors.danger,
    justifyContent: "center",
    minHeight: 28,
    paddingHorizontal: 12,
    paddingVertical: 4,
  },
  qualificationText: {
    color: wrenColors.walletCanvas,
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 0.4,
    textAlign: "center",
  },
  systemPending: {
    backgroundColor: wrenColors.walletCanvas,
    flex: 1,
    gap: 12,
    justifyContent: "center",
    padding: 24,
  },
  systemPendingBody: {
    color: wrenColors.textTertiary,
    fontSize: 16,
    lineHeight: 24,
  },
  systemPendingTitle: {
    color: wrenColors.textPrimary,
    fontSize: 28,
    fontWeight: "600",
    lineHeight: 34,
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
