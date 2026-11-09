import { StyleSheet, Text, View } from "react-native";

import { WrenIcon } from "../WrenIcon";
import { WrenListRow } from "../WrenListRow";
import { WrenFilmFrame } from "../WrenSurface";
import { wrenColors, wrenSpace, wrenTextStyles } from "../../design/wren";
import {
  networkScopeChooserCopy,
  networkScopeChooserPresentation,
  type NetworkScope,
} from "./networkScopePresentation";
import type { EvmChainConfig } from "../../domain/chain";
import { networkPresentationName } from "../../design/networkPresentation";
import { NetworkMark } from "../networks/NetworkMark";

export type { NetworkScope } from "./networkScopePresentation";

export function NetworkScopeChooser({
  chains,
  onChooseAll,
  onChooseChain,
  scope,
  disabled = false,
}: Readonly<{
  chains: readonly EvmChainConfig[];
  onChooseAll: () => void;
  onChooseChain: (chain: EvmChainConfig) => void;
  scope: NetworkScope;
  disabled?: boolean;
}>) {
  const enabledChains = chains.filter((chain) => chain.enabled);

  return (
    <View style={styles.container}>
      <Text style={styles.copy}>{networkScopeChooserCopy}</Text>
      <WrenFilmFrame>
        <View accessibilityRole="radiogroup">
          <WrenListRow
            disabled={disabled}
            accessibilityHint="Shows balances from every enabled network"
            accessibilityRole="radio"
            leading={
              <WrenIcon color={wrenColors.gold} name="network" size={22} />
            }
            onPress={onChooseAll}
            selected={scope === "all"}
            showChevron={false}
            title="All networks"
          />
          {enabledChains.map((chain) => {
            const name = networkPresentationName(chain.id, chain.name);
            const presentation = networkScopeChooserPresentation(name);
            return (
              <View key={chain.id} style={styles.rowSeparated}>
                <WrenListRow
                  disabled={disabled}
                  accessibilityHint={presentation.network.accessibilityHint}
                  accessibilityRole="radio"
                  leading={
                    <NetworkMark
                      chainId={chain.id}
                      size={22}
                      testnet={chain.testnet}
                    />
                  }
                  onPress={() => onChooseChain(chain)}
                  selected={scope === chain.id}
                  showChevron={false}
                  title={presentation.network.label}
                />
              </View>
            );
          })}
        </View>
      </WrenFilmFrame>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { gap: wrenSpace[2] },
  copy: { ...wrenTextStyles.small, color: wrenColors.textMuted },
  rowSeparated: {
    borderTopColor: wrenColors.separator,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
});
