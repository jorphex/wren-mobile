import { useFocusEffect, useRouter } from "expo-router";
import { useSQLiteContext } from "expo-sqlite";
import {
  forwardRef,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AccessibilityInfo,
  AppState,
  FlatList,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  findNodeHandle,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { RpcRouter } from "../../src/adapters/rpc/router";
import { readEvmChainRegistryInTransaction } from "../../src/adapters/sqlite/chains";
import { listContactsInTransaction } from "../../src/adapters/sqlite/contacts";
import { readAccountRegistryInTransaction } from "../../src/adapters/sqlite/accountRegistry";
import type { TransactionOperation } from "../../src/adapters/sqlite/transactionOperations";
import { subscribeToAccountRegistry } from "../../src/application/accountRegistry";
import { subscribeToChainRegistry } from "../../src/application/chainRegistry";
import {
  buildNativeSendReview,
  type NativeSendReviewRequest,
} from "../../src/application/nativeSendReview";
import {
  buildNativeTransferPreflight,
  NativeTransferPreflightAuthorityError,
} from "../../src/application/nativeTransferPreflight";
import {
  cancelProductionTransactionExecution,
  executeAndSubmitNativeTransfer,
} from "../../src/application/transactionExecutionRuntime.native";
import { useNativeBalance } from "../../src/application/useNativeBalance";
import { useVaultLifecycle } from "../../src/application/useVaultLifecycle";
import { AssetMark } from "../../src/components/assets/AssetMark";
import { WrenBackground } from "../../src/components/WrenBackground";
import { WrenButton } from "../../src/components/WrenButton";
import { WrenIcon } from "../../src/components/WrenIcon";
import { WrenStateView } from "../../src/components/WrenStateView";
import { useSingleAction } from "../../src/components/useSingleAction";
import { useSingleNavigation } from "../../src/components/useSingleNavigation";
import type { SecretAccount } from "../../src/domain/account";
import { formatBaseUnits } from "../../src/domain/balance";
import type { EvmChainConfig } from "../../src/domain/chain";
import type { Contact } from "../../src/domain/contact";
import type { NativeTransferPreflight } from "../../src/domain/nativeTransferPreflight";
import {
  parseNativeSendAmount,
  type NativeSendReview,
} from "../../src/domain/send";
import {
  resolveSendRecipient,
  type ResolvedSendRecipient,
} from "../../src/application/sendRecipient";
import {
  useWrenReducedMotion,
  wrenColors,
  wrenFonts,
  wrenRadii,
  wrenShadows,
  wrenSpace,
  wrenTextStyles,
} from "../../src/design/wren";

type Stage = "new" | "review" | "evidence" | "outcome";

interface SendMessage {
  readonly text: string;
  readonly tone: "error" | "notice";
}

interface TransferOutcomeState {
  readonly outcome: "submitted" | "uncertain" | "signed-not-submitted";
  readonly operation: TransactionOperation;
}

interface PublicState {
  readonly signer: SecretAccount;
  readonly chain: EvmChainConfig;
  readonly contacts: readonly Contact[];
}

function amountText(
  value: bigint,
  currency: Readonly<{ decimals: number; symbol: string }>,
): string {
  return `${formatBaseUnits(value, currency.decimals)} ${currency.symbol}`;
}

function dateText(value: number): string {
  return new Date(value).toLocaleString();
}

function safeFailure(error: unknown, preflight = false): string {
  if (error instanceof NativeTransferPreflightAuthorityError) {
    if (error.code === "unsupported-fee-semantics") {
      return "This network is not yet available for final checks.";
    }
    if (error.code === "signer-unavailable") {
      return "This wallet is no longer available. Return and choose it again.";
    }
    if (error.code === "network-changed") {
      return "The network changed while checking. Review again with current network data.";
    }
  }
  return preflight
    ? "Final checks could not be completed. Nothing was signed or sent. Try again."
    : "The transfer review could not be prepared. Nothing was signed or sent. Try again.";
}

function riskText(risk: NativeTransferPreflight["risks"][number]): string {
  switch (risk) {
    case "testnet":
      return "Test network — these funds may not have real-world value.";
    case "self-transfer":
      return "This recipient is the same address as the sending wallet.";
    case "local-contact-unverified":
      return "Saved contact — its label is local and not verified by Wren.";
    case "recipient-contract":
      return "Recipient is a contract address. Contracts can handle funds differently from a wallet.";
    case "recipient-eip-7702-delegation":
      return "Recipient has an EIP-7702 delegation. Treat it like programmable account code.";
  }
}

export default function SendScreen() {
  const database = useSQLiteContext();
  const router = useRouter();
  const navigateOnce = useSingleNavigation();
  const contactPickerFlight = useSingleAction();
  const [publicState, setPublicState] = useState<PublicState>();
  const [publicError, setPublicError] = useState<string>();
  const [manualAddress, setManualAddress] = useState("");
  const [contactId, setContactId] = useState<string>();
  const [amountDecimal, setAmountDecimal] = useState("");
  const [contactPickerOpen, setContactPickerOpen] = useState(false);
  const [stage, setStage] = useState<Stage>("new");
  const [reviewRequest, setReviewRequest] = useState<NativeSendReviewRequest>();
  const [review, setReview] = useState<NativeSendReview>();
  const [preflight, setPreflight] = useState<NativeTransferPreflight>();
  const [loading, setLoading] = useState<
    "review" | "preflight" | "execution"
  >();
  const [message, setMessage] = useState<SendMessage>();
  const [executionOutcome, setExecutionOutcome] =
    useState<TransferOutcomeState>();
  const [evidenceStale, setEvidenceStale] = useState(false);
  const loadGeneration = useRef(0);
  const requestGeneration = useRef(0);
  const activeRouter = useRef<RpcRouter | undefined>(undefined);
  const executionAbort = useRef<AbortController | undefined>(undefined);
  const focused = useRef(false);
  const stageHeading = useRef<Text>(null);
  const vault = useVaultLifecycle(database);

  const selectedSigner = publicState?.signer;
  const selectedContact = useMemo(
    () => publicState?.contacts.find((contact) => contact.id === contactId),
    [contactId, publicState?.contacts],
  );
  const nativeBalance = useNativeBalance(
    selectedSigner,
    publicState?.chain,
    Boolean(publicState),
  );

  const cancelRequests = useCallback(() => {
    requestGeneration.current += 1;
    activeRouter.current?.cancelPending();
    activeRouter.current = undefined;
    const activeExecution = executionAbort.current;
    executionAbort.current = undefined;
    activeExecution?.abort();
    if (activeExecution) {
      void cancelProductionTransactionExecution().catch(() => undefined);
    }
    setLoading(undefined);
  }, []);

  const invalidateReview = useCallback(() => {
    cancelRequests();
    setStage("new");
    setReviewRequest(undefined);
    setReview(undefined);
    setPreflight(undefined);
    setExecutionOutcome(undefined);
    setEvidenceStale(false);
    setMessage(undefined);
  }, [cancelRequests]);

  const loadPublicData = useCallback(async () => {
    const generation = ++loadGeneration.current;
    setPublicError(undefined);
    setPublicState(undefined);
    try {
      let captured: PublicState | undefined;
      await database.withExclusiveTransactionAsync(async (transaction) => {
        const [accountRegistry, registry, contacts] = await Promise.all([
          readAccountRegistryInTransaction(transaction),
          readEvmChainRegistryInTransaction(transaction),
          listContactsInTransaction(transaction),
        ]);
        const selected = accountRegistry.selected;
        if (!selected || selected.type === "watch") return;
        captured = Object.freeze({
          signer: selected,
          chain: registry.selected,
          contacts,
        });
      });
      if (
        !focused.current ||
        AppState.currentState !== "active" ||
        generation !== loadGeneration.current
      )
        return;
      if (!captured) {
        router.replace("/");
        return;
      }
      const snapshot = captured;
      setPublicState(snapshot);
      setContactId((current) =>
        current && snapshot.contacts.some((contact) => contact.id === current)
          ? current
          : undefined,
      );
      setPublicError(undefined);
    } catch {
      if (
        !focused.current ||
        AppState.currentState !== "active" ||
        generation !== loadGeneration.current
      )
        return;
      setPublicState(undefined);
      setPublicError("Transfer details could not be loaded.");
    }
  }, [database, router]);

  const closeContactPicker = useCallback(() => {
    contactPickerFlight.release();
    setContactPickerOpen(false);
  }, [contactPickerFlight]);

  const openContactPicker = useCallback(
    () =>
      contactPickerFlight.run(() => {
        setContactPickerOpen(true);
      }),
    [contactPickerFlight],
  );

  useFocusEffect(
    useCallback(() => {
      focused.current = true;
      invalidateReview();
      setPublicState(undefined);
      const subscription = AppState.addEventListener("change", (nextState) => {
        if (nextState !== "active") {
          loadGeneration.current += 1;
          invalidateReview();
          closeContactPicker();
          setPublicState(undefined);
        } else if (focused.current) {
          invalidateReview();
          setPublicState(undefined);
          void loadPublicData();
        }
      });
      const reloadAuthority = () => {
        invalidateReview();
        setPublicState(undefined);
        if (focused.current && AppState.currentState === "active") {
          void loadPublicData();
        }
      };
      const unsubscribeAccount = subscribeToAccountRegistry(reloadAuthority);
      const unsubscribeChain = subscribeToChainRegistry(reloadAuthority);
      if (AppState.currentState === "active") void loadPublicData();
      return () => {
        focused.current = false;
        subscription.remove();
        unsubscribeAccount();
        unsubscribeChain();
        loadGeneration.current += 1;
        closeContactPicker();
        invalidateReview();
        setPublicState(undefined);
      };
    }, [closeContactPicker, invalidateReview, loadPublicData]),
  );

  useEffect(() => {
    if (!preflight) return;
    const expiry = preflight.evidence.expiresAtMs;
    const expire = () => {
      setEvidenceStale(true);
    };
    const delay = Math.max(0, expiry - Date.now());
    const timer = setTimeout(expire, delay);
    if (delay === 0) expire();
    return () => clearTimeout(timer);
  }, [preflight]);

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const handle = findNodeHandle(stageHeading.current);
      if (handle) AccessibilityInfo.setAccessibilityFocus(handle);
    });
    return () => cancelAnimationFrame(frame);
  }, [stage]);

  const leaveSend = () => {
    if (router.canGoBack()) router.back();
    else router.replace("/");
  };

  const recipientInput = useCallback((): ResolvedSendRecipient | undefined => {
    if (!publicState) return undefined;
    try {
      if (contactId) {
        return resolveSendRecipient(
          { kind: "contact", contactId },
          publicState.contacts,
        );
      }
      return resolveSendRecipient(
        { kind: "address", address: manualAddress },
        publicState.contacts,
      );
    } catch {
      return undefined;
    }
  }, [contactId, manualAddress, publicState]);

  const amountBaseUnits = useMemo(() => {
    if (!publicState) return undefined;
    try {
      return parseNativeSendAmount(
        amountDecimal,
        publicState.chain.nativeCurrency.decimals,
      );
    } catch {
      return undefined;
    }
  }, [amountDecimal, publicState]);
  const balanceKnown = nativeBalance.phase === "ready";
  const resolvedRecipient = useMemo(() => recipientInput(), [recipientInput]);
  const amountInvalid =
    amountDecimal.trim().length > 0 && amountBaseUnits === undefined;
  const amountExceedsBalance =
    balanceKnown &&
    amountBaseUnits !== undefined &&
    amountBaseUnits > nativeBalance.balance.baseUnits;
  const canReview =
    Boolean(selectedSigner) &&
    Boolean(resolvedRecipient) &&
    amountBaseUnits !== undefined &&
    amountBaseUnits > 0n &&
    balanceKnown &&
    amountBaseUnits <= nativeBalance.balance.baseUnits;

  const buildReview = useCallback(async () => {
    if (!publicState || !selectedSigner || !canReview) return;
    const recipient = recipientInput();
    if (!recipient) return;
    const request: NativeSendReviewRequest = Object.freeze({
      signerId: selectedSigner.id,
      recipient,
      amountDecimal,
    });
    cancelRequests();
    const generation = requestGeneration.current;
    const rpc = new RpcRouter({
      chainId: publicState.chain.id,
      endpoints: publicState.chain.rpcEndpoints,
    });
    activeRouter.current = rpc;
    setLoading("review");
    setMessage(undefined);
    try {
      const next = await buildNativeSendReview(database, rpc, request);
      if (
        generation !== requestGeneration.current ||
        !focused.current ||
        AppState.currentState !== "active"
      )
        return;
      setReviewRequest(request);
      setReview(next);
      setPreflight(undefined);
      setEvidenceStale(false);
      setStage("review");
    } catch (error) {
      if (generation === requestGeneration.current && focused.current) {
        setMessage({ text: safeFailure(error), tone: "error" });
      }
    } finally {
      if (generation === requestGeneration.current) {
        activeRouter.current = undefined;
        setLoading(undefined);
      }
    }
  }, [
    amountDecimal,
    canReview,
    cancelRequests,
    database,
    publicState,
    recipientInput,
    selectedSigner,
  ]);

  const buildPreflight = useCallback(async () => {
    if (!reviewRequest || !publicState) return;
    cancelRequests();
    const generation = requestGeneration.current;
    setLoading("preflight");
    setMessage(undefined);
    try {
      if (generation !== requestGeneration.current || !focused.current) return;
      const rpc = new RpcRouter({
        chainId: publicState.chain.id,
        endpoints: publicState.chain.rpcEndpoints,
      });
      activeRouter.current = rpc;
      const next = await buildNativeTransferPreflight(
        database,
        rpc,
        reviewRequest,
      );
      if (
        generation !== requestGeneration.current ||
        !focused.current ||
        AppState.currentState !== "active"
      )
        return;
      setPreflight(next);
      setEvidenceStale(false);
      setStage("evidence");
    } catch (error) {
      if (generation === requestGeneration.current && focused.current) {
        setMessage({ text: safeFailure(error, true), tone: "error" });
      }
    } finally {
      if (generation === requestGeneration.current) {
        activeRouter.current = undefined;
        setLoading(undefined);
      }
    }
  }, [cancelRequests, database, publicState, reviewRequest]);

  const backToNew = () => {
    cancelRequests();
    setStage("new");
    setReview(undefined);
    setPreflight(undefined);
    setExecutionOutcome(undefined);
    setEvidenceStale(false);
    setMessage(undefined);
  };

  const executeTransfer = useCallback(async () => {
    if (
      !reviewRequest ||
      !preflight ||
      evidenceStale ||
      loading !== undefined ||
      vault.phase !== "ready" ||
      !vault.status.canSign
    ) {
      return;
    }
    cancelRequests();
    const generation = requestGeneration.current;
    const abort = new AbortController();
    executionAbort.current = abort;
    setLoading("execution");
    setMessage(undefined);
    try {
      const result = await executeAndSubmitNativeTransfer(
        database,
        reviewRequest,
        { signal: abort.signal },
      );
      if (
        generation !== requestGeneration.current ||
        !focused.current ||
        AppState.currentState !== "active"
      ) {
        return;
      }
      if (result.outcome === "rejected") {
        setMessage({
          text: "Review declined. Nothing was signed or sent.",
          tone: "notice",
        });
        return;
      }
      if (result.outcome === "expired") {
        setEvidenceStale(true);
        setMessage({
          text: "The secure review expired. Run the final check again.",
          tone: "error",
        });
        return;
      }
      if (result.outcome === "interrupted") {
        setMessage({
          text: "Review interrupted. Nothing was signed or sent.",
          tone: "notice",
        });
        return;
      }
      if (!("operation" in result)) throw new Error("invalid transfer result");
      setExecutionOutcome(result);
      setStage("outcome");
    } catch {
      if (generation === requestGeneration.current && focused.current) {
        setMessage({
          text: "Could not complete the transfer. Check Activity before trying again.",
          tone: "error",
        });
      }
    } finally {
      if (generation === requestGeneration.current) {
        executionAbort.current = undefined;
        setLoading(undefined);
      }
    }
  }, [
    cancelRequests,
    database,
    evidenceStale,
    loading,
    preflight,
    reviewRequest,
    vault,
  ]);

  const backToReview = () => {
    cancelRequests();
    setStage("review");
    setPreflight(undefined);
    setExecutionOutcome(undefined);
    setEvidenceStale(false);
    setMessage(undefined);
  };

  const chooseContact = (contact: Contact) => {
    setContactId(contact.id);
    setManualAddress("");
    closeContactPicker();
  };

  if (publicError) {
    return (
      <SendCanvas>
        <Header label="Send" onBack={leaveSend} />
        <View style={styles.centered}>
          <WrenStateView
            actionLabel="Try again"
            icon="alert"
            kind="error"
            message={publicError}
            onAction={() => void loadPublicData()}
            title="Transfer unavailable"
          />
        </View>
      </SendCanvas>
    );
  }

  if (!publicState) {
    return (
      <SendCanvas>
        <Header label="Send" onBack={leaveSend} />
        <View style={styles.centered}>
          <WrenStateView
            kind="loading"
            message="Reading the wallet, network, contacts, and balance."
            title="Loading transfer…"
          />
        </View>
      </SendCanvas>
    );
  }

  return (
    <SendCanvas>
      <View
        importantForAccessibility={
          contactPickerOpen ? "no-hide-descendants" : "auto"
        }
        style={styles.screen}
      >
        <Header
          label="Send"
          onBack={
            stage === "new" || stage === "outcome"
              ? leaveSend
              : stage === "review"
                ? backToNew
                : backToReview
          }
        />
        <ScrollView
          automaticallyAdjustKeyboardInsets
          contentContainerStyle={styles.content}
          keyboardShouldPersistTaps="handled"
        >
          {message ? (
            <Text
              accessibilityLiveRegion={
                message.tone === "error" ? "assertive" : "polite"
              }
              {...(message.tone === "error"
                ? { accessibilityRole: "alert" as const }
                : {})}
              style={message.tone === "error" ? styles.error : styles.notice}
            >
              {message.text}
            </Text>
          ) : null}
          {stage === "new" ? (
            <NewTransfer
              amountBaseUnits={amountBaseUnits}
              amountDecimal={amountDecimal}
              amountExceedsBalance={amountExceedsBalance}
              amountInvalid={amountInvalid}
              balanceUnavailable={nativeBalance.phase === "error"}
              balanceText={
                balanceKnown
                  ? amountText(
                      nativeBalance.balance.baseUnits,
                      publicState.chain.nativeCurrency,
                    )
                  : nativeBalance.phase === "loading"
                    ? "Loading balance…"
                    : "Balance unavailable"
              }
              canReview={canReview && loading !== "review"}
              chain={publicState.chain}
              contact={selectedContact}
              contactPickerOpen={contactPickerOpen}
              loading={loading === "review"}
              manualAddress={manualAddress}
              manualCanonicalAddress={
                resolvedRecipient?.kind === "address"
                  ? resolvedRecipient.address
                  : undefined
              }
              onAmountChange={setAmountDecimal}
              onClearRecipient={() => {
                setContactId(undefined);
                setManualAddress("");
              }}
              onOpenContacts={openContactPicker}
              onRefreshBalance={nativeBalance.refresh}
              onReview={() => void buildReview()}
              onSetManualAddress={(value) => {
                setContactId(undefined);
                setManualAddress(value);
              }}
              onSelectSigner={() => undefined}
              recipientValid={Boolean(resolvedRecipient)}
              ref={stageHeading}
              selectedSigner={selectedSigner}
              signers={[publicState.signer]}
            />
          ) : stage === "review" && review ? (
            <ReviewTransfer
              loading={loading === "preflight"}
              onBack={backToNew}
              onFinalCheck={() => void buildPreflight()}
              review={review}
              ref={stageHeading}
            />
          ) : stage === "evidence" && preflight ? (
            <FinalCheck
              canExecute={
                vault.phase === "ready" &&
                vault.status.canSign &&
                !evidenceStale
              }
              evidenceStale={evidenceStale}
              executing={loading === "execution"}
              loading={loading === "preflight"}
              onBack={backToReview}
              onDone={leaveSend}
              onExecute={() => void executeTransfer()}
              onRetry={() => void buildPreflight()}
              preflight={preflight}
              ref={stageHeading}
              signingAvailable={vault.phase === "ready" && vault.status.canSign}
            />
          ) : stage === "outcome" && executionOutcome ? (
            <TransferOutcome
              onDone={leaveSend}
              onViewActivity={() => navigateOnce("/activity")}
              outcome={executionOutcome}
              ref={stageHeading}
            />
          ) : null}
        </ScrollView>
      </View>
      <ContactPicker
        contacts={publicState.contacts}
        onChoose={chooseContact}
        onClose={closeContactPicker}
        onShown={contactPickerFlight.release}
        open={contactPickerOpen}
      />
    </SendCanvas>
  );
}

