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

/** Compact illustrated empty state within its owning collection or screen. */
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
        importantForAccessibility="no"
        resizeMode="contain"
        source={image}
        style={[styles.image, imageStyle]}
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
    alignItems: "center",
    justifyContent: "center",
    minHeight: 132,
    overflow: "hidden",
    paddingHorizontal: wrenSpace[4],
    paddingVertical: wrenSpace[4],
  },
  expanded: { minHeight: 168, paddingVertical: wrenSpace[6] },
  image: {
    height: 76,
    marginBottom: wrenSpace[3],
    width: 156,
  },
  copy: { alignItems: "center", maxWidth: 280 },
  largeTextRoot: { minHeight: 148 },
  largeTextCopy: { maxWidth: "100%" },
  title: {
    ...wrenTextStyles.small,
    color: wrenColors.textPrimary,
    fontFamily: wrenTextStyles.heading.fontFamily,
    textAlign: "center",
  },
  message: {
    ...wrenTextStyles.caption,
    color: wrenColors.textTertiary,
    marginTop: wrenSpace[1],
    textAlign: "center",
  },
  action: { alignItems: "center", marginTop: wrenSpace[4] },
});
