import type { PropsWithChildren } from "react";
import { StyleSheet, Text, View } from "react-native";

import { wrenColors, wrenSpace, wrenTextStyles } from "../design/wren";

const trustCopy = {
  anchored: "Anchored network evidence",
  reviewed: "Bundled Wren-reviewed catalog",
  "configured-rpc": "Observed via your configured RPC — unverified",
  "third-party": "Third-party data — not verified by Wren",
} as const;

export type WrenEvidenceTextProps = PropsWithChildren<{
  trust: keyof typeof trustCopy;
}>;

export function WrenEvidenceText({ children, trust }: WrenEvidenceTextProps) {
  return (
    <View accessible style={styles.row}>
      <View
        accessibilityElementsHidden
        style={[
          styles.dot,
          trust !== "anchored" && trust !== "reviewed" && styles.dotUnverified,
        ]}
      />
      <Text style={styles.text}>
        {children ? `${String(children)} · ` : ""}
        {trustCopy[trust]}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { alignItems: "flex-start", flexDirection: "row", gap: wrenSpace[2] },
  dot: {
    backgroundColor: wrenColors.moss,
    height: 6,
    marginTop: 5,
    width: 6,
  },
  dotUnverified: { backgroundColor: wrenColors.warning },
  text: { ...wrenTextStyles.caption, flex: 1 },
});