function SendCanvas({ children }: React.PropsWithChildren) {
  return (
    <WrenBackground motionSeed={7} variant="account">
      <SafeAreaView style={styles.safeArea}>
        <KeyboardAvoidingView
          behavior={Platform.OS === "ios" ? "padding" : undefined}
          style={styles.screen}
        >
          {children}
        </KeyboardAvoidingView>
      </SafeAreaView>
    </WrenBackground>
  );
}

function Header({
  label,
  onBack,
}: {
  readonly label: string;
  readonly onBack: () => void;
}) {
  return (
    <View style={styles.header}>
      <Pressable
        accessibilityLabel="Back"
        accessibilityRole="button"
        onPress={onBack}
        style={({ pressed }) => [
          styles.headerButton,
          pressed && styles.pressed,
        ]}
      >
        <WrenIcon
          color={wrenColors.textSecondary}
          name="chevron-left"
          size={20}
        />
      </Pressable>
      <Text accessibilityRole="header" style={styles.headerTitle}>
        {label}
      </Text>
      <View style={styles.headerSpacer} />
    </View>
  );
}

const NewTransfer = forwardRef<
  Text,
  {
    readonly amountBaseUnits: bigint | undefined;
    readonly amountDecimal: string;
    readonly amountExceedsBalance: boolean;
    readonly amountInvalid: boolean;
    readonly balanceText: string;
    readonly balanceUnavailable: boolean;
    readonly canReview: boolean;
    readonly chain: EvmChainConfig;
    readonly contact: Contact | undefined;
    readonly contactPickerOpen: boolean;
    readonly loading: boolean;
    readonly manualAddress: string;
    readonly manualCanonicalAddress: string | undefined;
    readonly onAmountChange: (value: string) => void;
    readonly onClearRecipient: () => void;
    readonly onOpenContacts: () => void;
    readonly onRefreshBalance: () => void;
    readonly onReview: () => void;
    readonly onSetManualAddress: (value: string) => void;
    readonly onSelectSigner: (id: string) => void;
    readonly selectedSigner: SecretAccount | undefined;
    readonly signers: readonly SecretAccount[];
    readonly recipientValid: boolean;
  }
