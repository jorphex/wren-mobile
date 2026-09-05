import type { ReactNode } from "react";
import type {
  ImageSourcePropType,
  ImageStyle,
  StyleProp,
  ViewStyle,
} from "react-native";
import { StyleSheet, Text, useWindowDimensions, View } from "react-native";

import {
  wrenColors,
  wrenSpace,
  wrenTextScale,
  wrenTextStyles,
} from "../design/wren";

export type WrenEmptyStateProps = Readonly<{
  title: string;
  message: string;
  image: ImageSourcePropType;
  action?: ReactNode;
  expanded?: boolean;
  imageStyle?: StyleProp<ImageStyle>;
  style?: StyleProp<ViewStyle>;
}>;

/** Compact copy-first empty state within its owning collection. */
export function WrenEmptyState({
  action,
  expanded = false,
  image: _image,
  imageStyle: _imageStyle,
  message,
  style,
  title,
}: WrenEmptyStateProps) {
  const { fontScale } = useWindowDimensions();
  const largeText = fontScale >= wrenTextScale.large;
  return (
    <View
      style={[
        styles.root,
        expanded && styles.expanded,
        largeText && styles.largeTextRoot,
        style,
      ]}
    >
      <View style={[styles.copy, largeText && styles.largeTextCopy]}>
        <Text style={styles.title}>{title}</Text>
        <Text style={styles.message}>{message}</Text>
        {action ? <View style={styles.action}>{action}</View> : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    justifyContent: "center",
    minHeight: 96,
    overflow: "hidden",
    paddingHorizontal: wrenSpace[4],
    paddingVertical: wrenSpace[4],
    position: "relative",
  },
  expanded: { minHeight: 112, paddingVertical: wrenSpace[6] },
  copy: { maxWidth: "100%", zIndex: 1 },
  largeTextRoot: { minHeight: 112 },
  largeTextCopy: { maxWidth: "100%" },
  title: {
    ...wrenTextStyles.small,
    color: wrenColors.textPrimary,
    fontFamily: wrenTextStyles.heading.fontFamily,
  },
  message: {
    ...wrenTextStyles.caption,
    color: wrenColors.textTertiary,
    marginTop: wrenSpace[1],
  },
  action: { alignItems: "flex-start", marginTop: wrenSpace[4] },
});
