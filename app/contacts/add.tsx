import { useFocusEffect, useNavigation, useRouter } from "expo-router";
import { useSQLiteContext } from "expo-sqlite";
import { getRandomBytesAsync } from "expo-crypto";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState } from "react-native";

import {
  insertContact,
  listContacts,
} from "../../src/adapters/sqlite/contacts";
import {
  ContactPreparationError,
  prepareNewContact,
} from "../../src/application/prepareContact";
import {
  createEnsResolutionController,
  reResolveEnsObservation,
  resolveEnsName,
  type EnsResolutionObservation,
} from "../../src/application/ensResolution";
import { classifyManualRecipientInput } from "../../src/application/sendRecipient";
import { ContactEditor } from "../../src/components/ContactEditor";
import { WrenScreen } from "../../src/components/WrenScreen";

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
  const [ensStatus, setEnsStatus] = useState<string>();
  const [suggestedLabel, setSuggestedLabel] = useState<string>();
  const [ensObservation, setEnsObservation] =
    useState<EnsResolutionObservation>();
  const mounted = useRef(true);
  const inFlight = useRef(false);
  const allowRemoval = useRef(false);
  const resolver = useRef<AbortController | undefined>(undefined);
  const ensController = useMemo(() => createEnsResolutionController(), []);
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
  useEffect(
    () =>
      navigation.addListener("beforeRemove", (event) => {
        if (busy && !allowRemoval.current) event.preventDefault();
      }),
    [busy, navigation],
  );
  const save = async (value: ContactDraft) => {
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
    let resolvedAddress = value.address;
    let preparedLabel = value.label.trim();
    try {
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
      preparedLabel = preparedValue.label;
      const contacts = await listContacts(database);
      const contact = await prepareNewContact(
        preparedValue,
        contacts,
        Date.now(),
        getRandomBytesAsync,
      );
      await insertContact(database, contact);
      if (mounted.current) {
        allowRemoval.current = true;
        if (router.canGoBack()) router.back();
        else router.replace("/contacts");
      }
    } catch (cause) {
      if (mounted.current) {
        if (needsEnsResolution && !(cause instanceof ContactPreparationError)) {
          setError(
            "ENS could not be resolved through the configured Ethereum RPC.",
          );
          return;
        }
        if (cause instanceof ContactPreparationError) {
          setError(contactPreparationCopy(cause));
          return;
        }
        try {
          const contacts = await listContacts(database);
          if (!mounted.current) return;
          const duplicateAddress = contacts.some(
            (contact) => contact.address === resolvedAddress,
          );
          const duplicateLabel = contacts.some(
            (contact) =>
              contact.label.toLowerCase() === preparedLabel.toLowerCase(),
          );
          if (duplicateAddress || duplicateLabel) {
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
      resolver.current = undefined;
      inFlight.current = false;
      if (mounted.current) setBusy(false);
    }
  };
  const goBack = () => {
    if (router.canGoBack()) router.back();
    else router.replace("/contacts");
  };
  return (
    <WrenScreen
      backDisabled={busy}
      backLabel="Contacts"
      onBack={goBack}
      subtitle="Saved labels are reusable across EVM networks."
      title="Add contact"
    >
      <ContactEditor
        actionLabel="Save contact"
        addressEditable
        busy={busy}
        busyLabel="Saving…"
        error={error}
        status={ensStatus}
        suggestedLabel={suggestedLabel}
        onAddressChange={addressChanged}
        onChange={() => {
          resolver.current?.abort();
          setError(undefined);
        }}
        onSave={(value) => void save(value)}
      />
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
