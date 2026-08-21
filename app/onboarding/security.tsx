import { useRouter } from "expo-router";
import { StyleSheet, Text, View } from "react-native";

import { WrenButton } from "../../src/components/WrenButton";
import { WrenIcon } from "../../src/components/WrenIcon";
import { WrenScreen } from "../../src/components/WrenScreen";
import { useSingleNavigation } from "../../src/components/useSingleNavigation";
import { wrenColors, wrenSpace, wrenTextStyles } from "../../src/design/wren";

export default function OnboardingSecurityScreen() {
  const router = useRouter();
  const navigateOnce = useSingleNavigation();
  return (
    <WrenScreen
      backLabel="Welcome"
      contentStyle={styles.content}
      footer={
        <WrenButton
          label="Continue"
          onPress={() => navigateOnce("/onboarding/start")}
        />
      }
      onBack={() => router.back()}
      title="About recovery"
    >
      <View style={styles.copy}>
        <WrenIcon color={wrenColors.warning} name="alert" size={28} />
        <Text accessibilityRole="header" style={styles.heading}>
          Recovery phrase
        </Text>
        <Text style={styles.body}>
          Your recovery phrase controls your wallet. Never share it. Wren cannot
          recover a lost phrase or undo a transaction.
        </Text>
        <Text style={styles.note}>
          Before saving a local wallet, Wren asks your device to protect it.
        </Text>
      </View>
    </WrenScreen>
  );
}

const styles = StyleSheet.create({
  body: { ...wrenTextStyles.body, color: wrenColors.textTertiary },
  content: { flex: 1 },
  copy: { gap: wrenSpace[4], paddingTop: wrenSpace[8] },
  heading: wrenTextStyles.heading,
  note: { ...wrenTextStyles.small, color: wrenColors.textSecondary },
});