>(function NewTransfer(props, headingRef) {
  const amountRef = useRef<React.ElementRef<typeof TextInput>>(null);
  const recipientActionRef = useRef<React.ElementRef<typeof Pressable>>(null);
  const contactPickerWasOpen = useRef(false);
  const [amountTouched, setAmountTouched] = useState(false);
  const [recipientTouched, setRecipientTouched] = useState(false);

  useEffect(() => {
    if (props.contactPickerOpen) {
      contactPickerWasOpen.current = true;
      return;
    }
    if (!contactPickerWasOpen.current) return;
    contactPickerWasOpen.current = false;
    const timer = setTimeout(() => {
      const node = findNodeHandle(recipientActionRef.current);
      if (node !== null) AccessibilityInfo.setAccessibilityFocus(node);
    }, 50);
    return () => clearTimeout(timer);
  }, [props.contactPickerOpen]);

  return (
    <>
      <Text ref={headingRef} accessibilityRole="header" style={styles.title}>
        New transfer
      </Text>
      <Text style={styles.body}>
        Prepare a transfer for review. Nothing is signed or sent here.
      </Text>
      <Field label="Network">
        <NetworkIdentity
          chainId={props.chain.id}
          name={props.chain.name}
          symbol={props.chain.nativeCurrency.symbol}
          testnet={props.chain.testnet}
        />
      </Field>
      <Field label="From">
        {props.signers.length === 1 && props.selectedSigner ? (
          <>
            <Address value={props.selectedSigner.address} />
            <Text style={styles.hint}>
              {props.selectedSigner.type === "seed"
                ? "Recovery phrase account"
                : "Imported private-key account"}
            </Text>
          </>
        ) : (
          <View
            accessibilityLabel="Sending wallet"
            accessibilityRole="radiogroup"
          >
            {props.signers.map((signer) => (
              <Pressable
                key={signer.id}
                accessibilityLabel={`${props.selectedSigner?.id === signer.id ? "Selected wallet" : "Select wallet"}, ${signer.address}, ${signer.type === "seed" ? "recovery phrase account" : "imported private-key account"}`}
                accessibilityRole="radio"
                accessibilityState={{
                  checked: props.selectedSigner?.id === signer.id,
                }}
                onPress={() => props.onSelectSigner(signer.id)}
                style={({ pressed }) => [
                  styles.accountChoice,
                  props.selectedSigner?.id === signer.id &&
                    styles.accountChoiceSelected,
                  pressed && styles.pressed,
                ]}
              >
                <Text style={styles.choiceTitle}>
                  {props.selectedSigner?.id === signer.id
                    ? "Selected wallet"
                    : "Select wallet"}
                </Text>
                <Address value={signer.address} />
                <Text style={styles.hint}>
                  {signer.type === "seed"
                    ? "Recovery phrase account"
                    : "Imported private-key account"}
                </Text>
              </Pressable>
            ))}
          </View>
        )}
        {props.signers.length > 1 && !props.selectedSigner ? (
          <Text style={styles.warning}>
            Choose the full wallet address to continue.
          </Text>
        ) : null}
      </Field>
      <Field label="Send to">
        {props.contact ? (
          <>
            <Address value={props.contact.address} />
            <Text style={styles.unverified}>
              {props.contact.label} · local label
            </Text>
            <Pressable
              ref={recipientActionRef}
              accessibilityRole="button"
              onPress={props.onClearRecipient}
              style={styles.inlineButton}
            >
              <Text style={styles.inlineText}>Choose another recipient</Text>
            </Pressable>
          </>
        ) : (
          <>
            <TextInput
              accessibilityLabel="Recipient EVM address"
              autoCapitalize="none"
              autoCorrect={false}
              onChangeText={props.onSetManualAddress}
              onBlur={() => setRecipientTouched(true)}
              onSubmitEditing={() => amountRef.current?.focus()}
              placeholder="0x…"
              placeholderTextColor={wrenColors.textDisabled}
              returnKeyType="next"
              spellCheck={false}
              style={styles.input}
              value={props.manualAddress}
            />
            <Text style={styles.unverified}>Manual address</Text>
            {props.manualCanonicalAddress ? (
              <Address value={props.manualCanonicalAddress} />
            ) : null}
            <Pressable
              ref={recipientActionRef}
              accessibilityRole="button"
              onPress={props.onOpenContacts}
              style={styles.secondaryButton}
            >
              <Text style={styles.secondaryText}>Choose saved contact</Text>
            </Pressable>
          </>
        )}
        {!props.recipientValid && recipientTouched ? (
          <Text accessibilityRole="alert" style={styles.warning}>
            {props.manualAddress.trim().length > 0
              ? "Enter a valid, nonzero EVM address."
              : "Enter a full EVM address or choose a saved contact."}
          </Text>
        ) : null}
      </Field>
      <Field label="Amount">
        <TextInput
          ref={amountRef}
          accessibilityLabel={`Amount in ${props.chain.nativeCurrency.symbol}`}
          autoCorrect={false}
          inputMode="decimal"
          keyboardType="decimal-pad"
          onChangeText={props.onAmountChange}
          onBlur={() => setAmountTouched(true)}
          onSubmitEditing={() => {
            setAmountTouched(true);
            if (props.canReview) props.onReview();
          }}
          placeholder="0"
          placeholderTextColor={wrenColors.textDisabled}
          returnKeyType="done"
          style={styles.input}
          value={props.amountDecimal}
        />
        <Text accessibilityLiveRegion="polite" style={styles.hint}>
          Available: {props.balanceText}
        </Text>
        {amountTouched &&
        props.amountBaseUnits !== undefined &&
        props.amountBaseUnits === 0n ? (
          <Text accessibilityRole="alert" style={styles.warning}>
            Amount must be greater than zero.
          </Text>
        ) : null}
        {amountTouched && props.amountInvalid ? (
          <Text accessibilityRole="alert" style={styles.warning}>
            Enter a valid amount for this network.
          </Text>
        ) : null}
        {amountTouched && props.amountExceedsBalance ? (
          <Text accessibilityRole="alert" style={styles.warning}>
            Amount is greater than the known balance.
          </Text>
        ) : null}
        {props.balanceUnavailable ? (
          <>
            <Text accessibilityRole="alert" style={styles.warning}>
              Balance is unavailable, so review cannot continue.
            </Text>
            <Pressable
              accessibilityRole="button"
              onPress={props.onRefreshBalance}
              style={styles.inlineButton}
            >
              <Text style={styles.inlineText}>Refresh balance</Text>
            </Pressable>
          </>
        ) : null}
      </Field>
      <WrenButton
        accessibilityHint="Build a read-only transfer review"
        busy={props.loading}
        busyLabel="Building review…"
        disabled={!props.canReview}
        label="Review transfer"
        onPress={props.onReview}
        style={styles.primaryButton}
      />
    </>
  );
});

