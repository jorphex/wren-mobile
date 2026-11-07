import { WrenIcon, type WrenIconName } from "../../src/components/WrenIcon";
import { WrenLedgerSection } from "../../src/components/WrenLedger";
import { WrenListRow } from "../../src/components/WrenListRow";
import { WrenScreen } from "../../src/components/WrenScreen";
import { useSingleNavigation } from "../../src/components/useSingleNavigation";
import { wrenColors } from "../../src/design/wren";

type ControlRow = Readonly<{
  title: string;
  icon: WrenIconName;
  open: () => void;
}>;

/**
 * Control center, following the approved mock composition: framed
 * Wallet/Tools/Support sections of whole-row destinations, square icon slots,
 * neutral icon treatment, no hero artwork and no counts after labels.
 */
export default function ControlScreen() {
  const navigateOnce = useSingleNavigation();
  const walletRows: readonly ControlRow[] = [
    {
      title: "Accounts",
      icon: "account",
      open: () => navigateOnce("/accounts"),
    },
    {
      title: "Tokens",
      icon: "tokens",
      open: () => navigateOnce("/assets"),
    },
    {
      title: "Contacts",
      icon: "contacts",
      open: () => navigateOnce("/contacts"),
    },
    {
      title: "Token approvals",
      icon: "link",
      open: () => navigateOnce("/approvals"),
    },
    {
      title: "Vaults",
      icon: "key",
      open: () => navigateOnce("/vaults"),
    },
    {
      title: "Connected apps",
      icon: "apps",
      open: () =>
        navigateOnce({ pathname: "/", params: { sheet: "connections" } }),
    },
  ];
  const toolRows: readonly ControlRow[] = [
    {
      title: "Networks",
      icon: "network",
      open: () => navigateOnce("/networks"),
    },
    {
      title: "Inspector",
      icon: "search",
      open: () => navigateOnce("/inspector"),
    },
    {
      title: "Settings",
      icon: "settings",
      open: () => navigateOnce("/settings"),
    },
  ];
  const supportRows: readonly ControlRow[] = [
    {
      title: "About Wren",
      icon: "info",
      open: () => navigateOnce("/settings/about"),
    },
  ];

  return (
    <WrenScreen presentation="tab" title="Control">
      <ControlSection label="Wallet" rows={walletRows} />
      <ControlSection label="Tools" rows={toolRows} />
      <ControlSection label="Support" rows={supportRows} />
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
      {rows.map((row) => (
        <WrenListRow
          key={row.title}
          leading={
            <WrenIcon
              color={wrenColors.textSecondary}
              name={row.icon}
              size={19}
            />
          }
          onPress={row.open}
          showChevron
          title={row.title}
        />
      ))}
    </WrenLedgerSection>
  );
}
