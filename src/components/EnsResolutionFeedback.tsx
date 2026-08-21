import { StyleSheet, Text, View } from "react-native";

import type { LiveEnsResolution } from "../application/useLiveEnsResolution";
import {
  wrenColors,
  wrenFonts,
  wrenRadii,
  wrenSpace,
  wrenTextStyles,
} from "../design/wren";
import { WrenIcon } from "./WrenIcon";

export function EnsResolutionFeedback({
  resolution,
}: Readonly<{ resolution: LiveEnsResolution }>) {
  if (resolution.phase === "idle") return null;
  if (resolution.phase === "resolving") {
    return (
      <View accessibilityLiveRegion="polite" style={styles.compact}>
        <WrenIcon color={wrenColors.textMuted} name="pending" size={16} />
        <Text style={styles.secondary}>Looking up ENS on Ethereum…</Text>
      </View>
    );
  }
  if (resolution.phase === "unresolved") {
    return (
      <View accessibilityLiveRegion="polite" style={styles.compact}>
        <WrenIcon color={wrenColors.warning} name="alert" size={16} />
        <Text style={styles.warning}>This ENS name could not be resolved.</Text>
      </View>
    );
  }
  return (
    <View
      accessible
      accessibilityLabel={`${resolution.observation.name} resolves on Ethereum to ${resolution.observation.address}`}
      accessibilityLiveRegion="polite"
      style={styles.resolved}
    >
      <WrenIcon color={wrenColors.info} name="link" size={18} />
      <View style={styles.copy}>
        <Text style={styles.name}>{resolution.observation.name}</Text>
        <Text selectable style={styles.address}>
          {resolution.observation.address}
        </Text>
        <Text style={styles.secondary}>
          Ethereum Mainnet · configured RPC observation
        </Text>
        <Text style={styles.secondary}>
          ENS names can change. Confirm the address before adding it.
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  compact: {
    alignItems: "center",
    flexDirection: "row",
    gap: wrenSpace[2],
    minHeight: 24,
  },
  resolved: {
    alignItems: "flex-start",
    backgroundColor: wrenColors.infoSoft,
    borderColor: wrenColors.info,
    borderRadius: wrenRadii.control,
    borderWidth: 1,
    flexDirection: "row",
    gap: wrenSpace[3],
    padding: wrenSpace[3],
  },
  copy: { flex: 1, gap: wrenSpace[1] },
  name: {
    ...wrenTextStyles.small,
    color: wrenColors.textPrimary,
    fontFamily: wrenFonts.uiSemibold,
  },
  address: {
    ...wrenTextStyles.caption,
    color: wrenColors.textSecondary,
    fontFamily: wrenFonts.monoRegular,
  },
  secondary: { ...wrenTextStyles.caption, color: wrenColors.textMuted },
  warning: { ...wrenTextStyles.caption, color: wrenColors.warning },
});