function ContactPicker({
  contacts,
  onChoose,
  onClose,
  onShown,
  open,
}: {
  readonly contacts: readonly Contact[];
  readonly onChoose: (contact: Contact) => void;
  readonly onClose: () => void;
  readonly onShown: () => void;
  readonly open: boolean;
}) {
  const titleRef = useRef<React.ElementRef<typeof Text>>(null);
  const reduceMotion = useWrenReducedMotion();

  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(() => {
      const node = findNodeHandle(titleRef.current);
      if (node !== null) AccessibilityInfo.setAccessibilityFocus(node);
    }, 0);
    return () => clearTimeout(timer);
  }, [open]);

  return (
    <Modal
      animationType={reduceMotion ? "none" : "slide"}
      onRequestClose={onClose}
      onShow={onShown}
      statusBarTranslucent
      transparent
      visible={open}
    >
      <SafeAreaView style={styles.modalSafeArea}>
        <KeyboardAvoidingView
          behavior={Platform.OS === "ios" ? "padding" : undefined}
          style={styles.modalBackdrop}
        >
          <View
            accessibilityViewIsModal
            importantForAccessibility="yes"
            style={styles.modal}
          >
            <Text
              ref={titleRef}
              accessible
              accessibilityRole="header"
              style={styles.modalTitle}
            >
              Saved contacts
            </Text>
            <Text style={styles.modalBody}>
              Names are local labels. Confirm the full address.
            </Text>
            <FlatList
              contentContainerStyle={styles.contactList}
              data={contacts}
              keyExtractor={(contact) => contact.id}
              keyboardShouldPersistTaps="handled"
              ListEmptyComponent={
                <Text style={styles.hint}>No saved contacts.</Text>
              }
              renderItem={({ item }) => (
                <Pressable
                  accessibilityLabel={`${item.label}, ${item.address}, local label, not verified`}
                  accessibilityRole="button"
                  onPress={() => onChoose(item)}
                  style={({ pressed }) => [
                    styles.contactRow,
                    pressed && styles.pressed,
                  ]}
                >
                  <Text style={styles.contactLabel}>{item.label}</Text>
                  <Address value={item.address} />
                </Pressable>
              )}
            />
            <WrenButton
              label="Close"
              onPress={onClose}
              style={styles.modalClose}
              variant="secondary"
            />
          </View>
        </KeyboardAvoidingView>
      </SafeAreaView>
    </Modal>
  );
}

