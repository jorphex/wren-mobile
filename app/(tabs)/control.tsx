import { Image, StyleSheet, Text, View } from "react-native";

import { WrenIcon, type WrenIconName } from "../../src/components/WrenIcon";
import { WrenListSection } from "../../src/components/WrenLedger";
import { WrenListRow } from "../../src/components/WrenListRow";
import { WrenScreen } from "../../src/components/WrenScreen";
import { useSingleNavigation } from "../../src/components/useSingleNavigation";
import { wrenColors, wrenSpace, wrenTextStyles } from "../../src/design/wren";

type ControlRow = Readonly<{
  title: string;
  icon: WrenIconName;
  open: () => void;
}>;

export default function ControlScreen() {
  const navigateOnce = useSingleNavigation();
  const walletRows: readonly ControlRow[] = [
    {
      title: "Accounts",
      icon: "account",
      open: () => navigateOnce("/accounts"),
    },
    {
      title: "Connected apps",
      icon: "apps",
      open: () =>
        navigateOnce({ pathname: "/", params: { sheet: "connections" } }),
    },
    {
      title: "Networks",
      icon: "network",
      open: () => navigateOnce("/networks"),
    },
    {
      title: "Settings",
      icon: "settings",
      open: () => navigateOnce("/settings"),
    },
  ];
  const toolRows: readonly ControlRow[] = [
    {
      title: "Contacts",
      icon: "contacts",
      open: () => navigateOnce("/contacts"),
    },
    {
      title: "Tokens",
      icon: "tokens",
      open: () => navigateOnce("/assets"),
    },
    {
      title: "Inspector",
      icon: "activity",
      open: () => navigateOnce("/inspector"),
    },
  ];

  return (
    <WrenScreen hero={<ControlHero />} presentation="tab" title="Control">
      <ControlSection label="Wallet" rows={walletRows} />
      <ControlSection label="Tools" rows={toolRows} />
    </WrenScreen>
  );
}

function ControlHero() {
  return (
    <View accessible accessibilityRole="header" style={styles.hero}>
      <Image
        accessibilityIgnoresInvertColors
        accessibilityLabel="Wren bird"
        resizeMode="contain"
        source={controlBird}
        style={styles.bird}
      />
      <Text style={styles.heroTitle}>Control</Text>
    </View>
  );
}

function ControlSection({
  label,
  rows,
}: {
  readonly label: string;
  readonly rows: readonly ControlRow[];
}) {
  return (
    <WrenListSection title={label}>
      {rows.map((row) => (
        <WrenListRow
          key={row.title}
          leading={
            <WrenIcon color={wrenColors.gold} name={row.icon} size={20} />
          }
          leadingTreatment="flat"
          onPress={row.open}
          showChevron
          title={row.title}
        />
      ))}
    </WrenListSection>
  );
}

const controlBird = require("../../assets/ui/wren-bird.png") as number;

const styles = StyleSheet.create({
  hero: {
    alignItems: "center",
    flexDirection: "row",
    gap: wrenSpace[2],
    minHeight: 48,
  },
  heroTitle: {
    ...wrenTextStyles.title,
    fontSize: 20,
    lineHeight: 25,
  },
  bird: {
    height: 28,
    width: 28,
  },
});
