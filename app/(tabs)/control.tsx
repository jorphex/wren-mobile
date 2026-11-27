import { useFocusEffect } from "expo-router";
import {
  useCallback,
  useRef,
  useState,
  type ComponentRef,
  type RefObject,
} from "react";
import type { Pressable } from "react-native";

import { WrenIcon, type WrenIconName } from "../../src/components/WrenIcon";
import { WrenLedgerSection } from "../../src/components/WrenLedger";
import { WrenListRow } from "../../src/components/WrenListRow";
import { WrenScreen } from "../../src/components/WrenScreen";
import { WrenSheet } from "../../src/components/WrenSheet";
import { useSingleAction } from "../../src/components/useSingleAction";
import { useSingleNavigation } from "../../src/components/useSingleNavigation";
import {
  ConnectedSessions,
  useWalletConnectDisconnect,
  WalletConnectDisconnectReview,
} from "../../src/components/walletConnect/ConnectedSessions";
import { useWalletConnectContext } from "../../src/components/walletConnect/WalletConnectProvider";
import { wrenColors } from "../../src/design/wren";

type ControlRow = Readonly<{
  title: string;
  icon: WrenIconName;
  open: () => void;
  launcher?: RefObject<ComponentRef<typeof Pressable> | null>;
}>;

export default function ControlScreen() {
  const navigateOnce = useSingleNavigation();
  const sheetFlight = useSingleAction();
  const [connectionsOpen, setConnectionsOpen] = useState(false);
  const connectionsLauncher = useRef<ComponentRef<typeof Pressable>>(null);
  const { configuredChains, controller, signingAccountPresent } =
    useWalletConnectContext();
  const disconnect = useWalletConnectDisconnect(controller);
  const closeConnections = () => {
    setConnectionsOpen(false);
    disconnect.clearStatus();
    sheetFlight.release();
  };
  useFocusEffect(useCallback(() => () => setConnectionsOpen(false), []));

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
      open: () => sheetFlight.run(() => setConnectionsOpen(true)),
      launcher: connectionsLauncher,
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
  const aboutRows: readonly ControlRow[] = [
    {
      title: "About Wren",
      icon: "info",
      open: () => navigateOnce("/settings/about"),
    },
  ];

  return (
    <>
      <WrenScreen presentation="tab" title="Control">
        <ControlSection title="Wallet" rows={walletRows} />
        <ControlSection title="Tools" rows={toolRows} />
        <ControlSection rows={aboutRows} />
      </WrenScreen>
      <WrenSheet
        dismissDisabled={controller.busy}
        onClose={closeConnections}
        onShown={sheetFlight.release}
        restoreFocusRef={connectionsLauncher}
        title="Connected apps"
        visible={connectionsOpen}
      >
        <ConnectedSessions
          {...disconnect.sessionProps}
          configuredChains={configuredChains}
          controller={controller}
          onConnect={() => {
            if (
              navigateOnce({
                pathname: "/",
                params: { sheet: "walletconnect" },
              })
            ) {
              closeConnections();
            }
          }}
          signingAccountPresent={signingAccountPresent}
        />
      </WrenSheet>
      <WalletConnectDisconnectReview {...disconnect.reviewProps} />
    </>
  );
}

function ControlSection({
  rows,
  ...section
}: {
  readonly rows: readonly ControlRow[];
  readonly title?: string;
}) {
  return (
    <WrenLedgerSection {...section}>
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
          ref={row.launcher ?? null}
          showChevron
          title={row.title}
        />
      ))}
    </WrenLedgerSection>
  );
}
