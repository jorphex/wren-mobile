import { StyleSheet, Text, View } from "react-native";

import { WrenButton } from "../../src/components/WrenButton";
import { WrenMark } from "../../src/components/WrenMark";
import { WrenScreen } from "../../src/components/WrenScreen";
import { useSingleNavigation } from "../../src/components/useSingleNavigation";
import { wrenColors, wrenSpace, wrenTextStyles } from "../../src/design/wren";

export default function OnboardingWelcomeScreen() {
  const navigateOnce = useSingleNavigation();
  return (
    <WrenScreen contentStyle={styles.content} scroll={false} title="Welcome">
      <View style={styles.hero}>
        <WrenMark size={56} />
        <Text accessibilityRole="header" style={styles.heading}>
          Your wallet, on your device.
        </Text>
        <Text style={styles.body}>
          Wren starts without a signing account. Add a Watch account to track an
          EVM address.
        </Text>
      </View>
      <WrenButton
        label="Get started"
        onPress={() => navigateOnce("/onboarding/security")}
      />
    </WrenScreen>
  );
}

const styles = StyleSheet.create({
  body: { ...wrenTextStyles.body, color: wrenColors.textTertiary },
  content: { flex: 1, justifyContent: "space-between" },
  heading: wrenTextStyles.display,
  hero: { gap: wrenSpace[5], paddingTop: wrenSpace[10] },
});
