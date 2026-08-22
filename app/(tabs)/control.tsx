import { Image, StyleSheet } from "react-native";

import { WrenIcon, type WrenIconName } from "../../src/components/WrenIcon";
import { WrenLedgerSection } from "../../src/components/WrenLedger";
import { WrenListRow } from "../../src/components/WrenListRow";
import { WrenScreen } from "../../src/components/WrenScreen";
import { useSingleNavigation } from "../../src/components/useSingleNavigation";
import { useWrenLargeTextLayout, wrenColors } from "../../src/design/wren";

type ControlRow = Readonly<{
  title: string;
  subtitle: string;
  icon: WrenIconName;
  open: () => void;
}>;

export default function ControlScreen() {
  const navigateOnce = useSingleNavigation();
  const largeText = useWrenLargeTextLayout();
  const walletRows: readonly ControlRow[] = [
    {
      title: "Accounts",
      subtitle: "Manage signing and watch-only accounts.",
      icon: "account",
      open: () => navigateOnce("/accounts"),
    },
    {
      title: "Earn",
      subtitle: "Review selected vaults and positions.",
      icon: "earn",
      open: () => navigateOnce("/earn"),
    },
    {
      title: "Contacts",
      subtitle: "Save labels; compare the full address before signing.",
      icon: "contacts",
      open: () => navigateOnce("/contacts"),
    },
    {
      title: "Connected apps",
      subtitle: "Pair apps, review access, and disconnect.",
      icon: "apps",
      open: () =>
        navigateOnce({ pathname: "/", params: { sheet: "connections" } }),
    },
  ];
  const toolRows: readonly ControlRow[] = [
    {
      title: "Networks",
      subtitle: "Choose networks and manage RPC connections.",
      icon: "network",
      open: () => navigateOnce("/networks"),
    },
    {
      title: "Tokens",
      subtitle: "Manage recognized and custom assets.",
      icon: "tokens",
      open: () => navigateOnce("/assets"),
    },
    {
      title: "Inspector",
      subtitle: "Inspect requests locally without signing.",
      icon: "activity",
      open: () => navigateOnce("/inspector"),
    },
    {
      title: "Settings",
      subtitle: "Privacy, notifications, data, and app information.",
      icon: "settings",
      open: () => navigateOnce("/settings"),
    },
  ];

  return (
    <WrenScreen
      backgroundMotionSeed={2}
      headerAction={
        !largeText ? (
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
      subtitle="Accounts, app access, networks, and wallet tools."
      title="Control"
    >
      <ControlSection label="Wallet" rows={walletRows} />
      <ControlSection label="Tools" rows={toolRows} />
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
    <WrenLedgerSection title={label}>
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
          subtitle={row.subtitle}
          title={row.title}
        />
      ))}
    </WrenLedgerSection>
  );
}

const styles = StyleSheet.create({
  wren: { height: 60, width: 60 },
});

const controlCenterWren =
  require("../../assets/ui/wren-control-center-v1.png") as number;
