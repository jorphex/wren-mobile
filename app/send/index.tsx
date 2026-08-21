import type { BarcodeScanningResult } from "expo-camera";
import * as Clipboard from "expo-clipboard";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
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
import { compactContactOutsideWrenStatus } from "../../src/application/contactProvenancePresentation";
import { searchContacts } from "../../src/application/contactSearch";
import {
  buildNativeSendReview,
  type NativeSendReviewRequest,
} from "../../src/application/nativeSendReview";
import {
  buildNativeTransferPreflight,
  NativeTransferPreflightAuthorityError,
} from "../../src/application/nativeTransferPreflight";
import {
  buildNativeMax,
  revalidateNativeMaxForPreflight,
} from "../../src/application/nativeMax";
import {
  buildProductionErc20TransferPreflight,
  Erc20TransferExecutionError,
} from "../../src/application/erc20TransferExecution";
import {
  cancelProductionTransactionExecution,
  executeAndSubmitErc20Transfer,
  executeAndSubmitNativeTransfer,
} from "../../src/application/transactionExecutionRuntime.native";
import {
  assetPortfolioTokenDefinition,
  formatAssetAmount,
} from "../../src/application/assetPortfolio";
import { useAssetPortfolio } from "../../src/application/useAssetPortfolio";
import { useNativeBalance } from "../../src/application/useNativeBalance";
import { useVaultLifecycle } from "../../src/application/useVaultLifecycle";
import { AssetMark } from "../../src/components/assets/AssetMark";
import {
  MASKED_BALANCE_VALUE,
  useBalancePrivacyPresentation,
} from "../../src/components/assets/useBalancePrivacyPresentation";
import { WrenBackground } from "../../src/components/WrenBackground";
import { WrenButton } from "../../src/components/WrenButton";
import { WrenCameraScanner } from "../../src/components/WrenCameraScanner";
import { WrenIcon } from "../../src/components/WrenIcon";
import { WrenInput } from "../../src/components/WrenInput";
import { RecentRecipientSuggestions } from "../../src/components/recipients/RecentRecipientSuggestions";
import { WrenStateView } from "../../src/components/WrenStateView";
import { useSingleAction } from "../../src/components/useSingleAction";
import { useSingleNavigation } from "../../src/components/useSingleNavigation";
import type { SecretAccount } from "../../src/domain/account";
import { formatBaseUnits } from "../../src/domain/balance";
import type { EvmChainConfig } from "../../src/domain/chain";
import type { Contact } from "../../src/domain/contact";
import type { NativeTransferPreflight } from "../../src/domain/nativeTransferPreflight";
import type { Erc20TransferPreflight } from "../../src/domain/erc20TransferPreflight";
import type { NativeMaxQuote } from "../../src/domain/nativeMaxQuote";
import {
  parseSendRouteAsset,
  type SendRouteAsset,
} from "../../src/domain/sendRouteAsset";
import {
  parseNativeSendAmount,
  type NativeSendReview,
} from "../../src/domain/send";
import {
  classifyManualRecipientInput,
  resolveSendRecipient,
  type ResolvedSendRecipient,
} from "../../src/application/sendRecipient";
import {
  createEnsResolutionController,
  reResolveEnsObservation,
  resolveEnsName,
  type EnsResolutionObservation,
} from "../../src/application/ensResolution";
import {
  matchAddressQrChain,
  parseAddressQr,
  type AddressQrChainMatch,
  type ParsedAddressQr,
} from "../../src/domain/addressQr";
import { addressQrRejectionCopy } from "../../src/components/send/addressScanCopy";
import { networkPresentationName } from "../../src/design/networkPresentation";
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
const NO_BALANCE_PRIVACY_SCOPES = Object.freeze([]);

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
  /** Configured names make scanned chain mismatches understandable without CAIP IDs. */
  readonly chains: readonly EvmChainConfig[];
  readonly contacts: readonly Contact[];
}

type ManualRecipientProvenance = "manual" | "scanned" | "ens";
type RecipientStatus = "empty" | "typing" | "resolving" | "resolved" | "error";
type RecipientError = "invalid" | "ens-no-record" | "ens-unavailable";

function amountText(
  value: bigint,
  currency: Readonly<{ decimals: number; symbol: string }>,
): string {
  return `${formatBaseUnits(value, currency.decimals)} ${currency.symbol}`;
}

function dateText(value: number): string {
  return new Date(value).toLocaleString();
}

function contactProvenance(contact: Contact): string {
  return compactContactOutsideWrenStatus(contact.checkedOutsideWrenAt);
}

function sameRecipient(
  left: ResolvedSendRecipient,
  right: ResolvedSendRecipient,
): boolean {
  return (
    left.kind === right.kind &&
    left.address === right.address &&
    (left.kind !== "contact" ||
      (right.kind === "contact" &&
        left.contactId === right.contactId &&
        left.contactUpdatedAt === right.contactUpdatedAt))
  );
}