const ReviewTransfer = forwardRef<
  Text,
  {
    readonly loading: boolean;
    readonly onBack: () => void;
    readonly onFinalCheck: () => void;
    readonly review: NativeSendReview;
  }
>(function ReviewTransfer(
  { loading, onBack, onFinalCheck, review },
  headingRef,
) {
  return (
    <>
      <Text ref={headingRef} accessibilityRole="header" style={styles.title}>
        Review transfer
      </Text>
      <Text accessibilityLiveRegion="polite" style={styles.body}>
        Nothing signed or sent.
      </Text>
      <Field label="Network">
        <NetworkIdentity
          chainId={review.chain.id}
          name={review.chain.name}
          symbol={review.chain.currency.symbol}
          testnet={review.chain.testnet}
        />
      </Field>
      <Field label="From">
        <Address value={review.signer.address} />
      </Field>
      <Field label="Send to">
        <Address value={review.recipient.address} />
        {review.recipient.contact ? (
          <Text style={styles.unverified}>
            {review.recipient.contact.label} · local label
          </Text>
        ) : (
          <Text style={styles.unverified}>Manual address</Text>
        )}
      </Field>
      <Field label="Amount">
        <Text style={styles.value}>
          {review.amount.decimal} {review.chain.currency.symbol}
        </Text>
        <Text style={styles.hint}>
          Balance before fees:{" "}
          {amountText(review.balance.baseUnits, review.chain.currency)}
        </Text>
      </Field>
      <Text style={styles.warning}>
        Network fee and final checks are not included yet.
      </Text>
      <WrenButton
        busy={loading}
        busyLabel="Checking…"
        label="View fee and final check"
        onPress={onFinalCheck}
        style={styles.primaryButton}
      />
      <WrenButton
        label="Cancel"
        onPress={onBack}
        style={styles.secondaryButton}
        variant="secondary"
      />
    </>
  );
});

