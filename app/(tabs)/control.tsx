import { Image, StyleSheet, Text, View } from "react-native";

import { WrenIcon, type WrenIconName } from "../../src/components/WrenIcon";
import { WrenListSection } from "../../src/components/WrenLedger";
import { WrenListRow } from "../../src/components/WrenListRow";
import { WrenMark } from "../../src/components/WrenMark";
import { WrenScreen } from "../../src/components/WrenScreen";
import { useSingleNavigation } from "../../src/components/useSingleNavigation";
import {
  useWrenLargeTextLayout,
  wrenColors,
  wrenFonts,
  wrenSpace,
  wrenTextStyles,
} from "../../src/design/wren";

type ControlRow = Readonly<{
  title: string;
  subtitle: string;
  icon: WrenIconName;
  open: () => void;
}>;

export default function ControlScreen() {
  const navigateOnce = useSingleNavigation();
  const walletRows: readonly ControlRow[] = [
    {
      title: "Accounts",
      subtitle: "Signing and watch-only wallets.",
      icon: "account",
      open: () => navigateOnce("/accounts"),
    },
    {
      title: "Connected apps",
      subtitle: "Sessions and account access.",
      icon: "apps",
      open: () =>
        navigateOnce({ pathname: "/", params: { sheet: "connections" } }),
    },
    {
      title: "Networks",
      subtitle: "Chains and RPC endpoints.",
      icon: "network",
      open: () => navigateOnce("/networks"),
    },
    {
      title: "Settings",
      subtitle: "Privacy, alerts, and data.",
      icon: "settings",
      open: () => navigateOnce("/settings"),
    },
  ];
  const toolRows: readonly ControlRow[] = [
    {
      title: "Contacts",
      subtitle: "Saved address labels.",
      icon: "contacts",
      open: () => navigateOnce("/contacts"),
    },
    {
      title: "Tokens",
      subtitle: "Visibility and custom assets.",
      icon: "tokens",
      open: () => navigateOnce("/assets"),
    },
    {
      title: "Inspector",
      subtitle: "Read-only request tools.",
      icon: "activity",
      open: () => navigateOnce("/inspector"),
    },
  ];

  return (
    <WrenScreen
      backgroundMotionSeed={2}
      hero={<ControlHero />}
      presentation="tab"
      title="Control"
    >
      <ControlSection label="Wallet" rows={walletRows} />
      <ControlSection label="Tools" rows={toolRows} />
    </WrenScreen>
  );
}

function ControlHero() {
  const largeText = useWrenLargeTextLayout();
  return (
    <View style={styles.heroRoot}>
      <View style={styles.brandRow}>
        <View accessibilityLabel="Wren" accessible style={styles.wordmark}>
          <WrenMark size={28} />
          <Text style={styles.wordmarkText}>Wren</Text>
        </View>
      </View>
      <View style={[styles.hero, largeText && styles.heroLargeText]}>
        <View style={[styles.heroCopy, largeText && styles.heroCopyLargeText]}>
          <Text style={styles.eyebrow}>Wallet management</Text>
          <Text accessibilityRole="header" style={styles.heroTitle}>
            Control center
          </Text>
          <Text style={styles.heroSubtitle}>
            Accounts, networks, permissions, and wallet behavior.
          </Text>
        </View>
        <Image
          accessibilityIgnoresInvertColors
          accessibilityLabel="Wren bird"
          resizeMode="contain"
          source={controlBird}
          style={[styles.bird, largeText && styles.birdLargeText]}
        />
      </View>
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
          onPress={row.open}
          showChevron
          subtitle={row.subtitle}
          title={row.title}
        />
      ))}
    </WrenListSection>
  );
}

const controlBird =
  require("../../assets/ui/wren-control-center-v1.png") as number;

const styles = StyleSheet.create({
  heroRoot: { gap: wrenSpace[2] },
  brandRow: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
    minHeight: 48,
  },
  wordmark: {
    alignItems: "center",
    flexDirection: "row",
    gap: wrenSpace[2],
  },
  wordmarkText: {
    color: wrenColors.textPrimary,
    fontFamily: wrenFonts.uiSemibold,
    fontSize: 16,
    lineHeight: 21,
  },
  hero: {
    justifyContent: "center",
    minHeight: 126,
    overflow: "hidden",
    paddingHorizontal: wrenSpace[3],
    paddingRight: 132,
    position: "relative",
  },
  heroLargeText: {
    minHeight: 164,
    paddingRight: wrenSpace[3],
  },
  heroCopy: { maxWidth: 230 },
  heroCopyLargeText: { maxWidth: "100%" },
  eyebrow: {
    ...wrenTextStyles.caption,
    fontFamily: wrenFonts.monoRegular,
    letterSpacing: 1,
    textTransform: "uppercase",
  },
  heroTitle: {
    ...wrenTextStyles.title,
    fontSize: 25,
    lineHeight: 31,
    marginTop: wrenSpace[1],
  },
  heroSubtitle: {
    ...wrenTextStyles.small,
    color: wrenColors.textMuted,
    marginTop: wrenSpace[2],
  },
  bird: {
    bottom: -2,
    height: 122,
    position: "absolute",
    right: 6,
    width: 122,
  },
  birdLargeText: { opacity: 0.18 },
});
