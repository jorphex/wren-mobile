import {
  useEffect,
  useRef,
  useState,
  type ComponentRef,
  type RefObject,
} from "react";
import { StyleSheet, Text, TextInput, View } from "react-native";

import {
  wrenBevels,
  wrenColors,
  wrenFonts,
  wrenRadii,
  wrenSpace,
  wrenTextStyles,
} from "../design/wren";
import {
  MAX_CONTACT_LABEL_LENGTH,
  MAX_CONTACT_NOTE_LENGTH,
} from "../domain/contact";
import { WrenButton } from "./WrenButton";
import { WrenCheckbox } from "./WrenCheckbox";
import { WrenInput } from "./WrenInput";
import { WrenFormSection } from "./WrenLedger";

interface ContactEditorProps {
  readonly initialLabel?: string;
  readonly initialAddress?: string;
  readonly addressValue?: string;
  readonly initialNote?: string | undefined;
  readonly initialCheckedOutsideWren?: boolean;
  readonly addressEditable: boolean;
  readonly actionLabel?: string;
  readonly busyLabel?: string;
  readonly busy: boolean;
  readonly error?: string | undefined;
  readonly status?: string | undefined;
  readonly suggestedLabel?: string | undefined;
  readonly onChange?: () => void;
  readonly onAddressChange?: (value: string) => void;
  readonly onScanAddress?: (() => void) | undefined;
  readonly scanAddressRef?: RefObject<ComponentRef<typeof WrenButton> | null>;
  readonly onSave: (value: {
    label: string;
    address: string;
    note: string;
    checkedOutsideWren: boolean;
  }) => void;
}

export function ContactEditor({
  scanAddressRef,
  ...props
}: ContactEditorProps) {
  const [label, setLabel] = useState(props.initialLabel ?? "");
  const [internalAddress, setInternalAddress] = useState(
    props.initialAddress ?? "",
  );
  const address = props.addressValue ?? internalAddress;
  const [note, setNote] = useState(props.initialNote ?? "");
  const [checkedOutsideWren, setCheckedOutsideWren] = useState(
    props.initialCheckedOutsideWren ?? false,
  );
  const labelWasEdited = useRef(Boolean(props.initialLabel?.trim()));
  const addressRef = useRef<TextInput>(null);
  const labelRef = useRef<TextInput>(null);
  const noteRef = useRef<TextInput>(null);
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
  const labelLength = Array.from(label).length;
  const noteLength = Array.from(note).length;
  return (
    <WrenFormSection
      style={styles.form}
      title={props.addressEditable ? "Contact details" : "Saved contact"}
    >
      {props.addressEditable ? (
        <>
          <WrenInput
            ref={addressRef}
            label="Wallet address"
            editable={!props.busy}
            value={address}
            onChangeText={(value) => {
              if (props.addressValue === undefined) setInternalAddress(value);
              props.onAddressChange?.(value);
              props.onChange?.();
            }}
            maxLength={255}
            placeholder="0x… or name.eth"
            returnKeyType="next"
            autoCapitalize="none"
            autoCorrect={false}
            spellCheck={false}
            valueRole="technical"
            style={styles.monoInput}
            onSubmitEditing={() => labelRef.current?.focus()}
          />
          {props.onScanAddress ? (
            <WrenButton
              accessibilityHint="Scans a QR code and fills the wallet address"
              label="Scan address QR"
              onPress={props.onScanAddress}
              ref={scanAddressRef}
              variant="secondary"
            />
          ) : null}
        </>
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
        ref={labelRef}
        label="Name"
        editable={!props.busy}
        value={label}
        onChangeText={changeLabel}
        maxLength={MAX_CONTACT_LABEL_LENGTH * 4}
        placeholder="Alice"
        returnKeyType="next"
        {...(labelLength >= MAX_CONTACT_LABEL_LENGTH - 20
          ? {
              supportingText: `${labelLength}/${MAX_CONTACT_LABEL_LENGTH}`,
            }
          : {})}
        onSubmitEditing={() => noteRef.current?.focus()}
      />
      <WrenInput
        ref={noteRef}
        label="Note · optional"
        editable={!props.busy}
        value={note}
        onChangeText={changeWithin(MAX_CONTACT_NOTE_LENGTH, setNote)}
        maxLength={MAX_CONTACT_NOTE_LENGTH * 4}
        placeholder="How you know this contact"
        multiline
        {...(noteLength >= MAX_CONTACT_NOTE_LENGTH - 40
          ? { supportingText: `${noteLength}/${MAX_CONTACT_NOTE_LENGTH}` }
          : {})}
        style={styles.noteInput}
      />
      <WrenCheckbox
        checked={checkedOutsideWren}
        description="Compared character-for-character outside Wren."
        disabled={props.busy}
        label="I checked the full address"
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
    </WrenFormSection>
  );
}

const styles = StyleSheet.create({
  form: { gap: wrenSpace[4] },
  field: { gap: wrenSpace[2] },
  label: {
    ...wrenTextStyles.caption,
    color: wrenColors.textSecondary,
    fontFamily: wrenFonts.uiSemibold,
  },
  monoInput: { fontFamily: wrenFonts.monoRegular },
  noteInput: { minHeight: 68, textAlignVertical: "top" },
  readOnlyAddress: {
    ...wrenBevels.sunken,
    backgroundColor: wrenColors.inset,
    borderRadius: wrenRadii.control,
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