const FinalCheck = forwardRef<
  Text,
  {
    readonly canExecute: boolean;
    readonly evidenceStale: boolean;
    readonly executing: boolean;
    readonly loading: boolean;
    readonly onBack: () => void;
    readonly onDone: () => void;
    readonly onExecute: () => void;
    readonly onRetry: () => void;
    readonly preflight: NativeTransferPreflight;
    readonly signingAvailable: boolean;
  }
>(function FinalCheck(
  {
    canExecute,
    evidenceStale,
    executing,
    loading,
    onBack,
    onDone,
    onExecute,
    onRetry,
    preflight,
    signingAvailable,
  },
  headingRef,
) {
  const totalText = amountText(preflight.maximumCost, preflight.chain.currency);
  const pricedValueStyle = evidenceStale
    ? [styles.value, styles.staleValue]
    : styles.value;
  const checkedAt = dateText(preflight.evidence.evaluatedAtMs);
  return (
    <>
      <Text ref={headingRef} accessibilityRole="header" style={styles.title}>
        Fee and final check
      </Text>
      {signingAvailable ? (
        <Text style={styles.body}>
          Continue to secure review to approve or reject this transfer.
        </Text>
      ) : (
        <Text accessibilityRole="alert" style={styles.warning}>
          Final check unavailable. Native signing is gated for this build or
          device.
        </Text>
      )}
      {evidenceStale ? (
        <Text
          accessibilityLiveRegion="assertive"
          accessibilityRole="alert"
          style={styles.error}
        >
          This review is stale. Fees and balance may have changed.
        </Text>
      ) : null}
      {loading ? (
        <Text accessibilityLiveRegion="polite" style={styles.body}>
          Checking fee and balance…
        </Text>
      ) : null}
      <Field label="Network">
        <NetworkIdentity
          chainId={preflight.chain.id}
          name={preflight.chain.name}
          symbol={preflight.chain.currency.symbol}
          testnet={preflight.chain.testnet}
        />
      </Field>
      <Field label="From">
        <Address value={preflight.signer.address} />
      </Field>
      <Field label="Send to">
        <Address value={preflight.recipient.address} />
        {preflight.recipient.contact ? (
          <Text style={styles.unverified}>
            {preflight.recipient.contact.label} · local label
          </Text>
        ) : (
          <Text style={styles.unverified}>Manual address</Text>
        )}
      </Field>
      <Field label="Amount">
        <Text style={styles.value}>
          {amountText(preflight.amount.baseUnits, preflight.chain.currency)}
        </Text>
      </Field>
      <Field label="Maximum network fee">
        <Text style={pricedValueStyle}>
          {amountText(preflight.maximumFee, preflight.chain.currency)}
        </Text>
        {evidenceStale ? (
          <Text style={styles.hint}>Last checked: {checkedAt}</Text>
        ) : null}
      </Field>
      <Field label="Maximum total">
        <Text style={pricedValueStyle}>{totalText}</Text>
        {evidenceStale ? (
          <Text style={styles.hint}>Last checked: {checkedAt}</Text>
        ) : null}
      </Field>
      <Field label="Balance after maximum total">
        <Text style={pricedValueStyle}>
          {amountText(preflight.remainingBalance, preflight.chain.currency)}
        </Text>
        {evidenceStale ? (
          <Text style={styles.hint}>Last checked: {checkedAt}</Text>
        ) : null}
      </Field>
      <Field label="Account sequence / nonce">
        <Text style={styles.mono}>
          {preflight.evidence.nonces.anchored.toString()}
        </Text>
      </Field>
      <Field label="Valid until">
        <Text style={styles.value}>
          {dateText(preflight.evidence.expiresAtMs)}
        </Text>
        <Text style={styles.hint}>
          Last checked: {dateText(preflight.evidence.evaluatedAtMs)}
        </Text>
      </Field>
      {preflight.risks.length > 0 ? (
        <Field label="Risks">
          {preflight.risks.map((risk) => (
            <Text key={risk} style={styles.warning}>
              {riskText(risk)}
            </Text>
          ))}
        </Field>
      ) : null}
      {evidenceStale ? (
        <>
          <WrenButton
            accessibilityHint="Run fresh fee, balance, and simulation checks. Nothing will be signed or sent"
            busy={loading}
            busyLabel="Checking…"
            label="Retry final check"
            onPress={onRetry}
            style={styles.primaryButton}
          />
          <WrenButton
            label="Done"
            onPress={onDone}
            style={styles.secondaryButton}
            variant="secondary"
          />
        </>
      ) : (
        <>
          <WrenButton
            accessibilityHint="Rebuilds current evidence, then opens native review. Approval happens in the secure review"
            busy={executing}
            busyLabel="Opening secure review…"
            disabled={!canExecute}
            label="Continue to secure review"
            onPress={onExecute}
            style={styles.primaryButton}
          />
          <WrenButton
            label="Back to review"
            onPress={onBack}
            style={styles.secondaryButton}
            variant="secondary"
          />
          <WrenButton
            label="Done"
            onPress={onDone}
            style={styles.secondaryButton}
            variant="secondary"
          />
        </>
      )}
    </>
  );
});

