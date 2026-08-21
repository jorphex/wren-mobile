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
    labelVisible?: boolean;
    supportingText?: string;
    error?: string;
    /** Human copy uses Recursive; addresses, URLs, quantities, and paths use Fira Code. */
    valueRole?: "text" | "technical";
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
      labelVisible = true,
      placeholderTextColor = wrenColors.textDisabled,
      style,
      supportingText,
      valueRole = "text",
      ...props
    },
    ref,
  ) {
    return (
      <View style={styles.group}>
        {labelVisible ? <Text style={styles.label}>{label}</Text> : null}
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
          style={[
            styles.input,
            valueRole === "technical" && styles.technicalInput,
            error && styles.inputError,
            style,
          ]}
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
    fontFamily: wrenFonts.uiRegular,
    fontSize: 15,
    lineHeight: 21,
    minHeight: wrenTargets.input,
    paddingHorizontal: wrenSpace[3],
    paddingVertical: wrenSpace[3],
  },
  technicalInput: { fontFamily: wrenFonts.monoRegular },
  inputError: { borderColor: wrenColors.danger },
  supporting: wrenTextStyles.caption,
  error: { ...wrenTextStyles.caption, color: wrenColors.danger },
});
