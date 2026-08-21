import { useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";

import {
  wrenColors,
  wrenFonts,
  wrenSpace,
  wrenTextStyles,
} from "../design/wren";
import { contactOutsideWrenStatus } from "../application/contactProvenancePresentation";
import { WrenButton } from "./WrenButton";
import { WrenInput } from "./WrenInput";

interface ContactEditorProps {
  readonly initialLabel?: string;
  readonly initialAddress?: string;
  readonly initialNote?: string | undefined;
  readonly initialCheckedOutsideWren?: boolean;
  readonly initialCheckedOutsideWrenAt?: number | undefined;
  readonly addressEditable: boolean;
  readonly actionLabel?: string;
  readonly busyLabel?: string;
  readonly busy: boolean;
  readonly error?: string | undefined;
  readonly status?: string | undefined;
  readonly suggestedLabel?: string | undefined;
  readonly onChange?: () => void;
  readonly onAddressChange?: (value: string) => void;
  readonly onSave: (value: {
    label: string;
    address: string;
    note: string;
    checkedOutsideWren: boolean;
  }) => void;
}

export function ContactEditor(props: ContactEditorProps) {
  const [label, setLabel] = useState(props.initialLabel ?? "");
  const [address, setAddress] = useState(props.initialAddress ?? "");
  const [note, setNote] = useState(props.initialNote ?? "");
  const [checkedOutsideWren, setCheckedOutsideWren] = useState(
    props.initialCheckedOutsideWren ?? false,
  );
  const labelWasEdited = useRef(Boolean(props.initialLabel?.trim()));
  const addressRef = useRef<TextInput>(null);
  const noteRef = useRef<TextInput>(null);
  const outsideCheckStatus = checkedOutsideWren
    ? props.initialCheckedOutsideWrenAt
      ? contactOutsideWrenStatus(props.initialCheckedOutsideWrenAt)
      : "This will be recorded when you save this contact."
    : contactOutsideWrenStatus(undefined);
  useEffect(() => {
    if (!props.suggestedLabel || labelWasEdited.current) return;
    setLabel(props.suggestedLabel);
  }, [props.suggestedLabel]);
  const changeWithin =
    (maximum: number, apply: (value: string) => void) => (value: string) => {
      if (Array.from(value).length <= maximum) {
        apply(value);
        props.onChange?.();
      }
    };
  const changeLabel = (value: string) => {
    if (Array.from(value).length > 80) return;
    labelWasEdited.current = true;
    setLabel(value);
    props.onChange?.();
  };
  return (
    <View style={styles.form}>
      <WrenInput
        label="Name"
        editable={!props.busy}
        value={label}
        onChangeText={changeLabel}
        maxLength={352}
        placeholder="Name"
        returnKeyType="next"
        supportingText={`${Array.from(label).length}/80 characters`}
        onSubmitEditing={() =>
          props.addressEditable
            ? addressRef.current?.focus()
            : noteRef.current?.focus()
        }
      />
      {props.addressEditable ? (
        <WrenInput
          ref={addressRef}
          label="Wallet address"
          editable={!props.busy}
          value={address}
          onChangeText={(value) => {
            setAddress(value);
            props.onAddressChange?.(value);
            props.onChange?.();
          }}
          maxLength={255}
          placeholder="0x… or name.eth"
          returnKeyType="next"
          onSubmitEditing={() => noteRef.current?.focus()}
          autoCapitalize="none"
          autoCorrect={false}
          spellCheck={false}
          style={styles.monoInput}
        />
      ) : (
        <View style={styles.field}>
          <Text style={styles.label}>Wallet address</Text>
          <Text
            accessibilityLabel={`Wallet address, cannot be changed: ${address}`}
            selectable
            style={styles.readOnlyAddress}
          >
            {address}
          </Text>
        </View>
      )}
      <WrenInput
        ref={noteRef}
        label="Note · optional"
        editable={!props.busy}
        value={note}
        onChangeText={changeWithin(280, setNote)}
        maxLength={1152}
        placeholder="Optional note"
        multiline
        supportingText={`${Array.from(note).length}/280 characters`}
        style={styles.noteInput}
      />
      <Pressable
        accessibilityHint="Records your own statement only; it does not verify the address."
        accessibilityLabel="I checked this address outside Wren"
        accessibilityRole="switch"
        accessibilityState={{
          checked: checkedOutsideWren,
          disabled: props.busy,
        }}
        disabled={props.busy}
        onPress={() => {
          setCheckedOutsideWren((current) => !current);
          props.onChange?.();
        }}
        style={({ pressed }) => [
          styles.outsideCheck,
          checkedOutsideWren && styles.outsideCheckSelected,
          props.busy && styles.outsideCheckDisabled,
          pressed && !props.busy && styles.outsideCheckPressed,
        ]}
      >
        <View style={styles.outsideCheckCopy}>
          <Text style={styles.outsideCheckLabel}>
            I checked this address outside Wren
          </Text>
          <Text style={styles.outsideCheckHint}>
            Wren records only your statement. It does not verify this address.
          </Text>
          {!props.addressEditable ? (
            <Text style={styles.outsideCheckStatus}>{outsideCheckStatus}</Text>
          ) : null}
        </View>
        <View
          accessible={false}
          style={[styles.switchTrack, checkedOutsideWren && styles.switchOn]}
        >
          <View
            style={[
              styles.switchThumb,
              checkedOutsideWren && styles.switchThumbOn,
            ]}
          />
        </View>
      </Pressable>
      {props.error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {props.error}
        </Text>
      ) : null}
      {props.status ? (
        <Text accessibilityLiveRegion="polite" style={styles.status}>
          {props.status}
        </Text>
      ) : null}
      <WrenButton
        busy={props.busy}
        busyLabel={props.busyLabel ?? "Saving…"}
        label={props.actionLabel ?? "Save contact"}
        onPress={() =>
          props.onSave({ label, address, note, checkedOutsideWren })
        }
      />
    </View>
  );
}