const TransferOutcome = forwardRef<
  Text,
  {
    readonly onDone: () => void;
    readonly onViewActivity: () => void;
    readonly outcome: TransferOutcomeState;
  }
>(function TransferOutcome({ onDone, onViewActivity, outcome }, headingRef) {
  const content =
    outcome.outcome === "submitted"
      ? {
          title: "Submitted",
          message: "Submitted to the network.",
          tone: "polite" as const,
        }
      : outcome.outcome === "uncertain"
        ? {
            title: "Submission uncertain",
            message:
              "The signed request may have been sent. Check the exact transaction hash and status before retrying.",
            tone: "assertive" as const,
          }
        : {
            title: "Signed, not submitted",
            message:
              "Current network or configuration prevented submission, or the request was cancelled.",
            tone: "assertive" as const,
          };
  return (
    <>
      <Text ref={headingRef} accessibilityRole="header" style={styles.title}>
        {content.title}
      </Text>
      <Text
        accessibilityLiveRegion={content.tone}
        {...(content.tone === "assertive"
          ? { accessibilityRole: "alert" as const }
          : {})}
        style={content.tone === "assertive" ? styles.warning : styles.body}
      >
        {content.message}
      </Text>
      {outcome.operation.hash ? (
        <Field label="Transaction hash">
          <Address value={outcome.operation.hash} />
        </Field>
      ) : null}
      <WrenButton
        label="View in Activity"
        onPress={onViewActivity}
        style={styles.primaryButton}
      />
      <WrenButton
        label="Done"
        onPress={onDone}
        style={styles.secondaryButton}
        variant="secondary"
      />
    </>
  );
});

function Field({
  children,
  label,
}: {
  readonly children: React.ReactNode;
  readonly label: string;
}) {
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      {children}
    </View>
  );
}

function NetworkIdentity({
  chainId,
  name,
  symbol,
  testnet,
}: {
  readonly chainId: string;
  readonly name: string;
  readonly symbol: string;
  readonly testnet: boolean;
}) {
  return (
    <View
      accessible
      accessibilityLabel={`${name}, ${symbol}, ${chainId}${testnet ? ", test network" : ""}`}
      style={styles.networkIdentity}
    >
      <AssetMark chainId={chainId} native showChain={false} symbol={symbol} />
      <View style={styles.networkCopy}>
        <Text style={styles.value}>{name}</Text>
        <Text style={styles.networkMetadata}>
          {symbol} · {chainId}
          {testnet ? " · Test network" : ""}
        </Text>
      </View>
    </View>
  );
}

function Address({ value }: { readonly value: string }) {
  return (
    <Text selectable style={styles.address}>
      {value}
    </Text>
  );
}

