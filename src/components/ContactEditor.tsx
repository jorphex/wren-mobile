import { useEffect, useRef, useState } from "react";
import { StyleSheet, Text, TextInput, View } from "react-native";

import {
  wrenColors,
  wrenFonts,
  wrenSpace,
  wrenTextStyles,
} from "../design/wren";
import { contactOutsideWrenStatus } from "../application/contactProvenancePresentation";
import {
  MAX_CONTACT_LABEL_LENGTH,
  MAX_CONTACT_NOTE_LENGTH,
} from "../domain/contact";
import { WrenButton } from "./WrenButton";
import { WrenCheckbox } from "./WrenCheckbox";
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
    if (Array.from(value).length > MAX_CONTACT_LABEL_LENGTH) return;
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
        maxLength={MAX_CONTACT_LABEL_LENGTH * 4}
        placeholder="Alice"
        returnKeyType="next"
        supportingText={`${Array.from(label).length}/${MAX_CONTACT_LABEL_LENGTH} characters`}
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
          valueRole="technical"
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
        onChangeText={changeWithin(MAX_CONTACT_NOTE_LENGTH, setNote)}
        maxLength={MAX_CONTACT_NOTE_LENGTH * 4}
        placeholder="How you know this contact"
        multiline
        supportingText={`${Array.from(note).length}/${MAX_CONTACT_NOTE_LENGTH} characters`}
        style={styles.noteInput}
      />
      <WrenCheckbox
        checked={checkedOutsideWren}
        description={`Wren records only your statement. It does not verify this address.${!props.addressEditable ? ` ${outsideCheckStatus}` : ""}`}
        disabled={props.busy}
        label="I checked this address outside Wren"
        onCheckedChange={(checked) => {
          setCheckedOutsideWren(checked);
          props.onChange?.();
        }}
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