function ensFailureKind(error: unknown): RecipientError {
  return error instanceof Error && error.message === "ENS name has no address"
    ? "ens-no-record"
    : "ens-unavailable";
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
  const params = useLocalSearchParams<{
    asset?: string | string[];
    chainId?: string | string[];
    contractAddress?: string | string[];
  }>();
  const navigateOnce = useSingleNavigation();
  const contactPickerFlight = useSingleAction();
  const scanFlight = useSingleAction();
  const [publicState, setPublicState] = useState<PublicState>();
  const [publicError, setPublicError] = useState<string>();
  const [manualAddress, setManualAddress] = useState("");
  const [manualRecipientProvenance, setManualRecipientProvenance] =
    useState<ManualRecipientProvenance>("manual");
  const [ensObservation, setEnsObservation] =
    useState<EnsResolutionObservation>();
  const [recipientStatus, setRecipientStatus] =
    useState<RecipientStatus>("empty");
  const [recipientError, setRecipientError] = useState<RecipientError>();
  const [ensResolutionRevision, setEnsResolutionRevision] = useState(0);
  const [contactId, setContactId] = useState<string>();
  const [amountDecimal, setAmountDecimal] = useState("");
  const [contactPickerOpen, setContactPickerOpen] = useState(false);
  const [scanOpen, setScanOpen] = useState(false);
  const [scannedMismatch, setScannedMismatch] = useState<
    Extract<AddressQrChainMatch, { kind: "chain-mismatch" }> | undefined
  >(undefined);
  const [scanError, setScanError] = useState<string>();
  const [scannedFormat, setScannedFormat] =
    useState<ParsedAddressQr["format"]>();
  const [copyFeedback, setCopyFeedback] = useState(false);
  const [stage, setStage] = useState<Stage>("new");
  const [reviewRequest, setReviewRequest] = useState<NativeSendReviewRequest>();
  const [review, setReview] = useState<NativeSendReview>();
  const [reviewRecipientProvenance, setReviewRecipientProvenance] =
    useState<string>();
  const [preflight, setPreflight] = useState<NativeTransferPreflight>();
  const [maxQuote, setMaxQuote] = useState<NativeMaxQuote>();
  const [loading, setLoading] = useState<
    "max" | "review" | "preflight" | "execution"
  >();
  const [message, setMessage] = useState<SendMessage>();
  const [executionOutcome, setExecutionOutcome] =
    useState<TransferOutcomeState>();
  const [evidenceStale, setEvidenceStale] = useState(false);
  const loadGeneration = useRef(0);
  const requestGeneration = useRef(0);
  const activeRouter = useRef<RpcRouter | undefined>(undefined);
  const ensRevalidationAbort = useRef<AbortController | undefined>(undefined);
  const maxAmountDerived = useRef(false);
  const executionAbort = useRef<AbortController | undefined>(undefined);
  const focused = useRef(false);
  const [isFocused, setIsFocused] = useState(false);
  const scanConsumed = useRef(false);
  const scanGeneration = useRef(0);
  const copyFeedbackTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const stageHeading = useRef<Text>(null);
  const vault = useVaultLifecycle(database);
  const privacy = useBalancePrivacyPresentation(
    database,
    NO_BALANCE_PRIVACY_SCOPES,
  );
  const ensController = useMemo(() => createEnsResolutionController(), []);

  const routeAsset = useMemo(() => {
    return parseSendRouteAsset({
      asset: params.asset,
      chainId: params.chainId,
      contractAddress: params.contractAddress,
    });
  }, [params.asset, params.chainId, params.contractAddress]);

  useEffect(() => () => ensController.dispose(), [ensController]);

  useEffect(
    () => () => {
      if (copyFeedbackTimer.current) clearTimeout(copyFeedbackTimer.current);
    },
    [],
  );

  useEffect(() => {
    ensController.withdraw();
    if (!publicState || contactId) return;
    const input = classifyManualRecipientInput(manualAddress);
    if (input.kind !== "ens") return;
    ensController.schedule<EnsResolutionObservation>({
      candidate: input.name,
      onRejected: (error) => {
        setEnsObservation(undefined);
        setRecipientError(ensFailureKind(error));
        setRecipientStatus("error");
      },
      onResolved: (observation) => {
        setEnsObservation(observation);
        setManualRecipientProvenance("ens");
        setRecipientStatus("resolved");
      },
      resolve: (candidate, signal) =>
        resolveEnsName(database, candidate, signal),
    });
  }, [
    contactId,
    database,
    ensController,
    ensResolutionRevision,
    manualAddress,
    publicState,
  ]);

  const selectedSigner = publicState?.signer;
  const selectedContact = useMemo(
    () => publicState?.contacts.find((contact) => contact.id === contactId),
    [contactId, publicState?.contacts],
  );
  const nativeBalance = useNativeBalance(
    selectedSigner,
    publicState?.chain,
    Boolean(publicState) && routeAsset.kind === "native",
  );

  const cancelRequests = useCallback(() => {
    requestGeneration.current += 1;
    activeRouter.current?.cancelPending();
    activeRouter.current = undefined;
    ensRevalidationAbort.current?.abort();
    ensRevalidationAbort.current = undefined;
    const activeExecution = executionAbort.current;
    executionAbort.current = undefined;
    activeExecution?.abort();
    if (activeExecution) {
      void cancelProductionTransactionExecution().catch(() => undefined);
    }
    setLoading(undefined);
  }, []);

  const clearMaxAmount = useCallback(() => {
    setMaxQuote(undefined);
    if (maxAmountDerived.current) {
      maxAmountDerived.current = false;
      setAmountDecimal("");
    }
  }, []);

  const invalidateReview = useCallback(() => {
    cancelRequests();
    setStage("new");
    setReviewRequest(undefined);
    setReview(undefined);
    setReviewRecipientProvenance(undefined);
    setPreflight(undefined);
    clearMaxAmount();
    setExecutionOutcome(undefined);
    setEvidenceStale(false);
    setMessage(undefined);
  }, [cancelRequests, clearMaxAmount]);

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
          chains: registry.chains,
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

  const closeScanner = useCallback(() => {
    scanFlight.release();
    scanGeneration.current += 1;
    scanConsumed.current = true;
    setScanOpen(false);
    setScannedMismatch(undefined);
    setScanError(undefined);
  }, [scanFlight]);

  const openScanner = useCallback(() => {
    scanFlight.run(() => {
      scanGeneration.current += 1;
      scanConsumed.current = false;
      setScannedMismatch(undefined);
      setScanError(undefined);
      setScanOpen(true);
    });
  }, [scanFlight]);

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
      setIsFocused(true);
      invalidateReview();
      setPublicState(undefined);
      const subscription = AppState.addEventListener("change", (nextState) => {
        if (nextState !== "active") {
          loadGeneration.current += 1;
          invalidateReview();
          closeContactPicker();
          closeScanner();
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
        setIsFocused(false);
        subscription.remove();
        unsubscribeAccount();
        unsubscribeChain();
        loadGeneration.current += 1;
        closeContactPicker();
        invalidateReview();
        setPublicState(undefined);
      };
    }, [closeContactPicker, closeScanner, invalidateReview, loadPublicData]),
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
    if (!maxQuote) return;
    const delay = Math.max(0, maxQuote.evidence.expiresAtMs - Date.now());
    const timer = setTimeout(() => {
      cancelRequests();
      if (maxAmountDerived.current) {
        maxAmountDerived.current = false;
        setAmountDecimal("");
      }
      setMaxQuote(undefined);
      setStage("new");
      setReviewRequest(undefined);
      setReview(undefined);
      setReviewRecipientProvenance(undefined);
      setPreflight(undefined);
      setExecutionOutcome(undefined);
      setEvidenceStale(false);
      setMessage({
        text: "Max quote expired. Calculate Max again.",
        tone: "error",
      });
    }, delay);
    return () => clearTimeout(timer);
  }, [cancelRequests, maxQuote]);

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
      if (manualRecipientProvenance === "ens" && ensObservation) {
        return resolveSendRecipient(
          { kind: "address", address: ensObservation.address },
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
  }, [
    contactId,
    ensObservation,
    manualAddress,
    manualRecipientProvenance,
    publicState,
  ]);

  const withdrawEnsResolution = useCallback(() => {
    ensController.withdraw();
    if (recipientStatus === "resolving") setRecipientStatus("typing");
  }, [ensController, recipientStatus]);

  const resumeEnsResolution = useCallback(() => {
    if (contactId || recipientStatus === "resolved") return;
    if (classifyManualRecipientInput(manualAddress).kind === "ens") {
      setRecipientStatus("resolving");
      setEnsResolutionRevision((current) => current + 1);
    }
  }, [contactId, manualAddress, recipientStatus]);

  const revalidateEnsForAdmission = useCallback(async (): Promise<boolean> => {
    if (manualRecipientProvenance !== "ens" || !ensObservation) return true;
    const controller = new AbortController();
    ensRevalidationAbort.current = controller;
    try {
      const comparison = await reResolveEnsObservation(
        ensObservation,
        (name, signal) => resolveEnsName(database, name, signal),
        controller.signal,
      );
      return comparison.kind === "unchanged";
    } catch {
      return false;
    } finally {
      if (ensRevalidationAbort.current === controller) {
        ensRevalidationAbort.current = undefined;
      }
    }
  }, [database, ensObservation, manualRecipientProvenance]);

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
  const copyResolvedRecipient = useCallback(async () => {
    if (!resolvedRecipient) return;
    try {
      await Clipboard.setStringAsync(resolvedRecipient.address);
      setCopyFeedback(true);
      if (copyFeedbackTimer.current) clearTimeout(copyFeedbackTimer.current);
      copyFeedbackTimer.current = setTimeout(
        () => setCopyFeedback(false),
        1_800,
      );
    } catch {
      setMessage({ text: "Could not copy the full address.", tone: "error" });
    }
  }, [resolvedRecipient]);
  const amountInvalid =
    amountDecimal.trim().length > 0 && amountBaseUnits === undefined;
  const amountExceedsBalance =
    balanceKnown &&
    amountBaseUnits !== undefined &&
    amountBaseUnits > nativeBalance.balance.baseUnits;
  const canReview =
    Boolean(selectedSigner) &&
    Boolean(resolvedRecipient) &&
    recipientStatus === "resolved" &&
    amountBaseUnits !== undefined &&
    amountBaseUnits > 0n &&
    balanceKnown &&
    amountBaseUnits <= nativeBalance.balance.baseUnits;
  const renderedScanGeneration = scanGeneration.current;

  const buildMax = useCallback(async () => {
    if (!publicState || !selectedSigner || recipientStatus !== "resolved")
      return;
    const recipient = recipientInput();
    if (!recipient) {
      setMessage({
        text: "Enter a recipient before using Max so Wren can check the network fee.",
        tone: "error",
      });
      return;
    }
    cancelRequests();
    const generation = requestGeneration.current;
    clearMaxAmount();
    setLoading("max");
    setMessage(undefined);
    if (!(await revalidateEnsForAdmission())) {
      if (generation === requestGeneration.current && focused.current) {
        setMessage({
          text: "ENS changed or could not be re-resolved on Ethereum Mainnet. Check the full address and try again.",
          tone: "error",
        });
      }
      setLoading(undefined);
      return;
    }
    if (
      generation !== requestGeneration.current ||
      !focused.current ||
      AppState.currentState !== "active"
    )
      return;
    const freshRecipient = recipientInput();
    if (!freshRecipient) return;
    const rpc = new RpcRouter({
      chainId: publicState.chain.id,
      endpoints: publicState.chain.rpcEndpoints,
    });
    activeRouter.current = rpc;
    try {
      const quote = await buildNativeMax(database, rpc, {
        recipient: freshRecipient,
        signerId: selectedSigner.id,
      });
      if (
        generation !== requestGeneration.current ||
        !focused.current ||
        AppState.currentState !== "active"
      )
        return;
      const currentRecipient = recipientInput();
      if (
        !currentRecipient ||
        !sameRecipient(currentRecipient, freshRecipient)
      ) {
        return;
      }
      setAmountDecimal(quote.amountDecimal);
      maxAmountDerived.current = true;
      setMaxQuote(quote);
    } catch {
      if (generation === requestGeneration.current && focused.current) {
        clearMaxAmount();
        setMessage({
          text: "Max could not be calculated. No Max amount was kept.",
          tone: "error",
        });
      }
    } finally {
      if (generation === requestGeneration.current) {
        activeRouter.current = undefined;
        setLoading(undefined);
      }
    }
  }, [
    cancelRequests,
    clearMaxAmount,
    database,
    publicState,
    recipientInput,
    recipientStatus,
    revalidateEnsForAdmission,
    selectedSigner,
  ]);

  const buildReview = useCallback(async () => {
    if (!publicState || !selectedSigner || !canReview) return;
    cancelRequests();
    const generation = requestGeneration.current;
    setLoading("review");
    setMessage(undefined);
    try {
      if (!(await revalidateEnsForAdmission())) {
        if (generation === requestGeneration.current && focused.current) {
          setMessage({
            text: "ENS changed or could not be re-resolved on Ethereum Mainnet. Check the full address and try again.",
            tone: "error",
          });
        }
        return;
      }
      if (
        generation !== requestGeneration.current ||
        !focused.current ||
        AppState.currentState !== "active"
      )
        return;
      const recipient = recipientInput();
      if (!recipient) return;
      const request: NativeSendReviewRequest = Object.freeze({
        signerId: selectedSigner.id,
        recipient,
        amountDecimal,
      });
      const rpc = new RpcRouter({
        chainId: publicState.chain.id,
        endpoints: publicState.chain.rpcEndpoints,
      });
      activeRouter.current = rpc;
      const next = await buildNativeSendReview(database, rpc, request);
      if (
        generation !== requestGeneration.current ||
        !focused.current ||
        AppState.currentState !== "active"
      )
        return;
      setReviewRequest(request);
      setReview(next);
      setReviewRecipientProvenance(
        recipient.kind === "contact"
          ? `${recipient.label} · local label · ${compactContactOutsideWrenStatus(
              publicState.contacts.find(
                (contact) => contact.id === recipient.contactId,
              )?.checkedOutsideWrenAt,
            )}`
          : manualRecipientProvenance === "ens" && ensObservation
            ? `ENS ${ensObservation.name} · resolved on Ethereum Mainnet`
            : manualRecipientProvenance === "scanned"
              ? scannedFormat === "ethereum-uri"
                ? "Scanned address-only Ethereum URI"
                : "Scanned bare address"
              : "Manual address",
      );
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
    ensObservation,
    manualRecipientProvenance,
    scannedFormat,
    revalidateEnsForAdmission,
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
      if (!(await revalidateEnsForAdmission())) {
        if (generation === requestGeneration.current && focused.current) {
          setMessage({
            text: "ENS changed or could not be re-resolved on Ethereum Mainnet. Check the full address and try again.",
            tone: "error",
          });
        }
        return;
      }
      if (
        generation !== requestGeneration.current ||
        !focused.current ||
        AppState.currentState !== "active"
      )
        return;
      const rpc = new RpcRouter({
        chainId: publicState.chain.id,
        endpoints: publicState.chain.rpcEndpoints,
      });
      activeRouter.current = rpc;
      const currentRecipient = recipientInput();
      if (!currentRecipient) return;
      const next = maxQuote
        ? await revalidateNativeMaxForPreflight(
            database,
            rpc,
            maxQuote,
            currentRecipient,
          )
        : await buildNativeTransferPreflight(database, rpc, reviewRequest);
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
        if (maxQuote) {
          invalidateReview();
          setMessage({
            text: "Max quote expired. Calculate Max again.",
            tone: "error",
          });
        } else {
          setMessage({ text: safeFailure(error, true), tone: "error" });
        }
      }
    } finally {
      if (generation === requestGeneration.current) {
        activeRouter.current = undefined;
        setLoading(undefined);
      }
    }
  }, [
    cancelRequests,
    database,
    invalidateReview,
    publicState,
    maxQuote,
    revalidateEnsForAdmission,
    recipientInput,
    reviewRequest,
  ]);

  const backToNew = () => {
    cancelRequests();
    setStage("new");
    setReview(undefined);
    setReviewRecipientProvenance(undefined);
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
      !vault.status.canSignNativeTransfer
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
      if (!(await revalidateEnsForAdmission())) {
        if (generation === requestGeneration.current && focused.current) {
          setMessage({
            text: "ENS changed or could not be re-resolved on Ethereum Mainnet. Check the full address and try again.",
            tone: "error",
          });
        }
        return;
      }
      if (
        generation !== requestGeneration.current ||
        !focused.current ||
        AppState.currentState !== "active"
      )
        return;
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
          text: "The review expired. Run the final check again.",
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
    revalidateEnsForAdmission,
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

  const setManualRecipient = useCallback(
    (value: string) => {
      cancelRequests();
      clearMaxAmount();
      ensController.withdraw();
      setCopyFeedback(false);
      setEnsObservation(undefined);
      setRecipientError(undefined);
      setContactId(undefined);
      setManualRecipientProvenance("manual");
      setScannedFormat(undefined);
      setManualAddress(value);
      if (value.trim().length === 0) {
        setRecipientStatus("empty");
        return;
      }
      const input = classifyManualRecipientInput(value);
      if (input.kind === "invalid") setRecipientError("invalid");
      setRecipientStatus(
        input.kind === "address"
          ? "resolved"
          : input.kind === "ens"
            ? "resolving"
            : "error",
      );
    },
    [cancelRequests, clearMaxAmount, ensController],
  );

  const chooseContact = (contact: Contact) => {
    cancelRequests();
    clearMaxAmount();
    ensController.withdraw();
    setCopyFeedback(false);
    setEnsObservation(undefined);
    setRecipientError(undefined);
    setRecipientStatus("resolved");
    setContactId(contact.id);
    setManualAddress("");
    setManualRecipientProvenance("manual");
    setScannedFormat(undefined);
    closeContactPicker();
  };

  const acceptScannedAddress = useCallback(
    (scanned: ParsedAddressQr) => {
      cancelRequests();
      clearMaxAmount();
      ensController.withdraw();
      setCopyFeedback(false);
      setEnsObservation(undefined);
      setRecipientError(undefined);
      setRecipientStatus("resolved");
      setContactId(undefined);
      setManualRecipientProvenance("scanned");
      setScannedFormat(scanned.format);
      setManualAddress(scanned.address);
      closeScanner();
    },
    [cancelRequests, clearMaxAmount, closeScanner, ensController],
  );

  const processScan = useCallback(
    (data: unknown, generation: number) => {
      if (
        !publicState ||
        scanConsumed.current ||
        generation !== scanGeneration.current ||
        !scanOpen ||
        !focused.current ||
        AppState.currentState !== "active"
      )
        return;
      scanConsumed.current = true;
      const parsed = parseAddressQr(data);
      if (parsed.kind === "rejected") {
        setScanError(addressQrRejectionCopy(parsed.reason));
        return;
      }
      const match = matchAddressQrChain(parsed, publicState.chain.id);
      if (match.kind === "chain-mismatch") {
        setScannedMismatch(match);
        return;
      }
      acceptScannedAddress(match.value);
    },
    [acceptScannedAddress, publicState, scanOpen],
  );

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

  if (routeAsset.kind === "invalid") {
    return (
      <SendCanvas>
        <Header label="Send" onBack={leaveSend} />
        <View style={styles.centered}>
          <WrenStateView
            actionLabel="Back to assets"
            kind="empty"
            message="This token route is invalid. No transfer was created."
            onAction={() => navigateOnce("/assets")}
            title="Invalid token route"
          />
        </View>
      </SendCanvas>
    );
  }

  if (routeAsset.kind === "erc20") {
    if (
      vault.phase !== "ready" ||
      vault.status.qualificationBuild !== true ||
      vault.status.canTransferErc20 !== true
    ) {
      return (
        <SendCanvas>
          <Header label="Send token" onBack={leaveSend} />
          <View style={styles.centered}>
            <WrenStateView
              actionLabel="Back to assets"
              kind="empty"
              message="Token sending is unavailable in this build. No transfer was created."
              onAction={() => navigateOnce("/assets")}
              title="Token sending unavailable"
            />
          </View>
        </SendCanvas>
      );
    }
    return (
      <Erc20SendScreen
        focused={isFocused}
        onDone={leaveSend}
        onViewActivity={() => navigateOnce("/activity")}
        publicState={publicState}
        qualificationBuild={vault.status.qualificationBuild}
        route={routeAsset}
      />
    );
  }

  return (
    <SendCanvas>
      <View
        importantForAccessibility={
          contactPickerOpen || scanOpen ? "no-hide-descendants" : "auto"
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
              amountsHidden={privacy.accountValuesHidden}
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
              canUseMax={
                Boolean(selectedSigner) &&
                Boolean(resolvedRecipient) &&
                recipientStatus === "resolved" &&
                loading === undefined &&
                !privacy.accountValuesHidden
              }
              chain={publicState.chain}
              contact={selectedContact}
              contactPickerOpen={contactPickerOpen}
              scannerOpen={scanOpen}
              loading={loading === "review"}
              manualAddress={manualAddress}
              manualCanonicalAddress={
                resolvedRecipient?.kind === "address"
                  ? resolvedRecipient.address
                  : undefined
              }
              manualRecipientProvenance={manualRecipientProvenance}
              scannedFormat={scannedFormat}
              maxQuote={maxQuote}
              maxPrivacyHidden={privacy.accountValuesHidden}
              onAmountChange={(value) => {
                cancelRequests();
                clearMaxAmount();
                setAmountDecimal(value);
              }}
              onClearRecipient={() => {
                cancelRequests();
                clearMaxAmount();
                ensController.withdraw();
                setCopyFeedback(false);
                setEnsObservation(undefined);
                setRecipientError(undefined);
                setRecipientStatus("empty");
                setContactId(undefined);
                setManualRecipientProvenance("manual");
                setScannedFormat(undefined);
                setManualAddress("");
              }}
              onOpenContacts={openContactPicker}
              onOpenScanner={openScanner}
              onCopyRecipient={() => void copyResolvedRecipient()}
              onRefreshBalance={nativeBalance.refresh}
              onReview={() => void buildReview()}
              onUseMax={() => void buildMax()}
              onSetManualAddress={setManualRecipient}
              recentRecipientSuggestions={
                <RecentRecipientSuggestions
                  accountId={selectedSigner?.id}
                  chainId={publicState.chain.id}
                  database={database}
                  onChoose={setManualRecipient}
                />
              }
              onRecipientBlur={withdrawEnsResolution}
              onRecipientFocus={resumeEnsResolution}
              onSelectSigner={() => undefined}
              recipientValid={Boolean(resolvedRecipient)}
              recipientStatus={recipientStatus}
              recipientError={recipientError}
              recipientCopied={copyFeedback}
              usingMax={loading === "max"}
              ref={stageHeading}
              selectedSigner={selectedSigner}
              signers={[publicState.signer]}
            />
          ) : stage === "review" && review ? (
            <ReviewTransfer
              amountsHidden={privacy.accountValuesHidden}
              loading={loading === "preflight"}
              onBack={backToNew}
              onFinalCheck={() => void buildPreflight()}
              recipientProvenance={reviewRecipientProvenance}
              review={review}
              ref={stageHeading}
            />
          ) : stage === "evidence" && preflight ? (
            <FinalCheck
              amountsHidden={privacy.accountValuesHidden}
              canExecute={
                vault.phase === "ready" &&
                vault.status.canSignNativeTransfer &&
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
              recipientProvenance={reviewRecipientProvenance}
              ref={stageHeading}
              signingAvailable={
                vault.phase === "ready" && vault.status.canSignNativeTransfer
              }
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
        onShown={() => contactPickerFlight.release()}
        open={contactPickerOpen}
      />
      <AddressScanSheet
        error={scanError}
        focused={isFocused}
        mismatch={scannedMismatch}
        onCancel={closeScanner}
        onCameraError={() => {
          scanConsumed.current = true;
          setScanError(
            "Camera preview could not be started. Close the scanner and try again.",
          );
        }}
        onLifecycleInactive={() => {
          scanConsumed.current = true;
        }}
        onScan={(result) => processScan(result.data, renderedScanGeneration)}
        onTryAgain={() => {
          scanConsumed.current = false;
          setScannedMismatch(undefined);
          setScanError(undefined);
        }}
        onShown={() => scanFlight.release()}
        open={scanOpen}
        selectedNetworkName={networkPresentationName(
          publicState.chain.id,
          publicState.chain.name,
        )}
        scannedNetworkName={(chainId) => {
          const configured = publicState.chains.find(
            (chain) => chain.id === chainId,
          );
          return networkPresentationName(
            chainId,
            configured?.name ?? "another network",
          );
        }}
      />
    </SendCanvas>
  );
}

function Erc20SendScreen({
  focused,
  onDone,
  onViewActivity,
  publicState,
  qualificationBuild,
  route,
}: {
  readonly focused: boolean;
  readonly onDone: () => void;
  readonly onViewActivity: () => void;
  readonly publicState: PublicState;
  /** Native-attested build identity; never a caller-controlled product flag. */
  readonly qualificationBuild: boolean;
  readonly route: Extract<SendRouteAsset, { readonly kind: "erc20" }>;
}) {
  const database = useSQLiteContext();
  const portfolio = useAssetPortfolio(database);
  const privacy = useBalancePrivacyPresentation(
    database,
    NO_BALANCE_PRIVACY_SCOPES,
  );
  const contactFlight = useSingleAction();
  const scanFlight = useSingleAction();
  const ensController = useMemo(() => createEnsResolutionController(), []);
  const [contactId, setContactId] = useState<string>();
  const [recipientText, setRecipientText] = useState("");
  const [recipientSource, setRecipientSource] =
    useState<ManualRecipientProvenance>("manual");
  const [ensObservation, setEnsObservation] =
    useState<EnsResolutionObservation>();
  const [recipientStatus, setRecipientStatus] =
    useState<RecipientStatus>("empty");
  const [recipientError, setRecipientError] = useState<RecipientError>();
  const [amountDecimal, setAmountDecimal] = useState("");
  const [preflight, setPreflight] = useState<Erc20TransferPreflight>();
  const [outcome, setOutcome] = useState<TransferOutcomeState>();
  const [message, setMessage] = useState<SendMessage>();
  const [loading, setLoading] = useState<"review" | "execution">();
  const [contactOpen, setContactOpen] = useState(false);
  const [scanOpen, setScanOpen] = useState(false);
  const [scanError, setScanError] = useState<string>();
  const [scanMismatch, setScanMismatch] = useState<
    Extract<AddressQrChainMatch, { kind: "chain-mismatch" }> | undefined
  >();
  const generation = useRef(0);
  const router = useRef<RpcRouter | undefined>(undefined);
  const execution = useRef<AbortController | undefined>(undefined);
  const ensAdmission = useRef<AbortController | undefined>(undefined);
  const appIsActive = useRef(AppState.currentState === "active");
  const scanConsumed = useRef(false);
  const heading = useRef<Text>(null);

  const token = useMemo(() => {
    if (
      portfolio.phase !== "ready" ||
      portfolio.portfolio.chain.id !== route.chainId
    )
      return undefined;
    const candidate = portfolio.portfolio.tokens.find((entry) => {
      const definition = assetPortfolioTokenDefinition(entry);
      return (
        definition.chainId === route.chainId &&
        definition.contractAddress === route.contractAddress
      );
    });
    if (!candidate) return undefined;
    return Object.freeze({
      definition: assetPortfolioTokenDefinition(candidate),
      balance: candidate.balance,
    });
  }, [portfolio, route.chainId, route.contractAddress]);
  const selectedContact = publicState.contacts.find(
    (contact) => contact.id === contactId,
  );

  const cancel = useCallback(() => {
    generation.current += 1;
    router.current?.cancelPending();
    router.current = undefined;
    const activeExecution = execution.current;
    activeExecution?.abort();
    execution.current = undefined;
    if (activeExecution) {
      // The secure native review may remain presented as the app backgrounds.
      // Invalidate the matching native session so a late result is never used.
      void cancelProductionTransactionExecution().catch(() => undefined);
    }
    ensAdmission.current?.abort();
    ensAdmission.current = undefined;
    setLoading(undefined);
  }, []);

  useEffect(
    () => () => {
      cancel();
      ensController.dispose();
    },
    [cancel, ensController],
  );

  useEffect(() => {
    appIsActive.current = AppState.currentState === "active";
    const subscription = AppState.addEventListener("change", (nextState) => {
      appIsActive.current = nextState === "active";
      if (appIsActive.current) return;
      // Priced evidence is foreground-bound. A background transition discards
      // it and interrupts any native review owned by this screen.
      cancel();
      setPreflight(undefined);
      setMessage(undefined);
    });
    return () => subscription.remove();
  }, [cancel]);

  useEffect(() => {
    ensController.withdraw();
    if (contactId) return;
    const classified = classifyManualRecipientInput(recipientText);
    if (classified.kind !== "ens") return;
    ensController.schedule<EnsResolutionObservation>({
      candidate: classified.name,
      onRejected: (error) => {
        setRecipientStatus("error");
        setRecipientError(ensFailureKind(error));
      },
      onResolved: (observation) => {
        setEnsObservation(observation);
        setRecipientSource("ens");
        setRecipientStatus("resolved");
        setRecipientError(undefined);
      },
      resolve: (name, signal) => resolveEnsName(database, name, signal),
    });
  }, [contactId, database, ensController, recipientText]);

  useEffect(() => {
    if (!preflight) return;
    const delay = Math.max(0, preflight.rail.evidence.expiresAtMs - Date.now());
    const timer = setTimeout(() => {
      setPreflight(undefined);
      setMessage({
        tone: "error",
        text: "The final check expired. Review current network data again.",
      });
    }, delay);
    return () => clearTimeout(timer);
  }, [preflight]);

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const node = findNodeHandle(heading.current);
      if (node) AccessibilityInfo.setAccessibilityFocus(node);
    });
    return () => cancelAnimationFrame(frame);
  }, [outcome, preflight]);

  const resolvedRecipient = useMemo(() => {
    try {
      if (contactId) {
        return resolveSendRecipient(
          { kind: "contact", contactId },
          publicState.contacts,
        );
      }
      return resolveSendRecipient(
        {
          kind: "address",
          address:
            recipientSource === "ens" && ensObservation
              ? ensObservation.address
              : recipientText,
        },
        publicState.contacts,
      );
    } catch {
      return undefined;
    }
  }, [
    contactId,
    ensObservation,
    publicState.contacts,
    recipientSource,
    recipientText,
  ]);

  const amount = useMemo(() => {
    if (!token) return undefined;
    try {
      return parseNativeSendAmount(amountDecimal, token.definition.decimals);
    } catch {
      return undefined;
    }
  }, [amountDecimal, token]);
  const knownBalance =
    token?.balance.phase === "ready"
      ? token.balance.snapshot.baseUnits
      : undefined;
  const amountTooHigh =
    amount !== undefined && knownBalance !== undefined && amount > knownBalance;
  const canReview =
    route.chainId === publicState.chain.id &&
    Boolean(resolvedRecipient) &&
    recipientStatus === "resolved" &&
    amount !== undefined &&
    amount > 0n &&
    knownBalance !== undefined &&
    !amountTooHigh &&
    loading === undefined;

  const revalidateEns = useCallback(async () => {
    if (recipientSource !== "ens" || !ensObservation) return true;
    const controller = new AbortController();
    ensAdmission.current?.abort();
    ensAdmission.current = controller;
    try {
      return (
        (
          await reResolveEnsObservation(
            ensObservation,
            (name, signal) => resolveEnsName(database, name, signal),
            controller.signal,
          )
        ).kind === "unchanged"
      );
    } catch {
      return false;
    } finally {
      if (ensAdmission.current === controller) ensAdmission.current = undefined;
    }
  }, [database, ensObservation, recipientSource]);

  const buildReview = useCallback(async () => {
    if (!canReview || !resolvedRecipient || amount === undefined) return;
    cancel();
    const request = generation.current;
    setLoading("review");
    setMessage(undefined);
    try {
      if (!(await revalidateEns())) {
        throw new Erc20TransferExecutionError("authority-changed");
      }
      if (request !== generation.current || !focused || !appIsActive.current)
        return;
      const nextRouter = new RpcRouter({
        chainId: publicState.chain.id,
        endpoints: publicState.chain.rpcEndpoints,
      });
      router.current = nextRouter;
      const next = await buildProductionErc20TransferPreflight(
        database,
        nextRouter,
        {
          signerId: publicState.signer.id,
          contractAddress: route.contractAddress,
          recipient: resolvedRecipient.address,
          amountBaseUnits: amount,
        },
        qualificationBuild,
      );
      if (request !== generation.current || !focused || !appIsActive.current)
        return;
      setPreflight(next);
    } catch {
      if (request === generation.current && focused && appIsActive.current) {
        setMessage({
          tone: "error",
          text: "Current token, balance, fee, and simulation checks could not be completed. Nothing was signed or sent.",
        });
      }
    } finally {
      if (request === generation.current) {
        router.current = undefined;
        setLoading(undefined);
      }
    }
  }, [
    amount,
    canReview,
    cancel,
    database,
    focused,
    publicState,
    qualificationBuild,
    resolvedRecipient,
    revalidateEns,
    route.contractAddress,
  ]);

  const executeTransfer = useCallback(async () => {
    if (!preflight || !resolvedRecipient || amount === undefined) return;
    cancel();
    const request = generation.current;
    const abort = new AbortController();
    execution.current = abort;
    setLoading("execution");
    setMessage(undefined);
    try {
      if (!(await revalidateEns())) {
        throw new Erc20TransferExecutionError("authority-changed");
      }
      if (request !== generation.current || !focused || !appIsActive.current)
        return;
      const result = await executeAndSubmitErc20Transfer(
        database,
        {
          signerId: publicState.signer.id,
          contractAddress: route.contractAddress,
          recipient: resolvedRecipient.address,
          amountBaseUnits: amount,
        },
        { signal: abort.signal },
      );
      if (request !== generation.current || !focused || !appIsActive.current)
        return;
      if (result.outcome === "rejected") {
        setMessage({
          tone: "notice",
          text: "Review declined. Nothing was signed or sent.",
        });
      } else if (result.outcome === "expired") {
        setPreflight(undefined);
        setMessage({
          tone: "error",
          text: "The native review expired. Run the final check again.",
        });
      } else if (result.outcome === "interrupted") {
        setMessage({
          tone: "notice",
          text: "Review interrupted. Nothing was signed or sent.",
        });
      } else if ("operation" in result) {
        setOutcome(result);
      }
    } catch {
      if (request === generation.current && focused && appIsActive.current) {
        setMessage({
          tone: "error",
          text: "Could not complete the token transfer. Check Activity before trying again.",
        });
      }
    } finally {
      if (request === generation.current) {
        execution.current = undefined;
        setLoading(undefined);
      }
    }
  }, [
    amount,
    cancel,
    database,
    focused,
    preflight,
    publicState.signer.id,
    resolvedRecipient,
    revalidateEns,
    route.contractAddress,
  ]);

  const setRecipient = useCallback(
    (value: string, source: ManualRecipientProvenance = "manual") => {
      cancel();
      setPreflight(undefined);
      setOutcome(undefined);
      setContactId(undefined);
      setEnsObservation(undefined);
      setRecipientError(undefined);
      setRecipientSource(source);
      setRecipientText(value);
      const classified = classifyManualRecipientInput(value);
      setRecipientStatus(
        classified.kind === "address"
          ? "resolved"
          : classified.kind === "ens"
            ? "resolving"
            : value.trim()
              ? "error"
              : "empty",
      );
      if (classified.kind === "invalid") setRecipientError("invalid");
    },
    [cancel],
  );

  const closeContacts = () => {
    contactFlight.release();
    setContactOpen(false);
  };
  const closeScan = () => {
    scanFlight.release();
    scanConsumed.current = true;
    setScanOpen(false);
    setScanError(undefined);
    setScanMismatch(undefined);
  };

  const definition = token?.definition;
  const main = outcome ? (
    <TransferOutcome
      onDone={onDone}
      onViewActivity={onViewActivity}
      outcome={outcome}
      ref={heading}
    />
  ) : preflight && definition ? (
    <>
      <Text ref={heading} accessibilityRole="header" style={styles.title}>
        Token fee and final check
      </Text>
      <Text style={styles.body}>
        Fresh token balance, native fee, nonce, and simulation evidence.
      </Text>
      <Field label="Network">
        <NetworkIdentity
          chainId={publicState.chain.id}
          name={publicState.chain.name}
          symbol={publicState.chain.nativeCurrency.symbol}
          testnet={publicState.chain.testnet}
        />
      </Field>
      <Field label="From">
        <Address value={publicState.signer.address} />
      </Field>
      <Field label="Token">
        <View style={styles.networkIdentity}>
          <AssetMark
            chainId={definition.chainId}
            contractAddress={definition.contractAddress}
            symbol={definition.symbol}
          />
          <View style={styles.networkCopy}>
            <Text style={styles.value}>{definition.name}</Text>
            <Text style={styles.networkMetadata}>{definition.symbol}</Text>
          </View>
        </View>
        <Address value={definition.contractAddress} />
      </Field>
      <Field label="Send to">
        <Address value={preflight.transfer.recipient} />
      </Field>
      <Field label="Token amount">
        <Text style={styles.value}>
          {privacy.accountValuesHidden
            ? MASKED_BALANCE_VALUE
            : formatAssetAmount(
                preflight.transfer.amount,
                definition.decimals,
                definition.symbol,
              )}
        </Text>
      </Field>
      <Field label="Token balance after">
        <Text style={styles.value}>
          {privacy.accountValuesHidden
            ? MASKED_BALANCE_VALUE
            : formatAssetAmount(
                preflight.tokenBalance.after,
                definition.decimals,
                definition.symbol,
              )}
        </Text>
      </Field>
      <Field label="Maximum network fee">
        <Text style={styles.value}>
          {privacy.accountValuesHidden
            ? MASKED_BALANCE_VALUE
            : amountText(
                preflight.nativeFeeCoverage.maximumFee,
                publicState.chain.nativeCurrency,
              )}
        </Text>
      </Field>
      <Field label="Native balance after maximum fee">
        <Text style={styles.value}>
          {privacy.accountValuesHidden
            ? MASKED_BALANCE_VALUE
            : amountText(
                preflight.nativeFeeCoverage.remainingMinimum,
                publicState.chain.nativeCurrency,
              )}
        </Text>
      </Field>
      <Field label="Token source">
        <Text style={styles.value}>
          {preflight.token.source === "reviewed-catalog"
            ? "Wren reviewed catalog"
            : "Added by you · metadata not verified by Wren"}
        </Text>
      </Field>
      <Field label="Valid until">
        <Text style={styles.value}>
          {dateText(preflight.rail.evidence.expiresAtMs)}
        </Text>
      </Field>
      <Text style={styles.warning}>
        Confirm the full token contract and recipient in native review.
      </Text>
      <WrenButton
        busy={loading === "execution"}
        busyLabel="Opening native review…"
        label="Continue to native review"
        onPress={() => void executeTransfer()}
        style={styles.primaryButton}
      />
      <WrenButton
        disabled={loading !== undefined}
        label="Edit transfer"
        onPress={() => {
          cancel();
          setPreflight(undefined);
          setMessage(undefined);
        }}
        style={styles.secondaryButton}
        variant="secondary"
      />
    </>
  ) : definition ? (
    <>
      <Text ref={heading} accessibilityRole="header" style={styles.title}>
        Send token
      </Text>
      <Text style={styles.body}>
        Qualification build. Distribution signing remains disabled.
      </Text>
      <Field label="Network">
        <NetworkIdentity
          chainId={publicState.chain.id}
          name={publicState.chain.name}
          symbol={publicState.chain.nativeCurrency.symbol}
          testnet={publicState.chain.testnet}
        />
      </Field>
      <Field label="Token">
        <View style={styles.networkIdentity}>
          <AssetMark
            chainId={definition.chainId}
            contractAddress={definition.contractAddress}
            symbol={definition.symbol}
          />
          <View style={styles.networkCopy}>
            <Text style={styles.value}>{definition.name}</Text>
            <Text style={styles.networkMetadata}>{definition.symbol}</Text>
          </View>
        </View>
        <Address value={definition.contractAddress} />
      </Field>
      <Field label="From">
        <Address value={publicState.signer.address} />
      </Field>
      <Field label="Send to">
        {selectedContact ? (
          <>
            <Text style={styles.value}>{selectedContact.label}</Text>
            <Address value={selectedContact.address} />
            <Text style={styles.unverified}>
              Local label · not verified by Wren
            </Text>
            <WrenButton
              label="Choose another recipient"
              onPress={() => setRecipient(" ")}
              variant="secondary"
            />
          </>
        ) : (
          <>
            <TextInput
              accessibilityLabel="Recipient EVM address or ENS name"
              autoCapitalize="none"
              autoCorrect={false}
              onChangeText={setRecipient}
              placeholder="0x… or name.eth"
              placeholderTextColor={wrenColors.textDisabled}
              style={styles.input}
              value={recipientText}
            />
            {recipientStatus === "resolving" ? (
              <Text accessibilityLiveRegion="polite" style={styles.hint}>
                Resolving ENS…
              </Text>
            ) : null}
            {resolvedRecipient ? (
              <Address value={resolvedRecipient.address} />
            ) : null}
            {recipientStatus === "error" ? (
              <Text accessibilityRole="alert" style={styles.warning}>
                {recipientError === "ens-no-record"
                  ? "This ENS name has no address."
                  : recipientError === "ens-unavailable"
                    ? "ENS lookup is unavailable. Enter the full address or try again."
                    : "Enter a valid, nonzero EVM address or ENS name."}
              </Text>
            ) : null}
            <View style={styles.recipientActions}>
              <WrenButton
                label="Choose saved contact"
                onPress={() => contactFlight.run(() => setContactOpen(true))}
                variant="secondary"
              />
              <WrenButton
                label="Scan address"
                onPress={() =>
                  scanFlight.run(() => {
                    scanConsumed.current = false;
                    setScanOpen(true);
                  })
                }
                variant="secondary"
              />
            </View>
            <RecentRecipientSuggestions
              accountId={publicState.signer.id}
              chainId={publicState.chain.id}
              database={database}
              onChoose={(address) => setRecipient(address)}
            />
          </>
        )}
      </Field>
      <Field label="Amount">
        <TextInput
          accessibilityLabel={`Amount in ${definition.symbol}`}
          autoCorrect={false}
          inputMode="decimal"
          keyboardType="decimal-pad"
          onChangeText={(value) => {
            cancel();
            setPreflight(undefined);
            setAmountDecimal(value);
          }}
          placeholder="0"
          placeholderTextColor={wrenColors.textDisabled}
          style={styles.input}
          value={amountDecimal}
        />
        <Text style={styles.hint}>
          Available:{" "}
          {privacy.accountValuesHidden
            ? MASKED_BALANCE_VALUE
            : knownBalance === undefined
              ? portfolio.phase === "loading"
                ? "Loading…"
                : "Unavailable"
              : formatAssetAmount(
                  knownBalance,
                  definition.decimals,
                  definition.symbol,
                )}
        </Text>
        {amountTooHigh ? (
          <Text accessibilityRole="alert" style={styles.warning}>
            Amount is greater than the known token balance.
          </Text>
        ) : null}
      </Field>
      <WrenButton
        busy={loading === "review"}
        busyLabel="Checking…"
        disabled={!canReview}
        label="Review token transfer"
        onPress={() => void buildReview()}
        style={styles.primaryButton}
      />
    </>
  ) : portfolio.phase === "ready" &&
    portfolio.portfolio.chain.id !== route.chainId ? (
    <WrenStateView
      kind="empty"
      message="The selected network changed. Return to Assets and choose this token on its network again."
      title="Token network changed"
    />
  ) : portfolio.phase === "ready" ? (
    <WrenStateView
      actionLabel="Refresh assets"
      kind="empty"
      message="This token is not available in the current wallet inventory. Nothing was signed or sent."
      onAction={portfolio.refresh}
      title="Token unavailable"
    />
  ) : (
    <WrenStateView
      {...(portfolio.phase === "error"
        ? { actionLabel: "Try again", onAction: portfolio.refresh }
        : {})}
      kind={portfolio.phase === "error" ? "error" : "loading"}
      message={
        portfolio.phase === "error"
          ? "This token could not be loaded."
          : "Reading the exact token and balance."
      }
      title={
        portfolio.phase === "error" ? "Token unavailable" : "Loading token…"
      }
    />
  );

  return (
    <SendCanvas>
      <View
        importantForAccessibility={
          contactOpen || scanOpen ? "no-hide-descendants" : "auto"
        }
        style={styles.screen}
      >
        <Header label="Send token" onBack={onDone} />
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
              style={message.tone === "error" ? styles.error : styles.notice}
            >
              {message.text}
            </Text>
          ) : null}
          {main}
        </ScrollView>
      </View>
      <ContactPicker
        contacts={publicState.contacts}
        onChoose={(contact) => {
          cancel();
          setContactId(contact.id);
          setRecipientText("");
          setRecipientSource("manual");
          setRecipientStatus("resolved");
          closeContacts();
        }}
        onClose={closeContacts}
        onShown={contactFlight.release}
        open={contactOpen}
      />
      <AddressScanSheet
        error={scanError}
        focused={focused}
        mismatch={scanMismatch}
        onCancel={closeScan}
        onCameraError={() =>
          setScanError(
            "Camera preview could not be started. Close the scanner and try again.",
          )
        }
        onLifecycleInactive={() => undefined}
        onScan={(result) => {
          if (scanConsumed.current || !focused || !scanOpen) return;
          scanConsumed.current = true;
          const parsed = parseAddressQr(result.data);
          if (parsed.kind === "rejected") {
            setScanError(addressQrRejectionCopy(parsed.reason));
            scanConsumed.current = false;
            return;
          }
          const match = matchAddressQrChain(parsed, route.chainId);
          if (match.kind === "chain-mismatch") {
            setScanMismatch(match);
            scanConsumed.current = false;
            return;
          }
          setRecipient(match.value.address, "scanned");
          closeScan();
        }}
        onShown={scanFlight.release}
        onTryAgain={() => {
          scanConsumed.current = false;
          setScanError(undefined);
          setScanMismatch(undefined);
        }}
        open={scanOpen}
        scannedNetworkName={(chainId) =>
          networkPresentationName(
            chainId,
            publicState.chains.find((chain) => chain.id === chainId)?.name ??
              "another network",
          )
        }
        selectedNetworkName={networkPresentationName(
          publicState.chain.id,
          publicState.chain.name,
        )}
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
    readonly amountsHidden: boolean;
    readonly amountBaseUnits: bigint | undefined;
    readonly amountDecimal: string;
    readonly amountExceedsBalance: boolean;
    readonly amountInvalid: boolean;
    readonly balanceText: string;
    readonly balanceUnavailable: boolean;
    readonly canReview: boolean;
    readonly canUseMax: boolean;
    readonly chain: EvmChainConfig;
    readonly contact: Contact | undefined;
    readonly contactPickerOpen: boolean;
    readonly loading: boolean;
    readonly manualAddress: string;
    readonly manualCanonicalAddress: string | undefined;
    readonly manualRecipientProvenance: ManualRecipientProvenance;
    readonly scannedFormat: ParsedAddressQr["format"] | undefined;
    readonly maxQuote: NativeMaxQuote | undefined;
    readonly maxPrivacyHidden: boolean;
    readonly onAmountChange: (value: string) => void;
    readonly onClearRecipient: () => void;
    readonly onCopyRecipient: () => void;
    readonly onOpenContacts: () => void;
    readonly onOpenScanner: () => void;
    readonly onRecipientBlur: () => void;
    readonly onRecipientFocus: () => void;
    readonly onRefreshBalance: () => void;
    readonly onReview: () => void;
    readonly onSetManualAddress: (value: string) => void;
    readonly onSelectSigner: (id: string) => void;
    readonly onUseMax: () => void;
    readonly selectedSigner: SecretAccount | undefined;
    readonly signers: readonly SecretAccount[];
    readonly recipientValid: boolean;
    readonly recipientError: RecipientError | undefined;
    readonly recipientCopied: boolean;
    readonly recentRecipientSuggestions: React.ReactNode;
    readonly recipientStatus: RecipientStatus;
    readonly scannerOpen: boolean;
    readonly usingMax: boolean;
  }
