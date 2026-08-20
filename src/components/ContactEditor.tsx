import { useRef, useState } from "react";
import { StyleSheet, Text, TextInput, View } from "react-native";

import {
  wrenColors,
  wrenFonts,
  wrenSpace,
  wrenTextStyles,
} from "../design/wren";
import { WrenButton } from "./WrenButton";
import { WrenInput } from "./WrenInput";

interface ContactEditorProps {
  readonly initialLabel?: string;
  readonly initialAddress?: string;
  readonly initialNote?: string | undefined;
  readonly addressEditable: boolean;
  readonly actionLabel?: string;
  readonly busyLabel?: string;
  readonly busy: boolean;
  readonly error?: string | undefined;
  readonly status?: string | undefined;
  readonly onChange?: () => void;
  readonly onSave: (value: {
    label: string;
    address: string;
    note: string;
  }) => void;
}

export function ContactEditor(props: ContactEditorProps) {
  const [label, setLabel] = useState(props.initialLabel ?? "");
  const [address, setAddress] = useState(props.initialAddress ?? "");
  const [note, setNote] = useState(props.initialNote ?? "");
  const addressRef = useRef<TextInput>(null);
  const noteRef = useRef<TextInput>(null);
  const changeWithin =
    (maximum: number, apply: (value: string) => void) => (value: string) => {
      if (Array.from(value).length <= maximum) {
        apply(value);
        props.onChange?.();
      }
    };
  return (
    <View style={styles.form}>
      <WrenInput
        label="Name"
        editable={!props.busy}
        value={label}
        onChangeText={changeWithin(80, setLabel)}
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
        onPress={() => props.onSave({ label, address, note })}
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
