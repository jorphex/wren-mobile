import { StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useSQLiteContext } from "expo-sqlite";

import { useVaultLifecycle } from "../../src/application/useVaultLifecycle";
import { WrenButton } from "../../src/components/WrenButton";
import { WrenMark } from "../../src/components/WrenMark";
import { WrenScreen } from "../../src/components/WrenScreen";
import { useSingleNavigation } from "../../src/components/useSingleNavigation";
import { wrenColors, wrenSpace, wrenTextStyles } from "../../src/design/wren";

export default function OnboardingWelcomeScreen() {
  const navigateOnce = useSingleNavigation();
  const database = useSQLiteContext();
  const vault = useVaultLifecycle(database);
  const { height } = useWindowDimensions();
  const compactHeight = height <= 600;
  const recoverable =
    vault.phase === "ready" && vault.recoverableVaultIds.length > 0;
  return (
    <WrenScreen
      actionShelf={
        <View style={styles.actions}>
          <WrenButton
            label="Set up Wren"
            onPress={() => navigateOnce("/onboarding/start")}
          />
          <WrenButton
            busy={vault.phase === "starting"}
            busyLabel="Checking device…"
            disabled={vault.phase !== "ready"}
            label={recoverable ? "Continue setup" : "Watch an address"}
            onPress={() =>
              navigateOnce(
                recoverable ? "/onboarding/start" : "/onboarding/watch",
              )
            }
            variant="secondary"
          />
        </View>
      }
      contentStyle={[styles.content, compactHeight && styles.compactContent]}
      hero={
        <View style={[styles.hero, compactHeight && styles.heroCompact]}>
          <WrenMark accessibilityLabel="Wren" size={compactHeight ? 56 : 72} />
          <View style={styles.intro}>
            <Text accessibilityRole="header" style={styles.heading}>
              Your wallet, on your device.
            </Text>
            <Text style={styles.body}>
              Create, import, or watch an account. You control its recovery.
            </Text>
          </View>
        </View>
      }
      title="Welcome"
    ></WrenScreen>
  );
}

const styles = StyleSheet.create({
  actions: { gap: wrenSpace[2] },
  body: { ...wrenTextStyles.body, color: wrenColors.textTertiary },
  content: { flexGrow: 1 },
  compactContent: { gap: wrenSpace[3] },
  heading: wrenTextStyles.display,
  hero: { gap: wrenSpace[8], paddingTop: wrenSpace[8] },
  heroCompact: { gap: wrenSpace[4], paddingTop: wrenSpace[2] },
  intro: { gap: wrenSpace[4] },
});
