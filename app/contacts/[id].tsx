import * as Clipboard from "expo-clipboard";
import {
  useFocusEffect,
  useLocalSearchParams,
  useNavigation,
  useRouter,
} from "expo-router";
import { useSQLiteContext } from "expo-sqlite";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentRef,
} from "react";
import { AccessibilityInfo } from "react-native";

import {
  deleteContact,
  listContacts,
  updateContactMetadata,
} from "../../src/adapters/sqlite/contacts";
import { ContactEditor } from "../../src/components/ContactEditor";
import { wrenCopyFeedback } from "../../src/components/WrenHaptics";
import { WrenButton } from "../../src/components/WrenButton";
import { WrenReviewOverlay } from "../../src/components/WrenReviewOverlay";
import { WrenScreen } from "../../src/components/WrenScreen";
import { WrenStateView } from "../../src/components/WrenStateView";
import { useSingleAction } from "../../src/components/useSingleAction";
import { canonicalizeContactId, type Contact } from "../../src/domain/contact";

export default function ContactDetailScreen() {
  const { id } = useLocalSearchParams<{ id?: string | string[] }>();
  const contactId = useMemo(() => {
    if (typeof id !== "string") return undefined;
    try {
      return canonicalizeContactId(id);
    } catch {
      return undefined;
    }
  }, [id]);
  const database = useSQLiteContext();
  const navigation = useNavigation();
  const router = useRouter();
  const copyAction = useSingleAction();
  const [contact, setContact] = useState<Contact>();
  const [resolvedId, setResolvedId] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [loadFailed, setLoadFailed] = useState(false);
  const [status, setStatus] = useState<string>();
  const [deleteVisible, setDeleteVisible] = useState(false);
  const [addressCopied, setAddressCopied] = useState(false);
  const mounted = useRef(true);
  const inFlight = useRef(false);
  const loadGeneration = useRef(0);
  const allowRemoval = useRef(false);
  const currentContactId = useRef(contactId);
  const deleteLauncherRef = useRef<ComponentRef<typeof WrenButton>>(null);
  const copyFeedbackTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  useEffect(() => {
    currentContactId.current = contactId;
  }, [contactId]);
  useEffect(
    () => () => {
      if (copyFeedbackTimer.current) clearTimeout(copyFeedbackTimer.current);
    },
    [],
  );
  const load = useCallback(
    async (idToLoad: string) => {
      const generation = ++loadGeneration.current;
      setContact(undefined);
      setResolvedId(undefined);
      setStatus(undefined);
      setError(undefined);
      setLoadFailed(false);
      try {
        const all = await listContacts(database);
        if (generation !== loadGeneration.current || !mounted.current) return;
        const found = all.find((item) => item.id === idToLoad);
        setContact(found);
        setError(undefined);
        setResolvedId(idToLoad);
      } catch {
        if (generation !== loadGeneration.current || !mounted.current) return;
        setLoadFailed(true);
        setError("Contact could not be loaded.");
        setResolvedId(idToLoad);
      }
    },
    [database],
  );
  useFocusEffect(
    useCallback(() => {
      mounted.current = true;
      if (copyFeedbackTimer.current) {
        clearTimeout(copyFeedbackTimer.current);
        copyFeedbackTimer.current = undefined;
      }
      setAddressCopied(false);
      if (contactId) void load(contactId);
      return () => {
        mounted.current = false;
        loadGeneration.current += 1;
        copyAction.release();
        if (copyFeedbackTimer.current) {
          clearTimeout(copyFeedbackTimer.current);
          copyFeedbackTimer.current = undefined;
        }
        setDeleteVisible(false);
      };
    }, [contactId, copyAction, load]),
  );
  useEffect(
    () =>
      navigation.addListener("beforeRemove", (event) => {
        if (busy && !allowRemoval.current) event.preventDefault();
      }),
    [busy, navigation],
  );
  const save = async (value: {
    label: string;
    address: string;
    note: string;
    checkedOutsideWren: boolean;
  }) => {
    if (!contact || inFlight.current) return;
    const operationContactId = contact.id;
    inFlight.current = true;
    setBusy(true);
    setError(undefined);
    setStatus(undefined);
    const updatedAt = Math.max(Date.now(), contact.updatedAt + 1);
    try {
      const next = await updateContactMetadata(database, contact.id, {
        label: value.label,
        note: value.note.trim() || undefined,
        expectedUpdatedAt: contact.updatedAt,
        updatedAt,
        checkedOutsideWrenAt: value.checkedOutsideWren
          ? (contact.checkedOutsideWrenAt ?? updatedAt)
          : undefined,
      });
      if (mounted.current && currentContactId.current === operationContactId) {
        setContact(next);
        setStatus("Contact saved.");
      }
    } catch {
      if (mounted.current && currentContactId.current === operationContactId) {
        try {
          const latest = (await listContacts(database)).find(
            (item) => item.id === operationContactId,
          );
          if (
            !mounted.current ||
            currentContactId.current !== operationContactId
          )
            return;
          if (latest && latest.updatedAt !== contact.updatedAt) {
            setLoadFailed(false);
            setContact(latest);
            setError(
              "This contact changed since you opened it. Review and try again.",
            );
          } else if (!latest) {
            setLoadFailed(false);
            setContact(undefined);
            setResolvedId(contact.id);
            setError(undefined);
          } else {
            setError("Couldn’t save contact. Try again.");
          }
        } catch {
          if (
            mounted.current &&
            currentContactId.current === operationContactId
          ) {
            setError("Couldn’t save contact. Try again.");
          }
        }
      }
    } finally {
      inFlight.current = false;
      if (mounted.current) setBusy(false);
    }
  };
  const remove = () => {
    if (!contact || inFlight.current) return;
    setDeleteVisible(true);
  };
  const confirmRemove = () => {
    if (!contact || inFlight.current) return;
    const operationContactId = contact.id;
    setDeleteVisible(false);
    allowRemoval.current = false;
    inFlight.current = true;
    setBusy(true);
    void deleteContact(database, operationContactId, contact.updatedAt)
      .then(() => {
        inFlight.current = false;
        if (mounted.current) setBusy(false);
        if (
          mounted.current &&
          currentContactId.current === operationContactId
        ) {
          allowRemoval.current = true;
          if (router.canGoBack()) router.back();
          else router.replace("/contacts");
        }
      })
      .catch(async () => {
        allowRemoval.current = false;
        inFlight.current = false;
        if (
          mounted.current &&
          currentContactId.current === operationContactId
        ) {
          setBusy(false);
          try {
            const latest = (await listContacts(database)).find(
              (item) => item.id === operationContactId,
            );
            if (
              !mounted.current ||
              currentContactId.current !== operationContactId
            )
              return;
            if (!latest) {
              setContact(undefined);
              setResolvedId(operationContactId);
              setError(undefined);
            } else if (latest.updatedAt !== contact.updatedAt) {
              setContact(latest);
              setError(
                "This contact changed since you opened it. Review it before deleting.",
              );
            } else {
              setError("Couldn’t delete contact. Try again.");
            }
          } catch {
            if (mounted.current) {
              setError("Couldn’t delete contact. Try again.");
            }
          }
        }
      });
  };
  const copyAddress = () => {
    if (!contact || busy) return;
    const operationContactId = contact.id;
    copyAction.run(async () => {
      try {
        const copied = await Clipboard.setStringAsync(contact.address);
        if (!copied) throw new Error("clipboard-write-failed");
        if (
          mounted.current &&
          currentContactId.current === operationContactId
        ) {
          setError(undefined);
          setStatus(undefined);
          wrenCopyFeedback();
          setAddressCopied(true);
          if (copyFeedbackTimer.current) {
            clearTimeout(copyFeedbackTimer.current);
          }
          copyFeedbackTimer.current = setTimeout(() => {
            setAddressCopied(false);
            copyFeedbackTimer.current = undefined;
          }, 1_800);
          AccessibilityInfo.announceForAccessibility("Full address copied");
        }
      } catch {
        if (
          mounted.current &&
          currentContactId.current === operationContactId
        ) {
          setStatus(undefined);
          setError("Full address could not be copied.");
        }
      }
    });
  };
  const leaveContact = () => {
    if (router.canGoBack()) router.back();
    else router.replace("/contacts");
  };
  return (
    <>
      <WrenScreen
        backDisabled={busy}
        backLabel="Contacts"
        onBack={leaveContact}
        subtitle="Local label only. Wren does not verify this address."
        title={contact?.label ?? "Contact"}
      >
        {contactId && resolvedId === contactId && contact?.id === contactId ? (
          <>
            <ContactEditor
              key={contact.id}
              initialLabel={contact.label}
              initialAddress={contact.address}
              initialCheckedOutsideWren={Boolean(contact.checkedOutsideWrenAt)}
              initialNote={contact.note}
              addressEditable={false}
              busy={busy}
              error={error}
              status={status}
              onChange={() => {
                setError(undefined);
                setStatus(undefined);
                setAddressCopied(false);
              }}
              onSave={(value) => void save(value)}
            />
            <WrenButton
              accessibilityHint="Copies the complete wallet address"
              disabled={busy}
              label={addressCopied ? "Copied" : "Copy full address"}
              onPress={copyAddress}
              variant="secondary"
            />
            <WrenButton
              disabled={busy}
              label="Delete contact"
              onPress={remove}
              ref={deleteLauncherRef}
              variant="danger"
            />
          </>
        ) : resolvedId !== contactId && contactId ? (
          <WrenStateView
            kind="loading"
            message="Reading the saved record from this device."
            title="Loading contact…"
          />
        ) : loadFailed && contactId ? (
          <WrenStateView
            actionLabel="Try again"
            icon="alert"
            kind="error"
            message="Wren could not read this saved contact from the device."
            onAction={() => void load(contactId)}
            title="Contact unavailable"
          />
        ) : (
          <WrenStateView
            actionLabel="Back to contacts"
            icon="alert"
            kind="error"
            message={error ?? "This saved contact does not exist."}
            onAction={leaveContact}
            title="Contact not found"
          />
        )}
      </WrenScreen>
      <WrenReviewOverlay
        confirmLabel="Delete contact"
        consequence="Deletes this contact from this device. Wallets, funds, and Activity stay unchanged."
        kind="destructive"
        onCancel={() => setDeleteVisible(false)}
        onConfirm={confirmRemove}
        restoreFocusRef={deleteLauncherRef}
        title={`Delete ${contact?.label ?? "contact"}?`}
        visible={deleteVisible && contact !== undefined}
      />
    </>
  );
}