const styles = StyleSheet.create({
  safeArea: { backgroundColor: "transparent", flex: 1 },
  screen: { flex: 1 },
  header: {
    alignItems: "center",
    borderBottomColor: wrenColors.borderSubtle,
    borderBottomWidth: 1,
    flexDirection: "row",
    justifyContent: "space-between",
    minHeight: 48,
    paddingHorizontal: wrenSpace[3],
  },
  headerButton: {
    alignItems: "flex-start",
    justifyContent: "center",
    minHeight: 48,
    width: 48,
  },
  headerTitle: {
    ...wrenTextStyles.small,
    color: wrenColors.textPrimary,
    flex: 1,
    flexShrink: 1,
    fontFamily: wrenFonts.uiSemibold,
    paddingHorizontal: 4,
    textAlign: "center",
  },
  headerSpacer: { width: 48 },
  content: {
    paddingBottom: wrenSpace[12],
    paddingHorizontal: wrenSpace[5],
    paddingTop: wrenSpace[2],
  },
  centered: { flex: 1, justifyContent: "center", padding: wrenSpace[6] },
  title: wrenTextStyles.title,
  body: {
    ...wrenTextStyles.body,
    color: wrenColors.textSecondary,
    marginTop: wrenSpace[2],
  },
  label: {
    ...wrenTextStyles.small,
    color: wrenColors.textMuted,
    fontFamily: wrenFonts.uiMedium,
    marginBottom: wrenSpace[2],
  },
  value: {
    ...wrenTextStyles.body,
    color: wrenColors.textPrimary,
    fontFamily: wrenFonts.uiMedium,
  },
  staleValue: { color: wrenColors.textMuted },
  mono: {
    ...wrenTextStyles.mono,
    marginTop: wrenSpace[1],
  },
  address: {
    ...wrenTextStyles.mono,
    color: wrenColors.textPrimary,
    marginTop: wrenSpace[1],
  },
  field: {
    borderBottomColor: wrenColors.borderSubtle,
    borderBottomWidth: 1,
    marginTop: wrenSpace[5],
    paddingBottom: wrenSpace[4],
  },
  hint: {
    ...wrenTextStyles.small,
    color: wrenColors.textTertiary,
    marginTop: wrenSpace[2],
  },
  warning: {
    ...wrenTextStyles.small,
    color: wrenColors.warning,
    marginTop: wrenSpace[2],
  },
  error: {
    ...wrenTextStyles.small,
    color: wrenColors.danger,
    marginBottom: wrenSpace[3],
  },
  notice: {
    ...wrenTextStyles.small,
    color: wrenColors.textSecondary,
    marginBottom: wrenSpace[3],
  },
  unverified: {
    ...wrenTextStyles.caption,
    color: wrenColors.textMuted,
    marginTop: wrenSpace[2],
  },
  input: {
    backgroundColor: wrenColors.inset,
    borderColor: wrenColors.border,
    borderRadius: wrenRadii.input,
    borderWidth: 1,
    color: wrenColors.textPrimary,
    fontFamily: wrenFonts.monoRegular,
    fontSize: 14,
    minHeight: 48,
    paddingHorizontal: wrenSpace[3],
    paddingVertical: wrenSpace[2],
  },
  primaryButton: {
    marginTop: wrenSpace[6],
  },
  secondaryButton: {
    alignItems: "center",
    borderColor: wrenColors.borderStrong,
    borderRadius: wrenRadii.control,
    borderWidth: 1,
    justifyContent: "center",
    marginTop: wrenSpace[2],
    minHeight: 48,
    paddingHorizontal: wrenSpace[4],
  },
  secondaryText: {
    ...wrenTextStyles.small,
    color: wrenColors.textPrimary,
    fontFamily: wrenFonts.uiSemibold,
  },
  inlineButton: {
    alignSelf: "flex-start",
    justifyContent: "center",
    minHeight: 48,
    marginTop: wrenSpace[2],
  },
  inlineText: {
    ...wrenTextStyles.small,
    color: wrenColors.gold,
    fontFamily: wrenFonts.uiSemibold,
  },
  accountChoice: {
    backgroundColor: wrenColors.inset,
    borderColor: wrenColors.border,
    borderRadius: wrenRadii.control,
    borderWidth: 1,
    marginTop: wrenSpace[2],
    minHeight: 48,
    padding: wrenSpace[3],
  },
  accountChoiceSelected: {
    backgroundColor: wrenColors.goldSoft,
    borderColor: wrenColors.gold,
  },
  choiceTitle: {
    ...wrenTextStyles.small,
    color: wrenColors.textSecondary,
    fontFamily: wrenFonts.uiSemibold,
    marginBottom: wrenSpace[1],
  },
  pressed: { opacity: 0.72 },
  networkIdentity: {
    alignItems: "center",
    flexDirection: "row",
    gap: wrenSpace[3],
    minHeight: 48,
  },
  networkCopy: { flex: 1 },
  networkMetadata: {
    ...wrenTextStyles.caption,
    color: wrenColors.textMuted,
    marginTop: 2,
  },
  modalSafeArea: {
    backgroundColor: "rgba(2, 4, 3, 0.78)",
    flex: 1,
  },
  modalBackdrop: {
    flex: 1,
    justifyContent: "flex-end",
  },
  modal: {
    ...wrenShadows.raised,
    backgroundColor: wrenColors.panel,
    borderColor: wrenColors.border,
    borderTopLeftRadius: wrenRadii.emphasized,
    borderTopRightRadius: wrenRadii.emphasized,
    borderWidth: 1,
    maxHeight: "82%",
    padding: wrenSpace[5],
    paddingBottom: wrenSpace[4],
    width: "100%",
  },
  modalTitle: wrenTextStyles.title,
  modalBody: {
    ...wrenTextStyles.small,
    color: wrenColors.textTertiary,
    marginTop: wrenSpace[2],
  },
  contactList: { paddingTop: wrenSpace[3] },
  contactRow: {
    borderBottomColor: wrenColors.borderSubtle,
    borderBottomWidth: 1,
    minHeight: 64,
    paddingVertical: wrenSpace[3],
  },
  contactLabel: {
    ...wrenTextStyles.body,
    color: wrenColors.textPrimary,
    fontFamily: wrenFonts.uiMedium,
  },
  modalClose: { marginTop: wrenSpace[3] },
});
