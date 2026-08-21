import {
  Image,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";

import { WrenIcon, type WrenIconName } from "../../src/components/WrenIcon";
import { WrenListRow } from "../../src/components/WrenListRow";
import { WrenScreen } from "../../src/components/WrenScreen";
import { useSingleNavigation } from "../../src/components/useSingleNavigation";
import { wrenColors, wrenSpace, wrenTextStyles } from "../../src/design/wren";

type ControlRow = Readonly<{
  title: string;
  subtitle: string;
  icon: WrenIconName;
  open: () => void;
}>;

export default function ControlScreen() {
  const navigateOnce = useSingleNavigation();
  const { fontScale } = useWindowDimensions();
  const showWren = fontScale < 1.35;
  const walletRows: readonly ControlRow[] = [
    {
      title: "Accounts",
      subtitle: "Manage wallets and read-only accounts",
      icon: "account",
      open: () => navigateOnce("/accounts"),
    },
    {
      title: "Earn",
      subtitle: "View positions and fixed-policy actions",
      icon: "earn",
      open: () => navigateOnce("/earn"),
    },
    {
      title: "Contacts",
      subtitle: "Save names for addresses",
      icon: "contacts",
      open: () => navigateOnce("/contacts"),
    },
    {
      title: "Connected apps",
      subtitle: "Pair apps, review access, and disconnect",
      icon: "apps",
      open: () =>
        navigateOnce({ pathname: "/", params: { sheet: "connections" } }),
    },
  ];
  const configurationRows: readonly ControlRow[] = [
    {
      title: "Settings",
      subtitle: "Privacy, notifications, and app information",
      icon: "settings",
      open: () => navigateOnce("/settings"),
    },
    {
      title: "Networks",
      subtitle: "Choose networks and manage connections",
      icon: "network",
      open: () => navigateOnce("/networks"),
    },
    {
      title: "Tokens",
      subtitle: "Manage tokens shown in Wren",
      icon: "tokens",
      open: () => navigateOnce("/assets"),
    },
  ];

  return (
    <WrenScreen
      backgroundMotionSeed={2}
      headerAction={
        showWren ? (
          <Image
            accessible={false}
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            resizeMode="contain"
            source={controlCenterWren}
            style={styles.wren}
          />
        ) : null
      }
      presentation="tab"
      subtitle="Manage accounts, connected apps, networks, and tokens."
      title="Control"
    >
      <ControlSection label="Wallet" rows={walletRows} />
      <ControlSection label="Configuration" rows={configurationRows} />
    </WrenScreen>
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
    <View style={styles.section}>
      <Text accessibilityRole="header" style={styles.sectionLabel}>
        {label}
      </Text>
      {rows.map((row, index) => (
        <WrenListRow
          key={row.title}
          accessibilityHint={`Opens ${row.title}`}
          divided={index < rows.length - 1}
          leading={
            <WrenIcon color={wrenColors.gold} name={row.icon} size={20} />
          }
          onPress={row.open}
          showChevron
          style={styles.row}
          subtitle={row.subtitle}
          title={row.title}
        />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  wren: { height: 60, width: 60 },
  section: { gap: wrenSpace[1] },
  sectionLabel: {
    ...wrenTextStyles.small,
    color: wrenColors.textSecondary,
    fontFamily: wrenTextStyles.caption.fontFamily,
    paddingHorizontal: wrenSpace[2],
  },
  row: {
    minHeight: 64,
    paddingHorizontal: wrenSpace[2],
    paddingVertical: wrenSpace[2],
  },
});

const controlCenterWren =
  require("../../assets/ui/wren-control-center-v1.png") as number;
