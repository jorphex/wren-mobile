import type { PropsWithChildren } from "react";
import type { StyleProp, ViewStyle } from "react-native";
import { StyleSheet, View } from "react-native";

import { useWrenLargeTextLayout, wrenSpace } from "../design/wren";

export type WrenActionShelfProps = PropsWithChildren<{
  /** Stack actions at large text sizes before labels or consequences collide. */
  readonly style?: StyleProp<ViewStyle>;
}>;

/**
 * A compact, fixed action group for WrenScreen.actionShelf. It deliberately
 * owns no action semantics: routes retain their authority and busy fencing.
 */
export function WrenActionShelf({ children, style }: WrenActionShelfProps) {
  const largeText = useWrenLargeTextLayout();
  return (
    <View style={[styles.root, largeText && styles.largeText, style]}>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flexDirection: "row", gap: wrenSpace[3], justifyContent: "flex-end" },
  largeText: { alignItems: "stretch", flexDirection: "column" },
});
