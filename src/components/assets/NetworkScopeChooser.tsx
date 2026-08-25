import { StyleSheet, Text, View } from "react-native";

import {
  WrenSelectionGroup,
  WrenSelectionOption,
} from "../WrenSelection";
import { WrenSunkenWell } from "../WrenSurface";
import { wrenColors, wrenSpace, wrenTextStyles } from "../../design/wren";
import {
  networkScopeChooserCopy,
  networkScopeChooserPresentation,
  type NetworkScope,
} from "./networkScopePresentation";
import type { EvmChainConfig } from "../../domain/chain";
import { networkPresentationName } from "../../design/networkPresentation";

export type { NetworkScope } from "./networkScopePresentation";

export function NetworkScopeChooser({
  chains,
  onChooseAll,
  onChooseChain,
  scope,
}: Readonly<{
  chains: readonly EvmChainConfig[];
  onChooseAll: () => void;
  onChooseChain: (chain: EvmChainConfig) => void;
  scope: NetworkScope;
}>) {
  const enabledChains = chains.filter((chain) => chain.enabled);

  return (
    <View style={styles.container}>
      <Text style={styles.copy}>{networkScopeChooserCopy}</Text>
      <WrenSunkenWell style={styles.well}>
        <WrenSelectionGroup style={styles.options}>
          <WrenSelectionOption
            accessibilityHint="Shows balances from every enabled network"
            compact
            label="All networks"
            onPress={onChooseAll}
            selected={scope === "all"}
            style={styles.option}
          />
          {enabledChains.map((chain) => {
            const name = networkPresentationName(chain.id, chain.name);
            const presentation = networkScopeChooserPresentation(name);
            return (
              <WrenSelectionOption
                accessibilityHint={presentation.network.accessibilityHint}
                compact
                key={chain.id}
                label={presentation.network.label}
                onPress={() => onChooseChain(chain)}
                selected={scope === chain.id}
                style={styles.option}
              />
            );
          })}
        </WrenSelectionGroup>
      </WrenSunkenWell>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { gap: wrenSpace[2] },
  copy: { ...wrenTextStyles.small, color: wrenColors.textMuted },
  well: { padding: wrenSpace[1] },
  options: { flexDirection: "row", flexWrap: "wrap" },
  option: { flexBasis: 128, flexGrow: 1 },
});
