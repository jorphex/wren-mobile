import {
  Children,
  Fragment,
  isValidElement,
  type PropsWithChildren,
  type ReactNode,
} from "react";
import type { StyleProp, ViewStyle } from "react-native";
import { StyleSheet, useWindowDimensions, View } from "react-native";

import { useWrenLargeTextLayout, wrenSpace, wrenTargets } from "../design/wren";

export type WrenActionShelfProps = PropsWithChildren<{
  /** Stack actions at large text sizes before labels or consequences collide. */
  readonly style?: StyleProp<ViewStyle>;
}>;

/** React.Children does not flatten fragments, but every action needs its own gap-owning cell. */
function flattenActions(children: ReactNode): ReactNode[] {
  return Children.toArray(children).flatMap((child) =>
    isValidElement<{ children?: ReactNode }>(child) && child.type === Fragment
      ? flattenActions(child.props.children)
      : [child],
  );
}

/**
 * A compact, fixed action group for WrenScreen.actionShelf. It deliberately
 * owns no action semantics: routes retain their authority and busy fencing.
 */
export function WrenActionShelf({ children, style }: WrenActionShelfProps) {
  const largeText = useWrenLargeTextLayout();
  const { width } = useWindowDimensions();
  const stacked = largeText || width < 360;
  const actions = flattenActions(children);
  return (
    <View style={[styles.root, stacked && styles.stacked, style]}>
      {actions.map((child, index) => (
        <View
          key={`action-${index}`}
          style={[styles.action, stacked && styles.actionStacked]}
        >
          {child}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    alignItems: "stretch",
    flexDirection: "row",
    gap: wrenSpace[3],
    minHeight: wrenTargets.action,
  },
  action: { flex: 1, minHeight: wrenTargets.action },
  stacked: { flexDirection: "column" },
  actionStacked: { flex: 0 },
});
