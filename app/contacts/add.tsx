import { useFocusEffect, useNavigation, useRouter } from "expo-router";
import { useSQLiteContext } from "expo-sqlite";
import { getRandomBytesAsync } from "expo-crypto";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AccessibilityInfo,
  AppState,
  findNodeHandle,
  StyleSheet,
  Text,
  View,
} from "react-native";

import {
  insertContact,
  listContacts,
} from "../../src/adapters/sqlite/contacts";
import {
  ContactPreparationError,
  prepareNewContact,
} from "../../src/application/prepareContact";
import { contactOutsideWrenStatus } from "../../src/application/contactProvenancePresentation";
import {
  createEnsResolutionController,
  reResolveEnsObservation,
  resolveEnsName,
  type EnsResolutionObservation,
} from "../../src/application/ensResolution";
import { classifyManualRecipientInput } from "../../src/application/sendRecipient";
import { ContactEditor } from "../../src/components/ContactEditor";
import { WrenButton } from "../../src/components/WrenButton";
import { WrenScreen } from "../../src/components/WrenScreen";
import {
  WrenFilmFrame,
  WrenSunkenWell,
} from "../../src/components/WrenSurface";
import {
  wrenColors,
  wrenFonts,
  wrenSpace,
  wrenTextStyles,
} from "../../src/design/wren";
import type { Contact } from "../../src/domain/contact";

interface ContactDraft {
  readonly label: string;
  readonly address: string;
  readonly note: string;
  readonly checkedOutsideWren: boolean;
}