const styles = StyleSheet.create({
  form: { gap: wrenSpace[5] },
  field: { gap: wrenSpace[2] },
  label: {
    ...wrenTextStyles.caption,
    color: wrenColors.textSecondary,
    fontFamily: wrenFonts.uiSemibold,
  },
  monoInput: { fontFamily: wrenFonts.monoRegular },
  noteInput: { minHeight: 104, textAlignVertical: "top" },
  outsideCheck: {
    alignItems: "center",
    backgroundColor: wrenColors.inset,
    borderColor: wrenColors.border,
    borderWidth: 1,
    flexDirection: "row",
    gap: wrenSpace[3],
    justifyContent: "space-between",
    minHeight: 48,
    padding: wrenSpace[3],
  },
  outsideCheckSelected: { borderColor: wrenColors.moss },
  outsideCheckDisabled: { opacity: 0.52 },
  outsideCheckPressed: { backgroundColor: wrenColors.active },
  outsideCheckCopy: { flex: 1, gap: wrenSpace[1] },
  outsideCheckLabel: {
    ...wrenTextStyles.small,
    color: wrenColors.textPrimary,
    fontFamily: wrenFonts.uiSemibold,
  },
  outsideCheckHint: { ...wrenTextStyles.caption, color: wrenColors.textMuted },
  outsideCheckStatus: {
    ...wrenTextStyles.caption,
    color: wrenColors.textSecondary,
  },
  switchTrack: {
    alignItems: "flex-start",
    backgroundColor: wrenColors.panelStrong,
    borderColor: wrenColors.borderStrong,
    borderRadius: 12,
    borderWidth: 1,
    height: 24,
    justifyContent: "center",
    paddingHorizontal: 2,
    width: 42,
  },
  switchOn: { alignItems: "flex-end", backgroundColor: wrenColors.moss },
  switchThumb: {
    backgroundColor: wrenColors.textSecondary,
    borderRadius: 9,
    height: 18,
    width: 18,
  },
  switchThumbOn: { backgroundColor: wrenColors.textInverse },
  readOnlyAddress: {
    backgroundColor: wrenColors.inset,
    borderColor: wrenColors.borderSubtle,
    borderWidth: 1,
    color: wrenColors.textPrimary,
    fontFamily: wrenFonts.monoRegular,
    fontSize: 14,
    lineHeight: 22,
    minHeight: 52,
    padding: wrenSpace[3],
  },
  error: { ...wrenTextStyles.small, color: wrenColors.danger },
  status: { ...wrenTextStyles.small, color: wrenColors.success },
});
