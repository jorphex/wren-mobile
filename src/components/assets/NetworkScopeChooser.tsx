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

export type { NetworkScope } from "./networkScopePresentation";

export function NetworkScopeChooser({
  homeNetworkName,
  onChooseAll,
  onChooseHome,
  scope,
}: Readonly<{
  homeNetworkName: string;
  onChooseAll: () => void;
  onChooseHome: () => void;
  scope: NetworkScope;
}>) {
  const presentation = networkScopeChooserPresentation(homeNetworkName);

  return (
    <View style={styles.container}>
      <Text style={styles.copy}>{networkScopeChooserCopy}</Text>
      <WrenSunkenWell style={styles.well}>
        <WrenSelectionGroup style={styles.options}>
          <WrenSelectionOption
            accessibilityHint={presentation.all.accessibilityHint}
            compact
            label={presentation.all.label}
            onPress={onChooseAll}
            selected={scope === "all"}
            style={styles.option}
          />
          <WrenSelectionOption
            accessibilityHint={presentation.home.accessibilityHint}
            compact
            label={presentation.home.label}
            onPress={onChooseHome}
            selected={scope === "home"}
            style={styles.option}
          />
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
