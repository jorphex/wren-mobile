import { forwardRef, useState } from "react";
import type { TextInputProps } from "react-native";
import { Platform, StyleSheet, Text, TextInput, View } from "react-native";

import {
  wrenBevels,
  wrenColors,
  wrenFonts,
  wrenLineHeights,
  wrenRadii,
  wrenSpace,
  wrenTargets,
  wrenTextStyles,
  wrenType,
} from "../design/wren";

import { WrenIcon, type WrenIconName } from "./WrenIcon";

export type WrenInputProps = TextInputProps &
  Readonly<{
    label: string;
    labelVisible?: boolean;
    leadingIcon?: WrenIconName;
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
      cursorColor = wrenColors.focus,
      editable = true,
      error,
      label,
      labelVisible = true,
      leadingIcon,
      placeholderTextColor = wrenColors.textMuted,
      selectionColor = Platform.OS === "ios"
        ? wrenColors.focus
        : wrenColors.textSelection,
      selectionHandleColor = wrenColors.gold,
      style,
      supportingText,
      valueRole = "text",
      ...props
    },
    ref,
  ) {
    const [focused, setFocused] = useState(false);
    const requestedStyle = StyleSheet.flatten(style);
    const requestedMinHeight = requestedStyle?.minHeight;
    const requestedHeight = requestedStyle?.height;
    const requestedMaxHeight = requestedStyle?.maxHeight;
    const inputMinimumHeight = Math.max(
      wrenTargets.input,
      typeof requestedMinHeight === "number" ? requestedMinHeight : 0,
    );
    const inputSizeFloor = {
      minHeight: inputMinimumHeight,
      ...(typeof requestedHeight === "number"
        ? { height: Math.max(inputMinimumHeight, requestedHeight) }
        : {}),
      ...(typeof requestedMaxHeight === "number"
        ? { maxHeight: Math.max(inputMinimumHeight, requestedMaxHeight) }
        : {}),
    };
    return (
      <View style={styles.group}>
        {labelVisible ? <Text style={styles.label}>{label}</Text> : null}
        <View style={styles.inputGroup}>
          {leadingIcon ? (
            <View pointerEvents="none" style={styles.leadingIcon}>
              <WrenIcon
                name={leadingIcon}
                size={16}
                color={wrenColors.textMuted}
              />
            </View>
          ) : null}
          <TextInput
            {...props}
            ref={ref}
            accessibilityHint={error ?? accessibilityHint ?? supportingText}
            accessibilityLabel={accessibilityLabel ?? label}
            accessibilityState={{
              ...accessibilityState,
              disabled: accessibilityState?.disabled ?? !editable,
            }}
            autoCapitalize={
              valueRole === "technical" ? "none" : props.autoCapitalize
            }
            autoCorrect={valueRole === "technical" ? false : props.autoCorrect}
            editable={editable}
            cursorColor={cursorColor}
            selectionColor={selectionColor}
            selectionHandleColor={selectionHandleColor}
            onFocus={(event) => {
              setFocused(true);
              props.onFocus?.(event);
            }}
            onBlur={(event) => {
              setFocused(false);
              props.onBlur?.(event);
            }}
            placeholderTextColor={placeholderTextColor}
            spellCheck={valueRole === "technical" ? false : props.spellCheck}
            style={[
              styles.input,
              valueRole === "technical" && styles.technicalInput,
              leadingIcon && styles.inputWithIcon,
              focused && styles.inputFocused,
              !editable && styles.inputDisabled,
              error && styles.inputError,
              style,
              inputSizeFloor,
            ]}
          />
        </View>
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
  inputGroup: { position: "relative" },
  leadingIcon: { position: "absolute", left: 12, top: 18, zIndex: 1 },
  inputWithIcon: { paddingLeft: 38 },
  inputFocused: {
    borderBottomColor: wrenColors.focus,
    borderLeftColor: wrenColors.focus,
    borderRightColor: wrenColors.focus,
    borderTopColor: wrenColors.focus,
  },
  inputDisabled: { opacity: 0.55 },
  group: { gap: wrenSpace[2] },
  label: {
    ...wrenTextStyles.caption,
    color: wrenColors.textSecondary,
    fontFamily: wrenFonts.uiSemibold,
  },
  input: {
    ...wrenBevels.sunken,
    borderRadius: wrenRadii.input,
    color: wrenColors.textPrimary,
    fontFamily: wrenFonts.uiRegular,
    fontSize: wrenType.body,
    lineHeight: wrenLineHeights.body,
    minHeight: wrenTargets.input,
    paddingHorizontal: wrenSpace[4],
    paddingVertical: wrenSpace[3],
  },
  technicalInput: { fontFamily: wrenFonts.monoRegular },
  inputError: {
    backgroundColor: wrenColors.dangerSoft,
    borderBottomColor: wrenColors.danger,
    borderLeftColor: wrenColors.danger,
    borderRightColor: wrenColors.danger,
    borderTopColor: wrenColors.danger,
  },
  supporting: wrenTextStyles.caption,
  error: { ...wrenTextStyles.caption, color: wrenColors.danger },
});
