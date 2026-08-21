import { StyleSheet, Text, View } from "react-native";

import { WrenButton } from "../../src/components/WrenButton";
import { WrenMark } from "../../src/components/WrenMark";
import { WrenScreen } from "../../src/components/WrenScreen";
import { useSingleNavigation } from "../../src/components/useSingleNavigation";
import { wrenColors, wrenSpace, wrenTextStyles } from "../../src/design/wren";

export default function OnboardingWelcomeScreen() {
  const navigateOnce = useSingleNavigation();
  return (
    <WrenScreen
      contentStyle={styles.content}
      footer={
        <WrenButton
          label="Get started"
          onPress={() => navigateOnce("/onboarding/start")}
        />
      }
      hero={
        <View style={styles.hero}>
          <WrenMark size={64} />
          <Text accessibilityRole="header" style={styles.heading}>
            Your wallet, on your device.
          </Text>
          <Text style={styles.body}>
            Self-custody with clear, local review.
          </Text>
        </View>
      }
      title="Welcome"
    />
  );
}

const styles = StyleSheet.create({
  body: { ...wrenTextStyles.body, color: wrenColors.textTertiary },
  content: { flex: 1 },
  heading: wrenTextStyles.display,
  hero: { gap: wrenSpace[5], paddingTop: wrenSpace[10] },
});
