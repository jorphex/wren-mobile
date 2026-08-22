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
import { WrenButton } from "../../src/components/WrenButton";
import { WrenNotice } from "../../src/components/WrenNotice";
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
  const mounted = useRef(true);
  const inFlight = useRef(false);
  const loadGeneration = useRef(0);
  const allowRemoval = useRef(false);
  const currentContactId = useRef(contactId);
  const deleteLauncherRef = useRef<ComponentRef<typeof WrenButton>>(null);
  useEffect(() => {
    currentContactId.current = contactId;
  }, [contactId]);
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
        setError(found ? undefined : "Contact not found.");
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
      if (contactId) void load(contactId);
      return () => {
        mounted.current = false;
        loadGeneration.current += 1;
        copyAction.release();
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
            setError("Contact not found.");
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
              setError("Contact not found.");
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
          setStatus("Full address copied.");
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
              key={`${contact.id}:${contact.updatedAt}`}
              initialLabel={contact.label}
              initialAddress={contact.address}
              initialCheckedOutsideWren={Boolean(contact.checkedOutsideWrenAt)}
              initialCheckedOutsideWrenAt={contact.checkedOutsideWrenAt}
              initialNote={contact.note}
              addressEditable={false}
              busy={busy}
              error={error}
              status={status}
              onChange={() => {
                setError(undefined);
                setStatus(undefined);
              }}
              onSave={(value) => void save(value)}
            />
            <WrenButton
              accessibilityHint="Copies the complete wallet address"
              disabled={busy}
              label="Copy full address"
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
        consequence="This permanently removes only the saved name, address, and note from this device. It does not remove a wallet, an account, or funds."
        kind="destructive"
        onCancel={() => setDeleteVisible(false)}
        onConfirm={confirmRemove}
        restoreFocusRef={deleteLauncherRef}
        title={`Delete ${contact?.label ?? "contact"}?`}
        visible={deleteVisible && contact !== undefined}
      >
        <WrenNotice
          message="Transactions that already used this address remain in Activity, but the local contact label will no longer be available."
          title="Local record only"
        />
      </WrenReviewOverlay>
    </>
  );
}