>(function NewTransfer(props, headingRef) {
  const amountRef = useRef<React.ElementRef<typeof TextInput>>(null);
  const recipientActionRef = useRef<React.ElementRef<typeof Pressable>>(null);
  const scannerActionRef = useRef<React.ElementRef<typeof Pressable>>(null);
  const contactPickerWasOpen = useRef(false);
  const scannerWasOpen = useRef(false);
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

  useEffect(() => {
    if (props.scannerOpen) {
      scannerWasOpen.current = true;
      return;
    }
    if (!scannerWasOpen.current) return;
    scannerWasOpen.current = false;
    const timer = setTimeout(() => {
      const node = findNodeHandle(scannerActionRef.current);
      if (node !== null) AccessibilityInfo.setAccessibilityFocus(node);
    }, 50);
    return () => clearTimeout(timer);
  }, [props.scannerOpen]);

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
              {props.contact.label} · local label · not verified by Wren
            </Text>
            <Text style={styles.unverified}>
              {contactProvenance(props.contact)}
            </Text>
            <WrenButton
              label={
                props.recipientCopied
                  ? "Full address copied"
                  : "Copy full address"
              }
              onPress={props.onCopyRecipient}
              style={styles.copyRecipientButton}
              variant="secondary"
            />
            {props.recipientCopied ? (
              <Text accessibilityLiveRegion="polite" style={styles.hint}>
                Full address copied.
              </Text>
            ) : null}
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
              onBlur={() => {
                setRecipientTouched(true);
                props.onRecipientBlur();
              }}
              onFocus={props.onRecipientFocus}
              onSubmitEditing={() => amountRef.current?.focus()}
              placeholder="0x…"
              placeholderTextColor={wrenColors.textDisabled}
              returnKeyType="next"
              spellCheck={false}
              style={styles.input}
              value={props.manualAddress}
            />
            <Text style={styles.unverified}>
              Enter a full address or an ENS name.
            </Text>
            {props.manualCanonicalAddress ? (
              <>
                <Text style={styles.unverified}>
                  {props.manualRecipientProvenance === "ens"
                    ? `ENS ${props.manualAddress.trim()} · resolved on Ethereum Mainnet`
                    : props.manualRecipientProvenance === "scanned"
                      ? props.scannedFormat === "ethereum-uri"
                        ? "Scanned address-only Ethereum URI"
                        : "Scanned bare address"
                      : "Manual address"}
                </Text>
                <Address value={props.manualCanonicalAddress} />
                <WrenButton
                  label={
                    props.recipientCopied
                      ? "Full address copied"
                      : "Copy full address"
                  }
                  onPress={props.onCopyRecipient}
                  style={styles.copyRecipientButton}
                  variant="secondary"
                />
                {props.recipientCopied ? (
                  <Text accessibilityLiveRegion="polite" style={styles.hint}>
                    Full address copied.
                  </Text>
                ) : null}
              </>
            ) : null}
            <View style={styles.recipientActions}>
              <Pressable
                ref={recipientActionRef}
                accessibilityRole="button"
                onPress={props.onOpenContacts}
                style={styles.secondaryButton}
              >
                <Text style={styles.secondaryText}>Choose saved contact</Text>
              </Pressable>
              <Pressable
                ref={scannerActionRef}
                accessibilityRole="button"
                onPress={props.onOpenScanner}
                style={styles.secondaryButton}
              >
                <Text style={styles.secondaryText}>Scan address</Text>
              </Pressable>
            </View>
            {props.recentRecipientSuggestions}
            {props.recipientStatus === "resolving" ? (
              <Text accessibilityLiveRegion="polite" style={styles.hint}>
                Resolving ENS…
              </Text>
            ) : null}
          </>
        )}
        {!props.recipientValid &&
        (recipientTouched || props.recipientStatus === "error") ? (
          <Text accessibilityRole="alert" style={styles.warning}>
            {props.recipientStatus === "error"
              ? props.recipientError === "ens-unavailable"
                ? "ENS lookup is unavailable. Enter the full address instead or try again."
                : props.recipientError === "ens-no-record"
                  ? "This ENS name has no address. Enter the full address instead."
                  : "Enter a valid, nonzero EVM address or ENS name."
              : props.manualAddress.trim().length > 0
                ? "Enter a valid, nonzero EVM address or wait for ENS resolution."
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
          Available:{" "}
          {props.amountsHidden ? MASKED_BALANCE_VALUE : props.balanceText}
        </Text>
        <WrenButton
          busy={props.usingMax}
          busyLabel="Calculating Max…"
          disabled={!props.canUseMax}
          label="Use Max"
          onPress={props.onUseMax}
          style={styles.maxButton}
          variant="secondary"
        />
        <Text
          accessibilityLiveRegion={props.maxQuote ? "polite" : undefined}
          style={styles.hint}
        >
          {props.maxPrivacyHidden
            ? "Max details are hidden while balances are hidden."
            : props.maxQuote
              ? `Max reserves a worst-case network fee of ${amountText(props.maxQuote.evidence.maximumFee, props.chain.nativeCurrency)}. A remainder may stay if the actual fee is lower. Quote expires ${dateText(props.maxQuote.evidence.expiresAtMs)}.`
              : "Max reserves the worst-case network fee. A remainder may stay if the actual fee is lower. The quote expires before final check."}
        </Text>
        {props.maxPrivacyHidden ? (
          <Text accessibilityLiveRegion="polite" style={styles.hint}>
            Show balances to use Max.
          </Text>
        ) : null}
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
              accessibilityLabel="Refresh balance"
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
  const [query, setQuery] = useState("");
  const visibleContacts = useMemo(
    () => searchContacts(contacts, query),
    [contacts, query],
  );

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
              Names are local labels. Wren does not verify addresses. Review the
              full address.
            </Text>
            <View style={styles.contactSearch}>
              <WrenInput
                autoCapitalize="none"
                autoCorrect={false}
                label="Search saved contacts"
                maxLength={120}
                onChangeText={setQuery}
                placeholder="Name, address, or note"
                returnKeyType="search"
                value={query}
              />
              <Text
                accessibilityLiveRegion="polite"
                style={styles.contactSearchStatus}
              >
                {visibleContacts.length}{" "}
                {visibleContacts.length === 1 ? "contact" : "contacts"}
              </Text>
            </View>
            <FlatList
              contentContainerStyle={styles.contactList}
              data={visibleContacts}
              keyExtractor={(contact) => contact.id}
              keyboardShouldPersistTaps="handled"
              ListEmptyComponent={
                <Text style={styles.hint}>
                  {contacts.length === 0
                    ? "No saved contacts."
                    : "No saved contacts match that search."}
                </Text>
              }
              renderItem={({ item }) => (
                <Pressable
                  accessibilityLabel={`${item.label}, ${item.address}, local label, ${contactProvenance(item)}, not verified by Wren`}
                  accessibilityRole="button"
                  onPress={() => onChoose(item)}
                  style={({ pressed }) => [
                    styles.contactRow,
                    pressed && styles.pressed,
                  ]}
                >
                  <Text style={styles.contactLabel}>{item.label}</Text>
                  <Address value={item.address} />
                  <Text style={styles.unverified}>
                    {contactProvenance(item)}
                  </Text>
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

function AddressScanSheet({
  error,
  focused,
  mismatch,
  onCancel,
  onCameraError,
  onLifecycleInactive,
  onScan,
  onShown,
  onTryAgain,
  open,
  scannedNetworkName,
  selectedNetworkName,
}: {
  readonly error: string | undefined;
  readonly focused: boolean;
  readonly mismatch:
    Extract<AddressQrChainMatch, { kind: "chain-mismatch" }> | undefined;
  readonly onCancel: () => void;
  readonly onCameraError: () => void;
  readonly onLifecycleInactive: () => void;
  readonly onScan: (result: BarcodeScanningResult) => void;
  readonly onShown: () => void;
  readonly onTryAgain: () => void;
  readonly open: boolean;
  readonly scannedNetworkName: (chainId: string) => string;
  readonly selectedNetworkName: string;
}) {
  const titleRef = useRef<React.ElementRef<typeof Text>>(null);
  const reduceMotion = useWrenReducedMotion();
  const paused = Boolean(error || mismatch);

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
      onRequestClose={onCancel}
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
              Scan recipient address
            </Text>
            <WrenCameraScanner
              focused={focused}
              instruction="Scan a bare wallet address or address-only Ethereum URI."
              onBarcodeScanned={onScan}
              onCameraError={onCameraError}
              onLifecycleInactive={() => {
                // Native callbacks from a blurred/backgrounded preview must not apply.
                onLifecycleInactive();
              }}
              onCancel={onCancel}
              paused={paused}
              title="Recipient QR"
              visible={open}
            >
              {error ? (
                <View style={styles.scanFeedback}>
                  <Text accessibilityRole="alert" style={styles.warning}>
                    {error}
                  </Text>
                  <WrenButton
                    label="Scan again"
                    onPress={onTryAgain}
                    variant="secondary"
                  />
                  <WrenButton
                    label="Cancel"
                    onPress={onCancel}
                    variant="secondary"
                  />
                </View>
              ) : null}
              {mismatch ? (
                <View style={styles.scanFeedback}>
                  <Text accessibilityRole="alert" style={styles.warning}>
                    This QR names a different network. Its address cannot be
                    used here.
                  </Text>
                  <Text style={styles.unverified}>
                    This address URI is for{" "}
                    {scannedNetworkName(mismatch.scannedChainId)}. Your selected
                    network is {selectedNetworkName}.
                  </Text>
                  <WrenButton
                    label="Keep scanning"
                    onPress={onTryAgain}
                    variant="secondary"
                  />
                  <WrenButton
                    label="Cancel"
                    onPress={onCancel}
                    variant="secondary"
                  />
                </View>
              ) : null}
              {!paused ? (
                <WrenButton
                  label="Cancel"
                  onPress={onCancel}
                  variant="secondary"
                />
              ) : null}
            </WrenCameraScanner>
          </View>
        </KeyboardAvoidingView>
      </SafeAreaView>
    </Modal>
  );
}

const ReviewTransfer = forwardRef<
  Text,
  {
    readonly amountsHidden: boolean;
    readonly loading: boolean;
    readonly onBack: () => void;
    readonly onFinalCheck: () => void;
    readonly recipientProvenance: string | undefined;
    readonly review: NativeSendReview;
  }
>(function ReviewTransfer(
  { amountsHidden, loading, onBack, onFinalCheck, recipientProvenance, review },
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
        <Text style={styles.unverified}>
          {recipientProvenance ?? "Manual address"}
        </Text>
      </Field>
      <Field label="Amount">
        <Text style={styles.value}>
          {amountsHidden ? MASKED_BALANCE_VALUE : review.amount.decimal}{" "}
          {review.chain.currency.symbol}
        </Text>
        <Text style={styles.hint}>
          Balance before fees:{" "}
          {amountsHidden
            ? MASKED_BALANCE_VALUE
            : amountText(review.balance.baseUnits, review.chain.currency)}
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
    readonly amountsHidden: boolean;
    readonly canExecute: boolean;
    readonly evidenceStale: boolean;
    readonly executing: boolean;
    readonly loading: boolean;
    readonly onBack: () => void;
    readonly onDone: () => void;
    readonly onExecute: () => void;
    readonly onRetry: () => void;
    readonly preflight: NativeTransferPreflight;
    readonly recipientProvenance: string | undefined;
    readonly signingAvailable: boolean;
  }
>(function FinalCheck(
  {
    amountsHidden,
    canExecute,
    evidenceStale,
    executing,
    loading,
    onBack,
    onDone,
    onExecute,
    onRetry,
    preflight,
    recipientProvenance,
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
          Continue to native review to approve or reject this transfer.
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
        <Text style={styles.unverified}>
          {recipientProvenance ?? "Manual address"}
        </Text>
      </Field>
      <Field label="Amount">
        <Text style={styles.value}>
          {amountsHidden
            ? MASKED_BALANCE_VALUE
            : amountText(preflight.amount.baseUnits, preflight.chain.currency)}
        </Text>
      </Field>
      <Field label="Maximum network fee">
        <Text style={pricedValueStyle}>
          {amountsHidden
            ? MASKED_BALANCE_VALUE
            : amountText(preflight.maximumFee, preflight.chain.currency)}
        </Text>
        {evidenceStale ? (
          <Text style={styles.hint}>Last checked: {checkedAt}</Text>
        ) : null}
      </Field>
      <Field label="Maximum total">
        <Text style={pricedValueStyle}>
          {amountsHidden ? MASKED_BALANCE_VALUE : totalText}
        </Text>
        {evidenceStale ? (
          <Text style={styles.hint}>Last checked: {checkedAt}</Text>
        ) : null}
      </Field>
      <Field label="Balance after maximum total">
        <Text style={pricedValueStyle}>
          {amountsHidden
            ? MASKED_BALANCE_VALUE
            : amountText(preflight.remainingBalance, preflight.chain.currency)}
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
            accessibilityHint="Rebuilds current evidence, then opens native review. Approval happens there."
            busy={executing}
            busyLabel="Opening native review…"
            disabled={!canExecute}
            label="Continue to native review"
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
  maxButton: { alignSelf: "flex-start", marginTop: wrenSpace[2] },
  copyRecipientButton: { alignSelf: "flex-start", marginTop: wrenSpace[2] },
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
  recipientActions: { gap: wrenSpace[2] },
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
  contactSearch: { marginTop: wrenSpace[3] },
  contactSearchStatus: {
    ...wrenTextStyles.caption,
    color: wrenColors.textMuted,
    marginTop: wrenSpace[1],
  },
  scanFeedback: { gap: wrenSpace[3], marginTop: wrenSpace[3] },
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
