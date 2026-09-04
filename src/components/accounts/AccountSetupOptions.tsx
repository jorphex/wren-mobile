import type { ReactNode } from "react";
import { StyleSheet, Text } from "react-native";

import { wrenColors, wrenTextStyles } from "../../design/wren";
import { WrenIcon, type WrenIconName } from "../WrenIcon";
import { WrenListSection } from "../WrenLedger";
import { WrenListRow } from "../WrenListRow";

export function AccountSetupGroup({
  children,
  title,
}: Readonly<{ children: ReactNode; title: string }>) {
  return <WrenListSection title={title}>{children}</WrenListSection>;
}

export function AccountSetupOption({
  disabled = false,
  icon,
  onPress,
  subtitle,
  title,
  working = false,
}: Readonly<{
  disabled?: boolean;
  icon: WrenIconName;
  onPress: () => void;
  subtitle: string;
  title: string;
  working?: boolean;
}>) {
  return (
    <WrenListRow
      accessibilityLabel={`${title}, ${subtitle}`}
      {...(working
        ? { accessibilityHint: "A protected native flow is opening" }
        : {})}
      disabled={disabled}
      leading={<WrenIcon color={wrenColors.gold} name={icon} size={19} />}
      onPress={onPress}
      subtitle={subtitle}
      title={title}
      trailing={
        working ? <Text style={styles.working}>Opening…</Text> : undefined
      }
    />
  );
}

const styles = StyleSheet.create({
  working: { ...wrenTextStyles.caption, color: wrenColors.textMuted },
});
