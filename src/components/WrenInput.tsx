import { forwardRef } from "react";
import type { TextInputProps } from "react-native";
import { StyleSheet, Text, TextInput, View } from "react-native";

import {
  wrenColors,
  wrenFonts,
  wrenRadii,
  wrenSpace,
  wrenTargets,
  wrenTextStyles,
} from "../design/wren";

export type WrenInputProps = TextInputProps &
  Readonly<{
    label: string;
    supportingText?: string;
    error?: string;
  }>;

export const WrenInput = forwardRef<TextInput, WrenInputProps>(
  function WrenInput(
    {
      accessibilityLabel,
      accessibilityHint,
      accessibilityState,
      editable = true,
      error,
      label,
      placeholderTextColor = wrenColors.textDisabled,
      style,
      supportingText,
      ...props
    },
    ref,
  ) {
    return (
      <View style={styles.group}>
        <Text style={styles.label}>{label}</Text>
        <TextInput
          {...props}
          ref={ref}
          accessibilityHint={error ?? accessibilityHint ?? supportingText}
          accessibilityLabel={accessibilityLabel ?? label}
          accessibilityState={{
            ...accessibilityState,
            disabled: accessibilityState?.disabled ?? !editable,
          }}
          editable={editable}
          placeholderTextColor={placeholderTextColor}
          style={[styles.input, error && styles.inputError, style]}
        />
        {error ? (
          <Text accessibilityRole="alert" style={styles.error}>
            {error}
          </Text>
        ) : supportingText ? (
          <Text style={styles.supporting}>{supportingText}</Text>
        ) : null}
      </View>
    );
  },
);

const styles = StyleSheet.create({
  group: { gap: wrenSpace[2] },
  label: {
    ...wrenTextStyles.caption,
    color: wrenColors.textSecondary,
    fontFamily: wrenFonts.uiSemibold,
  },
  input: {
    backgroundColor: wrenColors.inset,
    borderColor: wrenColors.border,
    borderRadius: wrenRadii.input,
    borderWidth: 2,
    color: wrenColors.textPrimary,
    fontFamily: wrenFonts.monoRegular,
    fontSize: 15,
    lineHeight: 21,
    minHeight: wrenTargets.input,
    paddingHorizontal: wrenSpace[3],
    paddingVertical: wrenSpace[3],
  },
  inputError: { borderColor: wrenColors.danger },
  supporting: wrenTextStyles.caption,
  error: { ...wrenTextStyles.caption, color: wrenColors.danger },
});
