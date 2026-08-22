import { StyleSheet, Text } from "react-native";

import { wrenColors, wrenSpace, wrenTextStyles } from "../../design/wren";
import { WrenButton } from "../WrenButton";
import { WrenNotice } from "../WrenNotice";

export function HomeVaultNotice({
  actionLabel,
  busy,
  busyLabel,
  error,
  message,
  onPress,
  title,
}: Readonly<{
  actionLabel: string;
  busy: boolean;
  busyLabel: string;
  error: string | undefined;
  message: string;
  onPress: () => void;
  title: string;
}>) {
  return (
    <WrenNotice message={message} title={title} tone="warning">
      {error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      ) : null}
      <WrenButton
        busy={busy}
        busyLabel={busyLabel}
        label={actionLabel}
        onPress={onPress}
        style={styles.action}
      />
    </WrenNotice>
  );
}

const styles = StyleSheet.create({
  action: { alignSelf: "flex-start", marginTop: wrenSpace[2] },
  error: { ...wrenTextStyles.small, color: wrenColors.danger },
});
