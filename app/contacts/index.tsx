import { getRandomBytesAsync } from "expo-crypto";
import * as DocumentPicker from "expo-document-picker";
import { File, Paths } from "expo-file-system";
import { useRouter } from "expo-router";
import * as Sharing from "expo-sharing";
import { useCallback, useRef, useState, type ComponentRef } from "react";
import { FlatList, StyleSheet, View } from "react-native";

import { usePublicDatabase } from "../../src/components/PublicDatabaseProvider";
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
import { WrenActionShelf } from "../../src/components/WrenActionShelf";
import { WrenEmptyState } from "../../src/components/WrenEmptyState";
import { WrenIcon } from "../../src/components/WrenIcon";
import { WrenListRow } from "../../src/components/WrenListRow";
import { WrenInput } from "../../src/components/WrenInput";
import { WrenNotice } from "../../src/components/WrenNotice";
import { WrenReviewOverlay } from "../../src/components/WrenReviewOverlay";
import { WrenScreen } from "../../src/components/WrenScreen";
import { WrenStateView } from "../../src/components/WrenStateView";
import { WrenFilmFrame } from "../../src/components/WrenSurface";
import { useSingleNavigation } from "../../src/components/useSingleNavigation";
import { useWrenFocusEffect } from "../../src/components/useWrenFocusEffect";
import {
  useWrenLargeTextLayout,
  wrenColors,
  wrenSpace,
} from "../../src/design/wren";
import { compactAddress } from "../../src/design/addressPresentation";
import type { Contact } from "../../src/domain/contact";
import {
  MAX_CONTACT_ARCHIVE_BYTES,
  parseWrenContactArchive,
  serializeWrenContactArchive,
} from "../../src/domain/contactArchive";

