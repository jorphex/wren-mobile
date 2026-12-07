import { LinearGradient } from "expo-linear-gradient";
import {
  Image,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";

import { usePublicDatabase } from "../../src/components/PublicDatabaseProvider";
import { useVaultLifecycle } from "../../src/application/useVaultLifecycle";
import { WrenButton } from "../../src/components/WrenButton";
import { WrenMark } from "../../src/components/WrenMark";
import { WrenScreen } from "../../src/components/WrenScreen";
import { useSingleNavigation } from "../../src/components/useSingleNavigation";
import { wrenColors, wrenSpace, wrenTextStyles } from "../../src/design/wren";

const welcomeArtwork =
  require("../../assets/ui/onboarding-welcome.png") as number;

export default function OnboardingWelcomeScreen() {
  const navigateOnce = useSingleNavigation();
  const database = usePublicDatabase();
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
            label={recoverable ? "Continue setup" : "Set up Wren"}
            onPress={() => navigateOnce("/onboarding/start")}
          />
          {!recoverable ? (
            <WrenButton
              busy={vault.phase === "starting"}
              busyLabel="Checking device…"
              disabled={vault.phase !== "ready"}
              label="Watch an address"
              onPress={() => navigateOnce("/onboarding/watch")}
              variant="secondary"
            />
          ) : null}
        </View>
      }
      contentStyle={[styles.content, compactHeight && styles.compactContent]}
      hero={
        <View style={[styles.hero, compactHeight && styles.heroCompact]}>
          <View
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={[
              styles.artworkFrame,
              compactHeight && styles.artworkFrameCompact,
            ]}
          >
            <Image
              resizeMode="cover"
              source={welcomeArtwork}
              style={styles.artwork}
            />
            <LinearGradient
              colors={["rgba(7, 9, 7, 0)", wrenColors.walletCanvas]}
              end={{ x: 0.5, y: 1 }}
              pointerEvents="none"
              start={{ x: 0.5, y: 0.55 }}
              style={StyleSheet.absoluteFill}
            />
          </View>
          <WrenMark accessibilityLabel="Wren" size={34} />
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
  artwork: { height: "100%", width: "100%" },
  artworkFrame: {
    height: 196,
    marginHorizontal: -wrenSpace[4],
    marginTop: -wrenSpace[2],
    overflow: "hidden",
  },
  artworkFrameCompact: { height: 140 },
  body: { ...wrenTextStyles.body, color: wrenColors.textTertiary },
  content: { flexGrow: 1 },
  compactContent: { gap: wrenSpace[3] },
  heading: wrenTextStyles.heading,
  hero: { gap: wrenSpace[4] },
  heroCompact: { gap: wrenSpace[3] },
  intro: { gap: wrenSpace[3] },
});