export default function AddContactScreen() {
  const database = useSQLiteContext();
  const navigation = useNavigation();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [draft, setDraft] = useState<ContactDraft>();
  const [candidate, setCandidate] = useState<Contact>();
  const [ensStatus, setEnsStatus] = useState<string>();
  const [suggestedLabel, setSuggestedLabel] = useState<string>();
  const [ensObservation, setEnsObservation] =
    useState<EnsResolutionObservation>();
  const mounted = useRef(true);
  const inFlight = useRef(false);
  const allowRemoval = useRef(false);
  const resolver = useRef<AbortController | undefined>(undefined);
  const ensController = useMemo(() => createEnsResolutionController(), []);
  const reviewHeading = useRef<Text>(null);
  useEffect(
    () => () => {
      mounted.current = false;
      resolver.current?.abort();
      ensController.dispose();
    },
    [ensController],
  );
  useFocusEffect(
    useCallback(() => {
      mounted.current = true;
      const lifecycle = AppState.addEventListener("change", (next) => {
        if (next === "active") return;
        resolver.current?.abort();
        ensController.withdraw();
        setEnsStatus(undefined);
      });
      return () => {
        mounted.current = false;
        resolver.current?.abort();
        ensController.withdraw();
        setEnsStatus(undefined);
        lifecycle.remove();
      };
    }, [ensController]),
  );

  const addressChanged = (value: string) => {
    resolver.current?.abort();
    ensController.withdraw();
    setEnsStatus(undefined);
    setSuggestedLabel(undefined);
    setEnsObservation(undefined);
    setError(undefined);
    const input = classifyManualRecipientInput(value);
    if (input.kind !== "ens") return;
    setEnsStatus("Looking up ENS…");
    ensController.schedule<EnsResolutionObservation>({
      candidate: input.name,
      resolve: (name, signal) => resolveEnsName(database, name, signal),
      onResolved: (observation) => {
        if (!mounted.current || AppState.currentState !== "active") return;
        setEnsObservation(observation);
        setSuggestedLabel(observation.name);
        setEnsStatus(`${observation.name} → ${observation.address}`);
      },
      onRejected: () => {
        if (!mounted.current || AppState.currentState !== "active") return;
        setEnsStatus("ENS name not found on Ethereum.");
      },
    });
  };
  useEffect(() => {
    if (!candidate) return;
    AccessibilityInfo.announceForAccessibility("Confirm contact");
    const frame = requestAnimationFrame(() => {
      const handle = findNodeHandle(reviewHeading.current);
      if (handle) AccessibilityInfo.setAccessibilityFocus(handle);
    });
    return () => cancelAnimationFrame(frame);
  }, [candidate]);
  useEffect(
    () =>
      navigation.addListener("beforeRemove", (event) => {
        if (candidate && busy && !allowRemoval.current) event.preventDefault();
      }),
    [busy, candidate, navigation],
  );
  const review = async (value: ContactDraft) => {
    if (inFlight.current) return;
    const addressInput = classifyManualRecipientInput(value.address);
    if (addressInput.kind === "invalid") {
      setError(
        value.address.trim().length === 0 || value.label.trim().length === 0
          ? "Enter a wallet address and name."
          : "Enter a valid wallet address or ENS name.",
      );
      return;
    }
    inFlight.current = true;
    allowRemoval.current = false;
    setBusy(true);
    setError(undefined);
    const needsEnsResolution = addressInput.kind === "ens";
    try {
      setDraft(value);
      let resolvedAddress = value.address;
      let resolvedName: string | undefined;
      if (needsEnsResolution) {
        const controller = new AbortController();
        resolver.current = controller;
        const input = addressInput;
        if (input.kind !== "ens") throw new Error("invalid ENS input");
        let observation: EnsResolutionObservation;
        if (ensObservation?.name === input.name) {
          const comparison = await reResolveEnsObservation(
            ensObservation,
            (name, signal) => resolveEnsName(database, name, signal),
            controller.signal,
          );
          observation = comparison.fresh;
          if (comparison.kind === "changed") {
            if (mounted.current) {
              setEnsObservation(observation);
              setSuggestedLabel(observation.name);
              setEnsStatus(
                `${observation.name} now points to ${observation.address}`,
              );
              setError("This ENS name changed. Review the new address.");
            }
            return;
          }
        } else {
          observation = await resolveEnsName(
            database,
            input.name,
            controller.signal,
          );
        }
        if (controller.signal.aborted) return;
        resolvedAddress = observation.address;
        resolvedName = observation.name;
        setEnsObservation(observation);
        setSuggestedLabel(observation.name);
      }
      const preparedValue = {
        ...value,
        label: value.label.trim() || resolvedName || "",
        address: resolvedAddress,
      };
      setDraft(preparedValue);
      const contacts = await listContacts(database);
      const contact = await prepareNewContact(
        preparedValue,
        contacts,
        Date.now(),
        getRandomBytesAsync,
      );
      if (mounted.current) setCandidate(contact);
    } catch (cause) {
      if (mounted.current) {
        setError(
          needsEnsResolution && !(cause instanceof ContactPreparationError)
            ? "ENS could not be resolved through the configured Ethereum RPC."
            : contactPreparationCopy(cause),
        );
      }
    } finally {
      resolver.current = undefined;
      inFlight.current = false;
      if (mounted.current) setBusy(false);
    }
  };
  const save = async () => {
    if (!candidate || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(undefined);
    try {
      await insertContact(database, candidate);
      if (mounted.current) {
        allowRemoval.current = true;
        if (router.canGoBack()) router.back();
        else router.replace("/contacts");
      }
    } catch {
      if (mounted.current) {
        try {
          const contacts = await listContacts(database);
          if (!mounted.current) return;
          const duplicateAddress = contacts.some(
            (contact) => contact.address === candidate.address,
          );
          const duplicateLabel = contacts.some(
            (contact) =>
              contact.label.toLowerCase() === candidate.label.toLowerCase(),
          );
          if (duplicateAddress || duplicateLabel) {
            setCandidate(undefined);
            setError(
              duplicateAddress
                ? "This address is already saved."
                : "That name is already used.",
            );
          } else {
            setError("Couldn’t save contact. Try again.");
          }
        } catch {
          if (mounted.current) setError("Couldn’t save contact. Try again.");
        }
      }
    } finally {
      inFlight.current = false;
      if (mounted.current) setBusy(false);
    }
  };
  const edit = () => {
    if (inFlight.current) return;
    setCandidate(undefined);
    setError(undefined);
  };
  const goBack = () => {
    if (candidate) {
      edit();
    } else {
      if (router.canGoBack()) router.back();
      else router.replace("/contacts");
    }
  };
  return (
    <WrenScreen
      backDisabled={busy}
      backLabel={candidate ? "Edit" : "Contacts"}
      onBack={goBack}
      subtitle={
        candidate
          ? "Confirm the exact local record before saving."
          : "Saved labels are reusable across EVM networks."
      }
      title={candidate ? "Confirm contact" : "Add contact"}
    >
      {candidate ? (
        <View style={styles.review}>
          <WrenFilmFrame seed={67}>
            <WrenSunkenWell style={styles.reviewFacts}>
              <Text
                ref={reviewHeading}
                accessibilityRole="header"
                style={styles.sectionLabel}
              >
                Contact details
              </Text>
              <Text
                accessibilityLabel={`Address to save: ${candidate.address}`}
                selectable
                style={styles.reviewAddress}
              >
                {candidate.address}
              </Text>
              <Text style={styles.reviewMetadata}>
                Name · {candidate.label}
              </Text>
              {candidate.note ? (
                <Text style={styles.reviewMetadata}>
                  Note · {candidate.note}
                </Text>
              ) : null}
              <Text style={styles.reviewMetadata}>
                {contactOutsideWrenStatus(candidate.checkedOutsideWrenAt)}
              </Text>
            </WrenSunkenWell>
          </WrenFilmFrame>
          <Text style={styles.warning}>
            This is only a local label. Check the full address before sending.
          </Text>
          {error ? (
            <Text accessibilityRole="alert" style={styles.error}>
              {error}
            </Text>
          ) : null}
          <View style={styles.actions}>
            <WrenButton
              busy={busy}
              busyLabel="Saving…"
              label="Save contact"
              onPress={() => void save()}
            />
            <WrenButton
              accessibilityHint="Returns to edit. Nothing has been saved yet."
              disabled={busy}
              label="Edit"
              onPress={edit}
              variant="secondary"
            />
          </View>
        </View>
      ) : (
        <ContactEditor
          {...(draft
            ? {
                initialAddress: draft.address,
                initialLabel: draft.label,
                initialNote: draft.note,
                initialCheckedOutsideWren: draft.checkedOutsideWren,
              }
            : {})}
          actionLabel="Review"
          addressEditable
          busy={busy}
          busyLabel="Preparing…"
          error={error}
          status={ensStatus}
          suggestedLabel={suggestedLabel}
          onAddressChange={addressChanged}
          onChange={() => {
            resolver.current?.abort();
            setError(undefined);
          }}
          onSave={(value) => void review(value)}
        />
      )}
    </WrenScreen>
  );
}

function contactPreparationCopy(cause: unknown): string {
  if (cause instanceof ContactPreparationError) {
    if (cause.code === "capacity-reached")
      return "Contact limit reached. Delete a contact before adding another.";
    if (cause.code === "duplicate-address")
      return "This address is already saved.";
    if (cause.code === "duplicate-label") return "That name is already used.";
    if (cause.code === "invalid-input")
      return "Enter a valid wallet address and name.";
  }
  return "Couldn’t prepare contact. Try again.";
}

const styles = StyleSheet.create({
  actions: { gap: wrenSpace[2] },
  review: { gap: wrenSpace[5] },
  reviewFacts: { gap: wrenSpace[3] },
  sectionLabel: {
    ...wrenTextStyles.small,
    color: wrenColors.textMuted,
    fontFamily: wrenFonts.uiMedium,
  },
  reviewAddress: {
    color: wrenColors.textPrimary,
    fontFamily: wrenFonts.monoRegular,
    fontSize: 15,
    lineHeight: 24,
    paddingVertical: wrenSpace[1],
  },
  reviewMetadata: {
    ...wrenTextStyles.small,
    color: wrenColors.textSecondary,
  },
  warning: { ...wrenTextStyles.small, color: wrenColors.warning },
  error: { ...wrenTextStyles.small, color: wrenColors.danger },
});