export default function ContactsScreen() {
  const database = usePublicDatabase();
  const router = useRouter();
  const navigateOnce = useSingleNavigation();
  const largeText = useWrenLargeTextLayout();
  const [contacts, setContacts] = useState<readonly Contact[]>([]);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [archiveBusy, setArchiveBusy] = useState(false);
  const [archiveStatus, setArchiveStatus] =
    useState<
      Readonly<{ message: string; tone: "success" | "danger" | "warning" }>
    >();
  const [exportGeneration, setExportGeneration] = useState<number>();
  const [pendingImport, setPendingImport] =
    useState<Readonly<{ generation: number; preview: ContactImportPreview }>>();
  const listOwnsScroll = !loading && !error && contacts.length > 0;
  const refreshGeneration = useRef(0);
  const hasSnapshot = useRef(false);
  const archiveFlight = useRef(false);
  const archiveGeneration = useRef(0);
  const importAbortRef = useRef<AbortController | undefined>(undefined);
  const importLauncherRef = useRef<ComponentRef<typeof WrenButton>>(null);
  const exportLauncherRef = useRef<ComponentRef<typeof WrenButton>>(null);

  const refresh = useCallback(async () => {
    const generation = ++refreshGeneration.current;
    // Keep the last validated list visible when returning from a contact edit.
    setLoading(!hasSnapshot.current);
    setError(false);
    try {
      const next = await listContacts(database);
      if (generation !== refreshGeneration.current) return;
      hasSnapshot.current = true;
      setContacts(next);
      setLoading(false);
    } catch {
      if (generation !== refreshGeneration.current) return;
      hasSnapshot.current = false;
      setContacts([]);
      setError(true);
      setLoading(false);
    }
  }, [database]);

  useWrenFocusEffect(
    useCallback(() => {
      void refresh();
      return () => {
        refreshGeneration.current += 1;
        archiveGeneration.current += 1;
        importAbortRef.current?.abort();
        importAbortRef.current = undefined;
        archiveFlight.current = false;
        setArchiveBusy(false);
        setExportGeneration(undefined);
        setPendingImport(undefined);
      };
    }, [refresh]),
  );

  const leaveContacts = () => {
    if (router.canGoBack()) router.back();
    else router.replace("/control");
  };
  const visibleContacts = searchContacts(contacts, query);
  const listFillsViewport = visibleContacts.length >= (largeText ? 4 : 7);

  const finishArchive = useCallback((generation: number) => {
    if (generation !== archiveGeneration.current) return;
    importAbortRef.current?.abort();
    importAbortRef.current = undefined;
    archiveFlight.current = false;
    setArchiveBusy(false);
    setExportGeneration(undefined);
    setPendingImport(undefined);
  }, []);

  const importContacts = useCallback(async () => {
    if (archiveFlight.current) return;
    archiveFlight.current = true;
    const generation = ++archiveGeneration.current;
    importAbortRef.current?.abort();
    const controller = new AbortController();
    importAbortRef.current = controller;
    const isCurrent = () =>
      generation === archiveGeneration.current &&
      archiveFlight.current &&
      importAbortRef.current === controller &&
      !controller.signal.aborted;
    let awaitingConfirmation = false;
    let pickedFile: File | undefined;
    setArchiveBusy(true);
    setArchiveStatus(undefined);
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: "application/json",
        copyToCacheDirectory: true,
        multiple: false,
      });
      if (!isCurrent()) return;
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
      if (!isCurrent()) return;
      const archive = parseWrenContactArchive(source);
      const current = await listContacts(database);
      if (!isCurrent()) return;
      const preview = await previewContactImport(
        archive,
        current,
        Date.now(),
        getRandomBytesAsync,
      );
      if (!isCurrent()) return;
      if (preview.wouldExceedCapacity) {
        setArchiveStatus({
          message: contactImportSummary(preview),
          tone: "warning",
        });
        return;
      }
      awaitingConfirmation = true;
      setPendingImport({ generation, preview });
    } catch {
      if (isCurrent()) {
        setArchiveStatus({
          message:
            "That file is not a valid Wren contact export. Nothing was imported.",
          tone: "danger",
        });
      }
    } finally {
      try {
        pickedFile?.delete();
      } catch {
        // Cache cleanup is best effort and must not obscure import safety.
      }
      if (!awaitingConfirmation) finishArchive(generation);
    }
  }, [database, finishArchive]);

  const exportContacts = useCallback(() => {
    if (archiveFlight.current) return;
    archiveFlight.current = true;
    const generation = ++archiveGeneration.current;
    setArchiveBusy(true);
    setArchiveStatus(undefined);
    setExportGeneration(generation);
  }, []);

  const confirmExport = useCallback(() => {
    if (exportGeneration === undefined) return;
    const generation = exportGeneration;
    setExportGeneration(undefined);
    void (async () => {
      let file: File | undefined;
      try {
        const serialized = serializeWrenContactArchive(contacts, Date.now());
        file = new File(Paths.cache, `wren-contacts-${Date.now()}.json`);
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
          setArchiveStatus({
            message: "Contact export is ready in the app you chose.",
            tone: "success",
          });
        }
      } catch {
        if (generation === archiveGeneration.current) {
          setArchiveStatus({
            message: "Wren could not export contacts on this device.",
            tone: "danger",
          });
        }
      } finally {
        try {
          file?.delete();
        } catch {
          // The cache file has no authority and the OS can later remove it.
        }
        finishArchive(generation);
      }
    })();
  }, [contacts, exportGeneration, finishArchive]);

  const confirmImport = useCallback(() => {
    if (!pendingImport) return;
    const { generation, preview } = pendingImport;
    const controller = importAbortRef.current;
    if (
      generation !== archiveGeneration.current ||
      !archiveFlight.current ||
      !controller ||
      controller.signal.aborted
    ) {
      return;
    }
    const isCurrent = () =>
      generation === archiveGeneration.current &&
      archiveFlight.current &&
      importAbortRef.current === controller &&
      !controller.signal.aborted;
    setPendingImport(undefined);
    void (async () => {
      try {
        // The local confirmation loses authority as soon as Contacts blurs.
        // SQLite observes this lease before every awaited write and commit.
        if (!isCurrent()) return;
        const result = await mergeImportedContacts(
          database,
          preview.candidates,
          {
            isCurrent,
            signal: controller.signal,
          },
        );
        if (!isCurrent()) return;
        await refresh();
        if (!isCurrent()) return;
        setArchiveStatus({
          message: `${result.inserted.length} contact${result.inserted.length === 1 ? "" : "s"} imported.${result.skippedDuplicateCount > 0 ? ` ${result.skippedDuplicateCount} duplicate${result.skippedDuplicateCount === 1 ? " was" : "s were"} skipped.` : ""}`,
          tone: "success",
        });
      } catch {
        if (isCurrent()) {
          setArchiveStatus({
            message:
              "Contacts changed or could not be imported. Nothing was added.",
            tone: "danger",
          });
        }
      } finally {
        finishArchive(generation);
      }
    })();
  }, [database, finishArchive, pendingImport, refresh]);

  return (
    <>
      <WrenScreen
        actionShelf={
          !loading && !error ? (
            <WrenActionShelf>
              <WrenButton
                label="Add contact"
                onPress={() => void navigateOnce("/contacts/add")}
              />
            </WrenActionShelf>
          ) : undefined
        }
        backLabel="Control"
        contentStyle={styles.screenContent}
        onBack={leaveContacts}
        scroll={!listOwnsScroll}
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
          <View style={styles.emptyContacts}>
            <WrenEmptyState
              image={require("../../assets/ui/empty-contacts-v5.png") as number}
              message="Saved addresses appear here."
              title="No contacts yet"
            />
            <View style={styles.emptyArchive}>
              <View style={styles.emptyActions}>
                <WrenButton
                  accessibilityLabel="Import Wren contacts"
                  disabled={archiveBusy}
                  label="Import"
                  onPress={() => void importContacts()}
                  ref={importLauncherRef}
                  style={styles.archiveButton}
                  variant="secondary"
                />
                <WrenButton
                  accessibilityLabel="Export Wren contacts"
                  disabled={archiveBusy}
                  label="Export"
                  onPress={() => void exportContacts()}
                  ref={exportLauncherRef}
                  style={styles.archiveButton}
                  variant="secondary"
                />
              </View>
              {archiveStatus ? (
                <WrenNotice
                  message={archiveStatus.message}
                  title="Contact archive"
                  tone={archiveStatus.tone}
                />
              ) : null}
            </View>
          </View>
        ) : (
          <View style={styles.contactInventory}>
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
              <View
                style={[
                  styles.archiveActions,
                  largeText && styles.archiveActionsLarge,
                ]}
              >
                <WrenButton
                  accessibilityLabel="Import Wren contacts"
                  disabled={archiveBusy}
                  label="Import"
                  onPress={() => void importContacts()}
                  ref={importLauncherRef}
                  style={[
                    styles.archiveButton,
                    largeText && styles.archiveButtonLarge,
                  ]}
                  variant="secondary"
                />
                <WrenButton
                  accessibilityLabel="Export Wren contacts"
                  disabled={archiveBusy}
                  label="Export"
                  onPress={() => void exportContacts()}
                  ref={exportLauncherRef}
                  style={[
                    styles.archiveButton,
                    largeText && styles.archiveButtonLarge,
                  ]}
                  variant="secondary"
                />
              </View>
              {archiveStatus ? (
                <WrenNotice
                  message={archiveStatus.message}
                  title="Contact archive"
                  tone={archiveStatus.tone}
                />
              ) : null}
            </View>
            <WrenFilmFrame
              contentStyle={
                listFillsViewport ? styles.contactCardContent : undefined
              }
              style={listFillsViewport ? styles.contactCard : undefined}
            >
              <FlatList
                contentContainerStyle={styles.content}
                data={visibleContacts}
                ItemSeparatorComponent={ContactSeparator}
                keyExtractor={(contact) => contact.id}
                keyboardShouldPersistTaps="handled"
                ListEmptyComponent={
                  <WrenStateView
                    actionLabel="Clear search"
                    kind="empty"
                    message="No local contacts match that search."
                    onAction={() => setQuery("")}
                    title="No matching contacts"
                  />
                }
                renderItem={({ item: contact }) => (
                  <WrenListRow
                    accessibilityHint="View or edit this saved contact"
                    accessibilityLabel={`${contact.label}, full address ${contact.address}${contactProvenance(contact) ? `, ${contactProvenance(contact)}` : ""}, not verified by Wren`}
                    leading={
                      <WrenIcon
                        color={wrenColors.gold}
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
                    showChevron
                    subtitle={[
                      compactAddress(contact.address),
                      ...(contactProvenance(contact)
                        ? [contactProvenance(contact)!]
                        : []),
                      ...(largeText &&
                      contact.note &&
                      Array.from(contact.note).length <= 48
                        ? [contact.note]
                        : []),
                    ].join("\n")}
                    title={contact.label}
                  />
                )}
                showsVerticalScrollIndicator={false}
              />
            </WrenFilmFrame>
          </View>
        )}
      </WrenScreen>
      <WrenReviewOverlay
        confirmLabel="Continue to share"
        consequence="Shares names, addresses, notes, and source details as plain text. Wallet secrets are not included."
        onCancel={() => {
          if (exportGeneration !== undefined) {
            finishArchive(exportGeneration);
          }
        }}
        onConfirm={confirmExport}
        restoreFocusRef={exportLauncherRef}
        title="Export plaintext contacts?"
        visible={exportGeneration !== undefined}
      />
      <WrenReviewOverlay
        confirmLabel="Import contacts"
        consequence={
          pendingImport
            ? `${contactImportSummary(pendingImport.preview)} Matching contacts stay unchanged. Wren does not verify addresses.`
            : "Review the import before continuing."
        }
        onCancel={() => {
          if (pendingImport) finishArchive(pendingImport.generation);
        }}
        onConfirm={confirmImport}
        restoreFocusRef={importLauncherRef}
        title="Import Wren contacts?"
        visible={pendingImport !== undefined}
      />
    </>
  );
}

function ContactSeparator() {
  return <View style={styles.contactSpaced} />;
}

const styles = StyleSheet.create({
  screenContent: { flex: 1, gap: 0, paddingBottom: 0 },
  contactInventory: { flex: 1, gap: wrenSpace[3] },
  contactCard: { flex: 1 },
  contactCardContent: { flex: 1 },
  content: { gap: 0 },
  search: { gap: wrenSpace[2], paddingBottom: wrenSpace[4] },
  contactSpaced: {
    borderTopColor: wrenColors.separator,
    borderTopWidth: 1,
  },
  emptyContacts: { gap: wrenSpace[3] },
  emptyArchive: { gap: wrenSpace[3] },
  emptyActions: { flexDirection: "row", gap: wrenSpace[3] },
  archiveActions: { flexDirection: "row", gap: wrenSpace[3] },
  archiveActionsLarge: { flexDirection: "column" },
  archiveButton: { flex: 1 },
  archiveButtonLarge: { flex: 0 },
});

function contactProvenance(contact: Contact): string | undefined {
  return compactContactOutsideWrenStatus(contact.checkedOutsideWrenAt);
}
