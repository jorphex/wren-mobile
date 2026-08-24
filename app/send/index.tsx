import * as Clipboard from "expo-clipboard";
import {
  useFocusEffect,
  useLocalSearchParams,
  useNavigation,
  useRouter,
} from "expo-router";
import { useSQLiteContext } from "expo-sqlite";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AccessibilityInfo,
  AppState,
  StyleSheet,
  Text,
  View,
  findNodeHandle,
} from "react-native";

import { RpcRouter } from "../../src/adapters/rpc/router";
import { readEvmChainRegistryInTransaction } from "../../src/adapters/sqlite/chains";
import { listContactsInTransaction } from "../../src/adapters/sqlite/contacts";
import { readAccountRegistryInTransaction } from "../../src/adapters/sqlite/accountRegistry";
import { subscribeToAccountRegistry } from "../../src/application/accountRegistry";
import { subscribeToChainRegistry } from "../../src/application/chainRegistry";
import { compactContactOutsideWrenStatus } from "../../src/application/contactProvenancePresentation";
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
import {
  MASKED_BALANCE_VALUE,
  useBalancePrivacyPresentation,
} from "../../src/components/assets/useBalancePrivacyPresentation";
import { WrenButton } from "../../src/components/WrenButton";
import { WrenActionShelf } from "../../src/components/WrenActionShelf";
import { WrenNotice } from "../../src/components/WrenNotice";
import { WrenScreen } from "../../src/components/WrenScreen";
import { RecentRecipientSuggestions } from "../../src/components/recipients/RecentRecipientSuggestions";
import { WrenStateView } from "../../src/components/WrenStateView";
import { useSingleAction } from "../../src/components/useSingleAction";
import { useSingleNavigation } from "../../src/components/useSingleNavigation";
import type { SecretAccount } from "../../src/domain/account";
import { formatBaseUnits } from "../../src/domain/balance";
import type { EvmChainConfig } from "../../src/domain/chain";
import type { Contact } from "../../src/domain/contact";
import {
  NATIVE_TRANSFER_PREFLIGHT_VALIDATION,
  NativeTransferPreflightError,
  type NativeTransferPreflight,
} from "../../src/domain/nativeTransferPreflight";
import type { Erc20TransferPreflight } from "../../src/domain/erc20TransferPreflight";
import type { NativeMaxQuote } from "../../src/domain/nativeMaxQuote";
import {
  isSendSupportedChain,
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
import {
  NativeTransferComposer,
  SendAddressScanner,
  SendContactPicker,
  type ManualRecipientProvenance,
  type RecipientError,
  type RecipientStatus,
} from "../../src/components/send/SendComposer";
import {
  SendOutcome,
  type SendOutcomeState,
} from "../../src/components/send/SendOutcome";
import {
  SendDraftReview,
  SendFinalCheck,
} from "../../src/components/send/SendReview";
import {
  Erc20FinalCheck,
  Erc20TransferComposer,
} from "../../src/components/send/Erc20SendPresentation";
import { networkPresentationName } from "../../src/design/networkPresentation";
import { wrenSpace } from "../../src/design/wren";

type Stage = "new" | "review" | "evidence" | "outcome";
const NO_BALANCE_PRIVACY_SCOPES = Object.freeze([]);

interface SendMessage {
  readonly text: string;
  readonly tone: "error" | "notice";
  readonly title?: string;
}

interface PublicState {
  readonly signer: SecretAccount;
  readonly chain: EvmChainConfig;
  /** Configured names make scanned chain mismatches understandable without CAIP IDs. */
  readonly chains: readonly EvmChainConfig[];
  readonly contacts: readonly Contact[];
}

function amountText(
  value: bigint,
  currency: Readonly<{ decimals: number; symbol: string }>,
): string {
  return `${formatBaseUnits(value, currency.decimals)} ${currency.symbol}`;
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

function safeFailure(error: unknown, preflight = false): SendMessage {
  if (error instanceof NativeTransferPreflightAuthorityError) {
    if (error.code === "unsupported-fee-semantics") {
      return {
        text: "This network is not yet available for final checks.",
        title: "Network unsupported",
        tone: "error",
      };
    }
    if (error.code === "signer-unavailable") {
      return {
        text: "This wallet is no longer available. Choose it again.",
        title: "Wallet changed",
        tone: "error",
      };
    }
    if (error.code === "network-changed") {
      return {
        text: "The network changed while checking. Review current network data again.",
        title: "Network changed",
        tone: "error",
      };
    }
  }
  if (
    error instanceof NativeTransferPreflightError &&
    error.code === NATIVE_TRANSFER_PREFLIGHT_VALIDATION.InsufficientBalance
  ) {
    return {
      text: "This account needs enough native currency to pay the network fee.",
      title: "Network fee required",
      tone: "error",
    };
  }
  return {
    text: preflight
      ? "Final checks failed. Nothing was signed or sent. Try again."
      : "Transfer review could not be prepared. Nothing was signed or sent. Try again.",
    title: preflight ? "Final check failed" : "Review unavailable",
    tone: "error",
  };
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
  const [executionOutcome, setExecutionOutcome] = useState<SendOutcomeState>();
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
  }, [contactId, database, ensController, manualAddress, publicState]);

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
    balanceKnown &&
    amountBaseUnits <= nativeBalance.balance.baseUnits;
  const renderedScanGeneration = scanGeneration.current;

  const buildMax = useCallback(async () => {
    if (!publicState || !selectedSigner || recipientStatus !== "resolved")
      return;
    const recipient = recipientInput();
    if (!recipient) {
      setMessage({
        text: "Enter a recipient before using Max so Wren can check the fee.",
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
          text: "ENS changed or could not be re-resolved on Ethereum Mainnet. Check the full address.",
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
            text: "ENS changed or could not be re-resolved on Ethereum Mainnet. Check the full address.",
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
        setMessage(safeFailure(error));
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
            text: "ENS changed or could not be re-resolved on Ethereum Mainnet. Check the full address.",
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
          setMessage(safeFailure(error, true));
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

  const backToNew = useCallback(() => {
    cancelRequests();
    setStage("new");
    setReview(undefined);
    setReviewRecipientProvenance(undefined);
    setPreflight(undefined);
    setExecutionOutcome(undefined);
    setEvidenceStale(false);
    setMessage(undefined);
  }, [cancelRequests]);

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
            text: "ENS changed or could not be re-resolved on Ethereum Mainnet. Check the full address.",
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
          text: "Transfer did not complete. Check Activity before trying again.",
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

  const backToReview = useCallback(() => {
    cancelRequests();
    setStage("review");
    setPreflight(undefined);
    setExecutionOutcome(undefined);
    setEvidenceStale(false);
    setMessage(undefined);
  }, [cancelRequests]);

  const navigation = useNavigation();
  useEffect(() => {
    return navigation.addListener("beforeRemove", (event) => {
      if (stage === "new" || stage === "outcome") return;
      event.preventDefault();
      if (stage === "review") backToNew();
      else backToReview();
    });
  }, [backToNew, backToReview, navigation, stage]);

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

  const actionShelf = (
    <WrenActionShelf>
      {stage === "new" ? (
        <WrenButton
          busy={loading === "review"}
          busyLabel="Building review…"
          disabled={!canReview || loading === "review"}
          label="Review transfer"
          onPress={() => void buildReview()}
        />
      ) : stage === "review" ? (
        <>
          <WrenButton
            label="Edit transfer"
            onPress={backToNew}
            variant="secondary"
          />
          <WrenButton
            busy={loading === "preflight"}
            busyLabel="Checking…"
            label="Check fee"
            onPress={() => void buildPreflight()}
          />
        </>
      ) : stage === "evidence" && preflight ? (
        evidenceStale ? (
          <WrenButton
            busy={loading === "preflight"}
            busyLabel="Checking…"
            label="Refresh final check"
            onPress={() => void buildPreflight()}
          />
        ) : (
          <>
            <WrenButton
              label="Back"
              onPress={backToReview}
              variant="secondary"
            />
            <WrenButton
              accessibilityHint="Rebuilds current evidence, then opens the native authority review"
              busy={loading === "execution"}
              busyLabel="Opening native review…"
              disabled={
                vault.phase !== "ready" || !vault.status.canSignNativeTransfer
              }
              label="Open native review"
              onPress={() => void executeTransfer()}
            />
          </>
        )
      ) : stage === "outcome" && executionOutcome ? (
        <>
          <WrenButton label="Done" onPress={leaveSend} variant="secondary" />
          <WrenButton
            label="View Activity"
            onPress={() => navigateOnce("/activity")}
          />
        </>
      ) : null}
    </WrenActionShelf>
  );

  if (publicError) {
    return (
      <WrenScreen
        hero={<View />}
        onBack={leaveSend}
        scroll={false}
        title="Send"
      >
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
      </WrenScreen>
    );
  }

  if (!publicState) {
    return (
      <WrenScreen
        hero={<View />}
        onBack={leaveSend}
        scroll={false}
        title="Send"
      >
        <View style={styles.centered}>
          <WrenStateView
            kind="loading"
            message="Reading wallet, network, contacts, and balance."
            title="Loading transfer…"
          />
        </View>
      </WrenScreen>
    );
  }

  if (routeAsset.kind === "invalid") {
    return (
      <WrenScreen
        hero={<View />}
        onBack={leaveSend}
        scroll={false}
        title="Send"
      >
        <View style={styles.centered}>
          <WrenStateView
            actionLabel="Back to assets"
            kind="empty"
            message="This token route is invalid. No transfer was created."
            onAction={() => navigateOnce("/assets")}
            title="Invalid token route"
          />
        </View>
      </WrenScreen>
    );
  }

  if (!isSendSupportedChain(publicState.chain.id)) {
    return (
      <WrenScreen
        hero={<View />}
        onBack={leaveSend}
        scroll={false}
        title="Send"
      >
        <View style={styles.centered}>
          <WrenStateView
            actionLabel="Manage networks"
            kind="empty"
            message="Sending is not available on this Home network. Nothing was signed or sent."
            onAction={() => navigateOnce("/networks")}
            title="Send unavailable"
          />
        </View>
      </WrenScreen>
    );
  }

  if (routeAsset.kind === "erc20") {
    if (routeAsset.chainId !== publicState.chain.id) {
      return (
        <WrenScreen
          hero={<View />}
          onBack={leaveSend}
          scroll={false}
          title="Send token"
        >
          <View style={styles.centered}>
            <WrenStateView
              actionLabel="Back to assets"
              kind="empty"
              message="Set this token's network as Home before sending. Nothing was signed or sent."
              onAction={() => navigateOnce("/assets")}
              title="Choose the token network"
            />
          </View>
        </WrenScreen>
      );
    }
    if (
      vault.phase !== "ready" ||
      vault.status.qualificationBuild !== true ||
      vault.status.canTransferErc20 !== true
    ) {
      return (
        <WrenScreen
          hero={<View />}
          onBack={leaveSend}
          scroll={false}
          title="Send token"
        >
          <View style={styles.centered}>
            <WrenStateView
              actionLabel="Back to assets"
              kind="empty"
              message="Token sending is unavailable in this build. No transfer was created."
              onAction={() => navigateOnce("/assets")}
              title="Token sending unavailable"
            />
          </View>
        </WrenScreen>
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

  if (
    routeAsset.kind === "native" &&
    routeAsset.chainId !== undefined &&
    routeAsset.chainId !== publicState.chain.id
  ) {
    return (
      <WrenScreen
        hero={<View />}
        onBack={leaveSend}
        scroll={false}
        title="Send"
      >
        <View style={styles.centered}>
          <WrenStateView
            actionLabel="Manage networks"
            kind="empty"
            message="Set this network as Home before sending. Nothing was signed or sent."
            onAction={() => navigateOnce("/networks")}
            title="Choose the sending network"
          />
        </View>
      </WrenScreen>
    );
  }

  return (
    <>
      <WrenScreen
        actionShelf={actionShelf}
        hero={<View />}
        onBack={
          stage === "new" || stage === "outcome"
            ? leaveSend
            : stage === "review"
              ? backToNew
              : backToReview
        }
        title="Send"
      >
        <View
          importantForAccessibility={
            contactPickerOpen || scanOpen ? "no-hide-descendants" : "auto"
          }
          style={styles.flow}
        >
          {stage === "new" ? (
            <NativeTransferComposer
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
              recipientValid={Boolean(resolvedRecipient)}
              recipientStatus={recipientStatus}
              recipientError={recipientError}
              recipientCopied={copyFeedback}
              usingMax={loading === "max"}
              ref={stageHeading}
              signer={publicState.signer}
            />
          ) : stage === "review" && review ? (
            <SendDraftReview
              amountsHidden={privacy.accountValuesHidden}
              recipientProvenance={reviewRecipientProvenance}
              review={review}
              ref={stageHeading}
            />
          ) : stage === "evidence" && preflight ? (
            <SendFinalCheck
              amountsHidden={privacy.accountValuesHidden}
              evidenceStale={evidenceStale}
              loading={loading === "preflight"}
              preflight={preflight}
              recipientProvenance={reviewRecipientProvenance}
              ref={stageHeading}
              signingAvailable={
                vault.phase === "ready" && vault.status.canSignNativeTransfer
              }
            />
          ) : stage === "outcome" && executionOutcome ? (
            <SendOutcome outcome={executionOutcome} ref={stageHeading} />
          ) : null}
          {message ? (
            <WrenNotice
              message={message.text}
              title={
                message.title ??
                (message.tone === "error" ? "Transfer changed" : "Note")
              }
              tone={message.tone === "error" ? "danger" : "info"}
            />
          ) : null}
        </View>
      </WrenScreen>
      <SendContactPicker
        contacts={publicState.contacts}
        onChoose={chooseContact}
        onClose={closeContactPicker}
        onShown={() => contactPickerFlight.release()}
        open={contactPickerOpen}
      />
      <SendAddressScanner
        error={scanError}
        focused={isFocused}
        mismatch={scannedMismatch}
        onCancel={closeScanner}
        onCameraError={() => {
          scanConsumed.current = true;
          setScanError(
            "Camera preview could not start. Close the scanner and try again.",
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
    </>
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
  const [outcome, setOutcome] = useState<SendOutcomeState>();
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
  const editTokenTransfer = () => {
    cancel();
    setPreflight(undefined);
    setMessage(undefined);
  };
  const main = outcome ? (
    <SendOutcome outcome={outcome} ref={heading} />
  ) : preflight && definition ? (
    <Erc20FinalCheck
      accountValuesHidden={privacy.accountValuesHidden}
      chain={publicState.chain}
      definition={definition}
      preflight={preflight}
      ref={heading}
      signer={publicState.signer}
    />
  ) : definition ? (
    <Erc20TransferComposer
      accountValuesHidden={privacy.accountValuesHidden}
      amountDecimal={amountDecimal}
      amountTooHigh={amountTooHigh}
      availableAmount={
        privacy.accountValuesHidden
          ? MASKED_BALANCE_VALUE
          : knownBalance === undefined
            ? portfolio.phase === "loading"
              ? "Loading…"
              : "Unavailable"
            : formatAssetAmount(
                knownBalance,
                definition.decimals,
                definition.symbol,
              )
      }
      chain={publicState.chain}
      definition={definition}
      onAmountChange={(value) => {
        cancel();
        setPreflight(undefined);
        setAmountDecimal(value);
      }}
      onChooseContact={() => contactFlight.run(() => setContactOpen(true))}
      onChooseOtherRecipient={() => setRecipient("")}
      onRecipientChange={setRecipient}
      onScan={() =>
        scanFlight.run(() => {
          scanConsumed.current = false;
          setScanOpen(true);
        })
      }
      recentRecipientSuggestions={
        <RecentRecipientSuggestions
          accountId={publicState.signer.id}
          chainId={publicState.chain.id}
          database={database}
          onChoose={(address) => setRecipient(address)}
        />
      }
      recipientError={recipientError}
      recipientSource={recipientSource}
      recipientStatus={recipientStatus}
      recipientText={recipientText}
      ref={heading}
      resolvedRecipientAddress={resolvedRecipient?.address}
      selectedContact={selectedContact}
      signer={publicState.signer}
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
    <>
      <WrenScreen
        actionShelf={
          definition ? (
            <WrenActionShelf>
              {outcome ? (
                <>
                  <WrenButton
                    label="Done"
                    onPress={onDone}
                    variant="secondary"
                  />
                  <WrenButton label="View Activity" onPress={onViewActivity} />
                </>
              ) : preflight ? (
                <>
                  <WrenButton
                    disabled={loading !== undefined}
                    label="Edit transfer"
                    onPress={editTokenTransfer}
                    variant="secondary"
                  />
                  <WrenButton
                    busy={loading === "execution"}
                    busyLabel="Opening native review…"
                    disabled={loading === "review"}
                    label="Open native review"
                    onPress={() => void executeTransfer()}
                  />
                </>
              ) : (
                <WrenButton
                  busy={loading === "review"}
                  busyLabel="Checking…"
                  disabled={!canReview}
                  label="Review token transfer"
                  onPress={() => void buildReview()}
                />
              )}
            </WrenActionShelf>
          ) : undefined
        }
        hero={<View />}
        onBack={onDone}
        title="Send token"
      >
        <View
          importantForAccessibility={
            contactOpen || scanOpen ? "no-hide-descendants" : "auto"
          }
          style={styles.flow}
        >
          {main}
          {message ? (
            <WrenNotice
              message={message.text}
              title={
                message.title ??
                (message.tone === "error" ? "Transfer changed" : "Note")
              }
              tone={message.tone === "error" ? "danger" : "info"}
            />
          ) : null}
        </View>
      </WrenScreen>
      <SendContactPicker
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
      <SendAddressScanner
        error={scanError}
        focused={focused}
        mismatch={scanMismatch}
        onCancel={closeScan}
        onCameraError={() =>
          setScanError(
            "Camera preview could not start. Close the scanner and try again.",
          )
        }
        onLifecycleInactive={() => {
          scanConsumed.current = true;
        }}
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
    </>
  );
}

const styles = StyleSheet.create({
  flow: { gap: wrenSpace[4] },
  centered: { flex: 1, justifyContent: "center", padding: wrenSpace[6] },
});
