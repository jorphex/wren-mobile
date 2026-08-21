import { getRandomBytesAsync } from "expo-crypto";
import * as DocumentPicker from "expo-document-picker";
import { File, Paths } from "expo-file-system";
import { useFocusEffect, useRouter } from "expo-router";
import * as Sharing from "expo-sharing";
import { useSQLiteContext } from "expo-sqlite";
import { useCallback, useRef, useState } from "react";
import {
  Alert,
  FlatList,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";

import {
  listContacts,
  mergeImportedContacts,
} from "../../src/adapters/sqlite/contacts";
import {
  contactImportSummary,
  previewContactImport,
  type ContactImportPreview,
} from "../../src/application/contactImport";
import { compactContactOutsideWrenStatus } from "../../src/application/contactProvenancePresentation";
import { searchContacts } from "../../src/application/contactSearch";
import { WrenButton } from "../../src/components/WrenButton";
import { WrenEmptyState } from "../../src/components/WrenEmptyState";
import { WrenIcon } from "../../src/components/WrenIcon";
import { WrenListRow } from "../../src/components/WrenListRow";
import { WrenInput } from "../../src/components/WrenInput";
import { WrenScreen } from "../../src/components/WrenScreen";
import { WrenStateView } from "../../src/components/WrenStateView";
import { useSingleNavigation } from "../../src/components/useSingleNavigation";
import { wrenColors, wrenFonts, wrenTextStyles } from "../../src/design/wren";
import type { Contact } from "../../src/domain/contact";
import {
  MAX_CONTACT_ARCHIVE_BYTES,
  parseWrenContactArchive,
  serializeWrenContactArchive,
} from "../../src/domain/contactArchive";

export default function ContactsScreen() {
  const database = useSQLiteContext();
  const router = useRouter();
  const navigateOnce = useSingleNavigation();
  const { fontScale } = useWindowDimensions();
  const largeText = fontScale >= 1.35;
  const [contacts, setContacts] = useState<readonly Contact[]>([]);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [archiveBusy, setArchiveBusy] = useState(false);
  const [archiveStatus, setArchiveStatus] = useState<string>();
  const refreshGeneration = useRef(0);
  const archiveFlight = useRef(false);
  const archiveGeneration = useRef(0);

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
        archiveGeneration.current += 1;
        archiveFlight.current = false;
        setArchiveBusy(false);
      };
    }, [refresh]),
  );

  const leaveContacts = () => {
    if (router.canGoBack()) router.back();
    else router.replace("/control");
  };
  const visibleContacts = searchContacts(contacts, query);

  const importContacts = useCallback(async () => {
    if (archiveFlight.current) return;
    archiveFlight.current = true;
    const generation = ++archiveGeneration.current;
    let awaitingConfirmation = false;
    let pickedFile: File | undefined;
    const finish = () => {
      if (generation !== archiveGeneration.current) return;
      archiveFlight.current = false;
      setArchiveBusy(false);
    };
    setArchiveBusy(true);
    setArchiveStatus(undefined);
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: "application/json",
        copyToCacheDirectory: true,
        multiple: false,
      });
      if (result.canceled) return;
      const asset = result.assets[0];
      if (!asset) {
        throw new Error("archive is too large");
      }
      pickedFile = new File(asset.uri);
      const size = pickedFile.size;
      if (
        !Number.isSafeInteger(size) ||
        size < 0 ||
        size > MAX_CONTACT_ARCHIVE_BYTES
      ) {
        throw new Error("archive is too large");
      }
      if (pickedFile.size !== size) {
        throw new Error("archive changed while reading");
      }
      const source = await pickedFile.text();
      const archive = parseWrenContactArchive(source);
      const current = await listContacts(database);
      const preview = await previewContactImport(
        archive,
        current,
        Date.now(),
        getRandomBytesAsync,
      );
      if (preview.wouldExceedCapacity) {
        setArchiveStatus(contactImportSummary(preview));
        return;
      }
      awaitingConfirmation = true;
      confirmImport(
        preview,
        database,
        refresh,
        setArchiveStatus,
        finish,
        () => generation === archiveGeneration.current,
      );
    } catch {
      setArchiveStatus(
        "That file is not a valid Wren contact export. Nothing was imported.",
      );
    } finally {
      try {
        pickedFile?.delete();
      } catch {
        // Cache cleanup is best effort and must not obscure import safety.
      }
      if (!awaitingConfirmation) finish();
    }
  }, [database, refresh]);

  const exportContacts = useCallback(() => {
    if (archiveFlight.current) return;
    archiveFlight.current = true;
    const generation = ++archiveGeneration.current;
    let exportChosen = false;
    const finish = () => {
      if (generation !== archiveGeneration.current) return;
      archiveFlight.current = false;
      setArchiveBusy(false);
    };
    setArchiveBusy(true);
    setArchiveStatus(undefined);
    Alert.alert(
      "Export plaintext contacts?",
      "The export contains wallet addresses, local names, and notes in plaintext. It has no wallet secrets. The app or service you choose controls its copy.",
      [
        { text: "Cancel", style: "cancel", onPress: finish },
        {
          text: "Continue to share",
          onPress: () => {
            if (generation !== archiveGeneration.current) return;
            exportChosen = true;
            void (async () => {
              let file: File | undefined;
              try {
                const serialized = serializeWrenContactArchive(
                  contacts,
                  Date.now(),
                );
                file = new File(
                  Paths.cache,
                  `wren-contacts-${Date.now()}.json`,
                );
                file.create({ overwrite: true });
                file.write(serialized);
                if (!(await Sharing.isAvailableAsync())) {
                  throw new Error("sharing unavailable");
                }
                await Sharing.shareAsync(file.uri, {
                  dialogTitle: "Export Wren contacts",
                  mimeType: "application/json",
                });
                if (generation === archiveGeneration.current) {
                  setArchiveStatus(
                    "Contact export is ready in the app you chose.",
                  );
                }
              } catch {
                if (generation === archiveGeneration.current) {
                  setArchiveStatus(
                    "Wren could not export contacts on this device.",
                  );
                }
              } finally {
                try {
                  file?.delete();
                } catch {
                  // The cache file has no authority and the OS can later remove it.
                }
                finish();
              }
            })();
          },
        },
      ],
      {
        cancelable: true,
        onDismiss: () => {
          if (!exportChosen) finish();
        },
      },
    );
  }, [contacts]);

  return (
    <WrenScreen
      backLabel="Control"
      contentStyle={styles.screenContent}
      onBack={leaveContacts}
      scroll={false}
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
            <View style={styles.archiveActions}>
              <WrenButton
                label="Add contact"
                onPress={() => void navigateOnce("/contacts/add")}
              />
              <WrenButton
                disabled={archiveBusy}
                label="Import Wren contacts"
                onPress={() => void importContacts()}
                variant="secondary"
              />
              {archiveStatus ? (
                <Text
                  accessibilityLiveRegion="polite"
                  style={styles.archiveStatus}
                >
                  {archiveStatus}
                </Text>
              ) : null}
            </View>
          }
          image={require("../../assets/ui/empty-contacts-v5.png") as number}
          imageStyle={styles.emptyArtworkShift}
          message="Saved names and addresses will appear here."
          title="No contacts yet"
        />
      ) : (
        <FlatList
          contentContainerStyle={styles.content}
          data={visibleContacts}
          keyExtractor={(contact) => contact.id}
          keyboardShouldPersistTaps="handled"
          ListHeaderComponent={
            <View style={styles.search}>
              <WrenInput
                autoCapitalize="none"
                autoCorrect={false}
                label="Search contacts"
                maxLength={120}
                onChangeText={setQuery}
                placeholder="Name, address, or note"
                returnKeyType="search"
                value={query}
              />
              <Text
                accessibilityLiveRegion="polite"
                style={styles.resultStatus}
              >
                {visibleContacts.length}{" "}
                {visibleContacts.length === 1 ? "contact" : "contacts"}
              </Text>
            </View>
          }
          ListEmptyComponent={
            <Text style={styles.noResults}>
              No local contacts match that search.
            </Text>
          }
          ListFooterComponent={
            <View style={styles.footerActions}>
              {archiveStatus ? (
                <Text
                  accessibilityLiveRegion="polite"
                  style={styles.archiveStatus}
                >
                  {archiveStatus}
                </Text>
              ) : null}
              <View style={styles.archiveActions}>
                <WrenButton
                  disabled={archiveBusy}
                  label="Import Wren contacts"
                  onPress={() => void importContacts()}
                  variant="secondary"
                />
                <WrenButton
                  disabled={archiveBusy}
                  label="Export contacts"
                  onPress={() => void exportContacts()}
                  variant="secondary"
                />
              </View>
              <WrenButton
                label="Add contact"
                onPress={() => void navigateOnce("/contacts/add")}
              />
            </View>
          }
          renderItem={({ item: contact }) => (
            <WrenListRow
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
          )}
          showsVerticalScrollIndicator={false}
        />
      )}
    </WrenScreen>
  );
}

