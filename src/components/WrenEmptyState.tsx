import type { ReactNode } from "react";
import type {
  ImageSourcePropType,
  ImageStyle,
  StyleProp,
  ViewStyle,
} from "react-native";
import {
  Image,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";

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

/**
 * Wren's illustration-led empty module: copy remains the authority while an
 * approved pixel master dissolves into the wallet canvas.
 */
export function WrenEmptyState({
  action,
  expanded = false,
  image,
  imageStyle,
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
      <Image
        accessibilityElementsHidden
        resizeMode="contain"
        source={image}
        style={[
          styles.image,
          expanded && styles.expandedImage,
          imageStyle,
          largeText && styles.largeTextImage,
        ]}
      />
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
    minHeight: 132,
    overflow: "hidden",
    paddingHorizontal: wrenSpace[4],
    paddingVertical: wrenSpace[4],
    position: "relative",
  },
  expanded: { minHeight: 210, paddingVertical: wrenSpace[6] },
  image: {
    bottom: -26,
    height: 178,
    opacity: 0.86,
    position: "absolute",
    right: -10,
    width: 252,
  },
  expandedImage: {
    bottom: -18,
    height: 204,
    right: -8,
    width: 252,
  },
  copy: { maxWidth: "62%", zIndex: 1 },
  largeTextRoot: { minHeight: 176 },
  largeTextImage: { display: "none" },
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
