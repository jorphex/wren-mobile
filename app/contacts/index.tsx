import { useFocusEffect, useRouter } from "expo-router";
import { useSQLiteContext } from "expo-sqlite";
import { useCallback, useRef, useState } from "react";
import { StyleSheet, Text, useWindowDimensions, View } from "react-native";

import { listContacts } from "../../src/adapters/sqlite/contacts";
import { compactContactOutsideWrenStatus } from "../../src/application/contactProvenancePresentation";
import { WrenButton } from "../../src/components/WrenButton";
import { WrenEmptyState } from "../../src/components/WrenEmptyState";
import { WrenIcon } from "../../src/components/WrenIcon";
import { WrenListRow } from "../../src/components/WrenListRow";
import { WrenScreen } from "../../src/components/WrenScreen";
import { WrenStateView } from "../../src/components/WrenStateView";
import { useSingleNavigation } from "../../src/components/useSingleNavigation";
import { wrenColors, wrenFonts, wrenTextStyles } from "../../src/design/wren";
import type { Contact } from "../../src/domain/contact";

export default function ContactsScreen() {
  const database = useSQLiteContext();
  const router = useRouter();
  const navigateOnce = useSingleNavigation();
  const { fontScale } = useWindowDimensions();
  const largeText = fontScale >= 1.35;
  const [contacts, setContacts] = useState<readonly Contact[]>([]);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(true);
  const refreshGeneration = useRef(0);

  const refresh = useCallback(async () => {
    const generation = ++refreshGeneration.current;
    setLoading(true);
    setError(false);
    try {
      const next = await listContacts(database);
      if (generation !== refreshGeneration.current) return;
      setContacts(next);
      setLoading(false);
    } catch {
      if (generation !== refreshGeneration.current) return;
      setContacts([]);
      setError(true);
      setLoading(false);
    }
  }, [database]);

  useFocusEffect(
    useCallback(() => {
      void refresh();
      return () => {
        refreshGeneration.current += 1;
      };
    }, [refresh]),
  );

  const leaveContacts = () => {
    if (router.canGoBack()) router.back();
    else router.replace("/control");
  };

  return (
    <WrenScreen
      backLabel="Control"
      onBack={leaveContacts}
      subtitle="Saved names for wallet addresses."
      title="Contacts"
    >
      {loading ? (
        <WrenStateView
          kind="loading"
          message="Reading contacts stored on this device."
          title="Loading contacts…"
        />
      ) : error ? (
        <WrenStateView
          actionLabel="Try again"
          icon="alert"
          kind="error"
          message="Wren could not validate the local contact list."
          onAction={() => void refresh()}
          title="Contacts unavailable"
        />
      ) : contacts.length === 0 ? (
        <WrenEmptyState
          action={
            <WrenButton
              label="Add contact"
              onPress={() => void navigateOnce("/contacts/add")}
            />
          }
          image={require("../../assets/ui/empty-contacts-v5.png") as number}
          imageStyle={styles.emptyArtworkShift}
          message="Saved names and addresses will appear here."
          title="No contacts yet"
        />
      ) : (
        <View style={styles.content}>
          <View>
            {contacts.map((contact) => (
              <WrenListRow
                key={contact.id}
                accessibilityHint="View or edit this saved contact"
                accessibilityLabel={`${contact.label}, ${contact.address}, ${contactProvenance(contact)}, not verified by Wren${contact.note ? `, note: ${contact.note}` : ""}`}
                divided={false}
                leading={
                  <WrenIcon
                    color={wrenColors.textSecondary}
                    name="contacts"
                    size={20}
                  />
                }
                onPress={() =>
                  navigateOnce({
                    pathname: "/contacts/[id]",
                    params: { id: contact.id },
                  })
                }
                showChevron={false}
                subtitle={[
                  compactAddress(contact.address),
                  contactProvenance(contact),
                  ...(largeText && contact.note ? [contact.note] : []),
                ].join("\n")}
                title={contact.label}
                trailing={
                  contact.note && !largeText ? (
                    <Text numberOfLines={2} style={styles.note}>
                      {contact.note}
                    </Text>
                  ) : undefined
                }
              />
            ))}
          </View>
          <WrenButton
            label="Add contact"
            onPress={() => void navigateOnce("/contacts/add")}
          />
        </View>
      )}
    </WrenScreen>
  );
}

const styles = StyleSheet.create({
  emptyArtworkShift: { transform: [{ translateX: 10 }] },
  content: { gap: 20 },
  note: {
    ...wrenTextStyles.caption,
    color: wrenColors.textMuted,
    fontFamily: wrenFonts.uiRegular,
    maxWidth: 96,
  },
});

function compactAddress(address: string): string {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

function contactProvenance(contact: Contact): string {
  return compactContactOutsideWrenStatus(contact.checkedOutsideWrenAt);
}