const styles = StyleSheet.create({
  screenContent: { flex: 1, gap: 0, paddingBottom: 0 },
  emptyArtworkShift: { transform: [{ translateX: 10 }] },
  content: { gap: 20 },
  footerActions: { gap: 20 },
  search: { gap: 6 },
  resultStatus: { ...wrenTextStyles.caption, color: wrenColors.textMuted },
  noResults: { ...wrenTextStyles.small, color: wrenColors.textMuted },
  archiveActions: { gap: 10 },
  archiveStatus: { ...wrenTextStyles.small, color: wrenColors.textSecondary },
  note: {
    ...wrenTextStyles.caption,
    color: wrenColors.textMuted,
    fontFamily: wrenFonts.uiRegular,
    maxWidth: 96,
  },
});

function confirmImport(
  preview: ContactImportPreview,
  database: ReturnType<typeof useSQLiteContext>,
  refresh: () => Promise<void>,
  setStatus: (status: string) => void,
  finish: () => void,
  isCurrent: () => boolean,
) {
  let importChosen = false;
  Alert.alert(
    "Import Wren contacts?",
    `${contactImportSummary(preview)} Names are local labels. Wren does not verify addresses.`,
    [
      { style: "cancel", text: "Cancel", onPress: finish },
      {
        text: "Import",
        onPress: () => {
          if (!isCurrent()) return;
          importChosen = true;
          void mergeImportedContacts(database, preview.candidates)
            .then(async (result) => {
              if (!isCurrent()) return;
              await refresh();
              if (!isCurrent()) return;
              setStatus(
                `${result.inserted.length} contact${result.inserted.length === 1 ? "" : "s"} imported.${result.skippedDuplicateCount > 0 ? ` ${result.skippedDuplicateCount} duplicate${result.skippedDuplicateCount === 1 ? " was" : "s were"} skipped.` : ""}`,
              );
            })
            .catch(() => {
              if (!isCurrent()) return;
              setStatus(
                "Contacts changed or could not be imported. Nothing was added.",
              );
            })
            .finally(finish);
        },
      },
    ],
    {
      cancelable: true,
      onDismiss: () => {
        if (!importChosen) finish();
      },
    },
  );
}

function compactAddress(address: string): string {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

function contactProvenance(contact: Contact): string {
  return compactContactOutsideWrenStatus(contact.checkedOutsideWrenAt);
}
