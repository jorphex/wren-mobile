import * as Clipboard from "expo-clipboard";
import {
  Stack,
  useFocusEffect,
  useLocalSearchParams,
  useRouter,
} from "expo-router";
import { useSQLiteContext } from "expo-sqlite";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AccessibilityInfo,
  ActivityIndicator,
  AppState,
  BackHandler,
  StyleSheet,
  Text,
  View,
  findNodeHandle,
} from "react-native";

import { RpcAdapterError, RpcRouter } from "../../src/adapters/rpc/router";
import { readEvmChainRegistryInTransaction } from "../../src/adapters/sqlite/chains";
import { listContactsInTransaction } from "../../src/adapters/sqlite/contacts";
import { readAccountRegistryInTransaction } from "../../src/adapters/sqlite/accountRegistry";
import { listAccountProfiles } from "../../src/adapters/sqlite/accountProfiles";
import { subscribeToAccountRegistry } from "../../src/application/accountRegistry";
import { accountDisplayLabels } from "../../src/application/accountLabels";
import { subscribeToChainRegistry } from "../../src/application/chainRegistry";
import {
  NativeTransferPreflightAuthorityError,
  type NativeTransferPreflightRequest,
} from "../../src/application/nativeTransferPreflight";
import { ContractCallPreflightAuthorityError } from "../../src/application/contractCallPreflight";
import { buildNativeMax } from "../../src/application/nativeMax";
import { Erc20TransferExecutionError } from "../../src/application/erc20TransferExecution";
import {
  cancelProductionTransactionExecution,
  executeAndSubmitErc20Transfer,
  executeAndSubmitErc20TransferFeeEdit,
  executeAndSubmitNativeTransfer,
  executeAndSubmitNativeTransferFeeEdit,
} from "../../src/application/transactionExecutionRuntime.native";
import { NativeTransferSubmissionError } from "../../src/application/nativeTransferSubmission";
import {
  discardEip1559FeeEditSource,
  prepareErc20TransferFeeEditSource,
  prepareNativeTransferFeeEditSource,
} from "../../src/application/eip1559FeeEditRuntime.native";
import {
  assetPortfolioTokenDefinition,
  formatAssetAmount,
} from "../../src/application/assetPortfolio";
import { useAssetPortfolio } from "../../src/application/useAssetPortfolio";
import { useEnabledAssetPortfolios } from "../../src/application/useEnabledAssetPortfolios";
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
import { wrenCopyFeedback } from "../../src/components/WrenHaptics";
import { WrenSheet } from "../../src/components/WrenSheet";
import { WrenSelectionOption } from "../../src/components/WrenSelection";
import { RecentRecipientSuggestions } from "../../src/components/recipients/RecentRecipientSuggestions";
import { WrenStateView } from "../../src/components/WrenStateView";
import { useSingleAction } from "../../src/components/useSingleAction";
import { useSingleNavigation } from "../../src/components/useSingleNavigation";
import type { Account, SecretAccount } from "../../src/domain/account";
import { formatBaseUnits } from "../../src/domain/balance";
import type { Eip155ChainId, EvmChainConfig } from "../../src/domain/chain";
import type { Contact } from "../../src/domain/contact";
import {
  NATIVE_TRANSFER_PREFLIGHT_VALIDATION,
  NativeTransferPreflightError,
} from "../../src/domain/nativeTransferPreflight";
import {
  ERC20_TRANSFER_PREFLIGHT_VALIDATION,
  Erc20TransferPreflightError,
} from "../../src/domain/erc20TransferPreflight";
import {
  CONTRACT_CALL_PREFLIGHT_VALIDATION,
  ContractCallPreflightError,
} from "../../src/domain/contractCallPreflight";
import { Erc20TransferSigningError } from "../../src/domain/erc20TransferExecution";
import type { NativeMaxQuote } from "../../src/domain/nativeMaxQuote";
import {
  isSendSupportedChain,
  parseSendRouteAsset,
  type SendRouteAsset,
} from "../../src/domain/sendRouteAsset";
import { parseNativeSendAmount } from "../../src/domain/send";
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
  SendFeeControl,
  SendAddressScanner,
  SendRecipientPicker,
  type ManualRecipientProvenance,
  type RecipientError,
  type RecipientStatus,
} from "../../src/components/send/SendComposer";
import { Erc20TransferComposer } from "../../src/components/send/Erc20SendPresentation";
import { useEip1559FeeControl } from "../../src/components/send/Eip1559FeeControl";
import { networkPresentationName } from "../../src/design/networkPresentation";
import { wrenColors, wrenSpace, wrenTextStyles } from "../../src/design/wren";

const NO_BALANCE_PRIVACY_SCOPES = Object.freeze([]);

interface SendMessage {
  readonly text: string;
  readonly tone: "error" | "notice";
  readonly title?: string;
}

function SendFeedback({
  message,
  feeFailure,
}: {
  message: SendMessage | undefined;
  feeFailure: string | undefined;
}) {
  if (!message && !feeFailure) return null;
  return (
    <View accessibilityLiveRegion="polite">
      <WrenNotice
        title={
          message?.title ??
          (message?.tone === "error"
            ? "Transfer changed"
            : feeFailure
              ? "Fee unavailable"
              : "Note")
        }
        message={message?.text ?? feeFailure!}
        tone={
          message?.tone === "error" || (!message && feeFailure)
            ? "danger"
            : "info"
        }
      />
    </View>
  );
}

interface PublicState {
  readonly signer: SecretAccount;
  readonly accounts: readonly Account[];
  readonly accountLabels: Readonly<Record<string, string>>;
  readonly chain: EvmChainConfig;
  /** Configured names make scanned chain mismatches understandable without CAIP IDs. */
  readonly chains: readonly EvmChainConfig[];
  readonly contacts: readonly Contact[];
}

type SendAssetChoice =
  | Readonly<{
      kind: "native";
      chainId: EvmChainConfig["id"];
      label: string;
      detail: string;
    }>
  | Readonly<{
      kind: "erc20";
      chainId: EvmChainConfig["id"];
      contractAddress: string;
      label: string;
      detail: string;
    }>;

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

function reviewDeadlineFailure(error: unknown): SendMessage | undefined {
  const code =
    error instanceof Erc20TransferExecutionError
      ? error.code
      : (namedErrorCode(error, "NativeTransferExecutionAuthorityError") ??
        namedErrorCode(error, "Erc20TransferExecutionError"));
  if (code === "review-expired")
    return {
      title: "Review expired",
      text: "Check Activity for the latest transfer state before reviewing again.",
      tone: "notice",
    };
  if (code === "preparation-timeout")
    return {
      title: "Network checks timed out",
      text: "Nothing was signed. Try again or check this network's RPC in Control.",
      tone: "error",
    };
  return undefined;
}

function safeFailure(error: unknown, preflight = false): SendMessage {
  const deadlineFailure = reviewDeadlineFailure(error);
  if (deadlineFailure) return deadlineFailure;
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
        text: "Choose the same network in Wallet and Send, then review again.",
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
  if (error instanceof RpcAdapterError) {
    return {
      text:
        error.code === "wrong-chain"
          ? "The RPC answered for another network. Check this network in Control."
          : "Could not reach this network. Try again or check its RPC in Control.",
      title:
        error.code === "wrong-chain"
          ? "Wrong network response"
          : "Network unavailable",
      tone: "error",
    };
  }
  return {
    text: preflight
      ? "Could not check this transfer. Try again."
      : "Could not prepare this transfer. Try again.",
    title: preflight ? "Check failed" : "Review unavailable",
    tone: "error",
  };
}

function erc20Failure(error: unknown): SendMessage {
  const deadlineFailure = reviewDeadlineFailure(error);
  if (deadlineFailure) return deadlineFailure;
  const executionCode =
    error instanceof Erc20TransferExecutionError
      ? error.code
      : namedErrorCode(error, "Erc20TransferExecutionError");
  if (executionCode) {
    if (executionCode === "authority-changed") {
      return {
        text: "The account, network, token, recipient, or fee changed. Review again.",
        title: "Transfer changed",
        tone: "error",
      };
    }
    if (executionCode === "token-unavailable") {
      return {
        text: "This token is no longer available in the wallet.",
        title: "Token unavailable",
        tone: "error",
      };
    }
    if (executionCode === "rpc-failed") {
      return {
        text: "Could not check current network data. Try again.",
        title: "Network unavailable",
        tone: "error",
      };
    }
    if (executionCode === "storage-failed") {
      return {
        text: "Wren could not safely record this transfer. Nothing was signed or sent.",
        title: "Wallet storage unavailable",
        tone: "error",
      };
    }
    if (executionCode === "unavailable") {
      return {
        text: "Secure token review is unavailable right now.",
        title: "Send unavailable",
        tone: "error",
      };
    }
    return {
      text: "Transfer details are invalid. Check them and try again.",
      title: "Transfer invalid",
      tone: "error",
    };
  }
  const authorityCode =
    error instanceof ContractCallPreflightAuthorityError
      ? error.code
      : namedErrorCode(error, "ContractCallPreflightAuthorityError");
  if (authorityCode) {
    if (
      authorityCode === "signer-unavailable" ||
      authorityCode === "network-changed" ||
      authorityCode === "anchor-changed" ||
      authorityCode === "expired"
    ) {
      return {
        text: "The account, network, or fee changed. Review again.",
        title: "Transfer changed",
        tone: "error",
      };
    }
    if (authorityCode === "unsupported-fee-semantics") {
      return {
        text: "This network is not available for token sends.",
        title: "Network unsupported",
        tone: "error",
      };
    }
    if (authorityCode === "rpc-failed") {
      return {
        text: "Could not check current network data. Try again.",
        title: "Network unavailable",
        tone: "error",
      };
    }
    if (authorityCode === "cancelled") {
      return {
        text: "Network checks stopped. Try again.",
        title: "Review stopped",
        tone: "error",
      };
    }
    if (authorityCode === "target-not-contract") {
      return {
        text: "The selected token contract is unavailable.",
        title: "Token unavailable",
        tone: "error",
      };
    }
    return {
      text: "Transfer checks could not use the current details.",
      title: "Review unavailable",
      tone: "error",
    };
  }
  const railCode =
    error instanceof ContractCallPreflightError
      ? error.code
      : namedErrorCode(error, "ContractCallPreflightError");
  if (railCode) {
    if (railCode === CONTRACT_CALL_PREFLIGHT_VALIDATION.InsufficientBalance) {
      return {
        text: "This account needs enough native currency for the network fee.",
        title: "Network fee required",
        tone: "error",
      };
    }
    return {
      text: "Current network checks did not match. Review again.",
      title: "Final checks changed",
      tone: "error",
    };
  }
  const evidenceCode =
    error instanceof Erc20TransferPreflightError
      ? error.code
      : namedErrorCode(error, "Erc20TransferPreflightError");
  if (evidenceCode) {
    if (
      evidenceCode === ERC20_TRANSFER_PREFLIGHT_VALIDATION.TokenBalanceInvalid
    ) {
      return {
        text: "The token balance changed. Review the current balance and try again.",
        title: "Balance changed",
        tone: "error",
      };
    }
    return {
      text: "Fresh network evidence did not match this transfer. Review again.",
      title: "Final checks changed",
      tone: "error",
    };
  }
  const signingCode =
    error instanceof Erc20TransferSigningError
      ? error.code
      : namedErrorCode(error, "Erc20TransferSigningError");
  if (signingCode) {
    return {
      text:
        signingCode === "expired"
          ? "Fee data expired. Review again."
          : "Secure review rejected the prepared transfer. Review again.",
      title: signingCode === "expired" ? "Review expired" : "Review mismatch",
      tone: "error",
    };
  }
  const rpcCode =
    error instanceof RpcAdapterError
      ? error.code
      : namedErrorCode(error, "RpcAdapterError");
  if (rpcCode) {
    return {
      text:
        rpcCode === "wrong-chain"
          ? "The RPC answered for another network. Check this network in Control."
          : "Could not reach this network. Try again or check its RPC in Control.",
      title:
        rpcCode === "wrong-chain"
          ? "Wrong network response"
          : "Network unavailable",
      tone: "error",
    };
  }
  const nativeCode = nativeErc20FailureCode(error);
  if (nativeCode === "E_ERC20_TRANSFER_BUSY") {
    return {
      text: "Finish the open secure action, then try again.",
      title: "Wallet busy",
      tone: "error",
    };
  }
  if (nativeCode === "E_ERC20_TRANSFER_AUTHORITY") {
    return {
      text: "The selected account or network changed. Review again.",
      title: "Transfer changed",
      tone: "error",
    };
  }
  if (nativeCode === "E_ERC20_TRANSFER_REQUEST") {
    return {
      text: "Prepared transfer data changed. Review again.",
      title: "Review data changed",
      tone: "error",
    };
  }
  if (nativeCode === "E_ERC20_TRANSFER_ANALYSIS") {
    return {
      text: "The prepared transfer did not match final checks. Review again.",
      title: "Final checks changed",
      tone: "error",
    };
  }
  if (nativeCode === "E_ERC20_TRANSFER_FEE_POLICY") {
    return {
      text: "Reset the fee to Automatic and review again.",
      title: "Custom fee unavailable",
      tone: "error",
    };
  }
  if (nativeCode === "E_ERC20_TRANSFER_DEVICE_LOCK") {
    return {
      text: "Set a device screen lock before signing.",
      title: "Device lock required",
      tone: "error",
    };
  }
  if (
    nativeCode === "E_ERC20_TRANSFER_AUTHENTICATION" ||
    nativeCode === "E_ERC20_TRANSFER_FAILED"
  ) {
    return {
      text: "Authentication did not complete. Nothing was signed.",
      title: "Authentication failed",
      tone: "error",
    };
  }
  if (nativeCode === "E_ERC20_TRANSFER_UNAVAILABLE") {
    return {
      text: "Secure token review is unavailable right now.",
      title: "Send unavailable",
      tone: "error",
    };
  }
  if (nativeCode === "E_ERC20_TRANSFER_STORAGE") {
    return {
      text: "Secure wallet storage is unavailable right now.",
      title: "Wallet unavailable",
      tone: "error",
    };
  }
  const submissionCode =
    error instanceof NativeTransferSubmissionError
      ? error.code
      : namedErrorCode(error, "NativeTransferSubmissionError");
  if (submissionCode) {
    if (
      submissionCode === "submission-uncertain" ||
      submissionCode === "reconciliation-uncertain"
    ) {
      return {
        text: "The signed transfer may have reached the network. Check Activity before trying again.",
        title: "Submission uncertain",
        tone: "error",
      };
    }
    if (submissionCode === "network-changed") {
      return {
        text: "The network changed before submission. The signed transfer was not sent.",
        title: "Network changed",
        tone: "error",
      };
    }
    return {
      text: "The signed transfer could not be submitted. Open Activity to recover it safely.",
      title: "Submission stopped",
      tone: "error",
    };
  }
  return {
    text: "Wren stopped before signing because this transfer could not be verified.",
    title: "Transfer stopped",
    tone: "error",
  };
}

/** Presentation-only recognition; no classified code grants transaction authority. */
function namedErrorCode(
  error: unknown,
  expectedName: string,
): string | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  try {
    const candidate = error as Readonly<{ code?: unknown; name?: unknown }>;
    return candidate.name === expectedName && typeof candidate.code === "string"
      ? candidate.code
      : undefined;
  } catch {
    return undefined;
  }
}

function nativeErc20FailureCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  try {
    const code = (error as Readonly<{ code?: unknown }>).code;
    return typeof code === "string" && code.startsWith("E_ERC20_TRANSFER_")
      ? code
      : undefined;
  } catch {
    return undefined;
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
  const [contactId, setContactId] = useState<string>();
  const [amountDecimal, setAmountDecimal] = useState("");
  const [contactPickerOpen, setContactPickerOpen] = useState(false);
  const [assetPickerOpen, setAssetPickerOpen] = useState(false);
  const [scanOpen, setScanOpen] = useState(false);
  const [scannedMismatch, setScannedMismatch] = useState<
    Extract<AddressQrChainMatch, { kind: "chain-mismatch" }> | undefined
  >(undefined);
  const [scanError, setScanError] = useState<string>();
  const [copyFeedback, setCopyFeedback] = useState(false);
  const [maxQuote, setMaxQuote] = useState<NativeMaxQuote>();
  const [loading, setLoading] = useState<"max" | "review" | "broadcasting">();
  const [message, setMessage] = useState<SendMessage>();
  const loadGeneration = useRef(0);
  const requestGeneration = useRef(0);
  const activeRouter = useRef<RpcRouter | undefined>(undefined);
  const ensRevalidationAbort = useRef<AbortController | undefined>(undefined);
  const maxAmountDerived = useRef(false);
  const executionAbort = useRef<AbortController | undefined>(undefined);
  const protectedReviewActive = useRef(false);
  const signedSubmissionActive = useRef(false);
  const resetFeeControl = useRef<() => void>(() => undefined);
  const focused = useRef(false);
  const [isFocused, setIsFocused] = useState(false);
  const scanConsumed = useRef(false);
  const scanGeneration = useRef(0);
  const copyFeedbackTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const stageHeading = useRef<Text>(null);
  const vault = useVaultLifecycle(database);
  const enabledAssets = useEnabledAssetPortfolios(
    database,
    assetPickerOpen && publicState !== undefined,
  );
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

  const assetChoices = useMemo<readonly SendAssetChoice[]>(() => {
    if (!publicState) return Object.freeze([]);
    const aggregate =
      "portfolio" in enabledAssets ? enabledAssets.portfolio : undefined;
    const tokenChoices =
      aggregate?.chains.flatMap((chainPortfolio) =>
        isSendSupportedChain(chainPortfolio.chain.id)
          ? chainPortfolio.tokens.flatMap((token) => {
              if (token.balance.phase !== "ready") return [];
              const definition = assetPortfolioTokenDefinition(token);
              return [
                Object.freeze({
                  kind: "erc20" as const,
                  chainId: chainPortfolio.chain.id,
                  contractAddress: definition.contractAddress,
                  label: definition.symbol,
                  detail: networkPresentationName(
                    chainPortfolio.chain.id,
                    chainPortfolio.chain.name,
                  ),
                }),
              ];
            })
          : [],
      ) ?? [];
    return Object.freeze([
      ...publicState.chains
        .filter((chain) => chain.enabled && isSendSupportedChain(chain.id))
        .map((chain) =>
          Object.freeze({
            kind: "native" as const,
            chainId: chain.id,
            label: chain.nativeCurrency.symbol,
            detail: networkPresentationName(chain.id, chain.name),
          }),
        ),
      ...tokenChoices,
    ]);
  }, [enabledAssets, publicState]);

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
    // Once bytes are signed and durable, the outbox owns submission. A
    // background transition must not silently interrupt that handoff.
    if (signedSubmissionActive.current) return;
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
    resetFeeControl.current();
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
    clearMaxAmount();
    setMessage(undefined);
  }, [cancelRequests, clearMaxAmount]);

  const loadPublicData = useCallback(async () => {
    const generation = ++loadGeneration.current;
    setPublicError(undefined);
    setPublicState(undefined);
    try {
      let captured: PublicState | undefined;
      await database.withExclusiveTransactionAsync(async (transaction) => {
        const [accountRegistry, accountProfiles, registry, contacts] =
          await Promise.all([
            readAccountRegistryInTransaction(transaction),
            listAccountProfiles(transaction),
            readEvmChainRegistryInTransaction(transaction),
            listContactsInTransaction(transaction),
          ]);
        const selected = accountRegistry.selected;
        if (!selected || selected.type === "watch") return;
        captured = Object.freeze({
          signer: selected,
          accounts: accountRegistry.accounts,
          accountLabels: accountDisplayLabels(
            accountRegistry.accounts,
            accountProfiles,
          ),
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
        // Android's device-credential prompt temporarily changes AppState.
        // The native signer owns that protected interval and independently
        // rejects a result if foreground authority is lost. Cancelling here
        // would cancel the signer simply because the user authenticated.
        if (protectedReviewActive.current || signedSubmissionActive.current)
          return;
        if (nextState !== "active") {
          loadGeneration.current += 1;
          invalidateReview();
          closeContactPicker();
          closeScanner();
          setAssetPickerOpen(false);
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
        setAssetPickerOpen(false);
        invalidateReview();
        setPublicState(undefined);
      };
    }, [closeContactPicker, closeScanner, invalidateReview, loadPublicData]),
  );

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
  }, []);

  const leaveSend = () => {
    if (router.canGoBack()) router.back();
    else router.replace("/");
  };

  const chooseAsset = useCallback(
    (choice: SendAssetChoice) => {
      cancelRequests();
      ensController.withdraw();
      // Asset changes invalidate amount and fee evidence, not the recipient the
      // user already chose. The recipient is revalidated against the new route.
      setAmountDecimal("");
      setMaxQuote(undefined);
      setMessage(undefined);
      setAssetPickerOpen(false);
      router.setParams(
        choice.kind === "native"
          ? {
              asset: "native",
              chainId: choice.chainId,
              contractAddress: undefined,
            }
          : {
              asset: "erc20",
              chainId: choice.chainId,
              contractAddress: choice.contractAddress,
            },
      );
    },
    [cancelRequests, ensController, router],
  );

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
      if (!(await Clipboard.setStringAsync(resolvedRecipient.address)))
        throw new Error("clipboard-write-failed");
      wrenCopyFeedback();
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

  const prepareFeeSource = useCallback(
    async (signal: AbortSignal) => {
      if (!publicState || !selectedSigner || !canReview) {
        throw new Error("fee-unavailable");
      }
      if (!(await revalidateEnsForAdmission())) {
        throw new Error("recipient-changed");
      }
      const recipient = recipientInput();
      if (!recipient || signal.aborted)
        throw new Error("recipient-unavailable");
      return prepareNativeTransferFeeEditSource(
        database,
        {
          signerId: selectedSigner.id,
          expectedChainId: publicState.chain.id,
          recipient,
          amountDecimal,
        },
        { signal },
      );
    },
    [
      amountDecimal,
      canReview,
      database,
      publicState,
      recipientInput,
      revalidateEnsForAdmission,
      selectedSigner,
    ],
  );
  const feeControl = useEip1559FeeControl(database, prepareFeeSource);
  const consumeFeeEdit = feeControl.consume;
  useEffect(() => {
    resetFeeControl.current = feeControl.reset;
    return () => {
      resetFeeControl.current = () => undefined;
    };
  }, [feeControl.reset]);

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

  const executeTransfer = useCallback(async () => {
    if (
      !publicState ||
      !selectedSigner ||
      !canReview ||
      loading !== undefined ||
      vault.phase !== "ready" ||
      !vault.status.canSignNativeTransfer
    ) {
      return;
    }
    const customFee = consumeFeeEdit();
    cancelRequests();
    const generation = requestGeneration.current;
    const abort = new AbortController();
    executionAbort.current = abort;
    signedSubmissionActive.current = false;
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
      const reviewRequest: NativeTransferPreflightRequest = Object.freeze({
        signerId: selectedSigner.id,
        expectedChainId: publicState.chain.id,
        recipient,
        amountDecimal,
      });
      const executionOptions = {
        signal: abort.signal,
        beforeNativeSigning: async () => {
          protectedReviewActive.current = true;
        },
        afterNativeSigning: async () => {
          protectedReviewActive.current = false;
          signedSubmissionActive.current = true;
          if (
            generation === requestGeneration.current &&
            focused.current &&
            AppState.currentState === "active"
          ) {
            setLoading("broadcasting");
          }
        },
      };
      const result = customFee
        ? await executeAndSubmitNativeTransferFeeEdit(
            database,
            reviewRequest,
            customFee,
            executionOptions,
          )
        : await executeAndSubmitNativeTransfer(
            database,
            reviewRequest,
            executionOptions,
          );
      if (generation !== requestGeneration.current) return;
      if ("operation" in result) {
        signedSubmissionActive.current = false;
        router.replace({
          pathname: "/activity/[operationId]",
          params: { operationId: result.operation.operationId },
        });
        return;
      }
      if (!focused.current || AppState.currentState !== "active") return;
      if (result.outcome === "rejected") {
        setMessage({
          text: "Nothing was signed.",
          title: "Transfer cancelled",
          tone: "notice",
        });
        return;
      }
      if (result.outcome === "expired") {
        setMessage({
          text: "Nothing was signed. Review again to refresh fees.",
          title: "Review expired",
          tone: "notice",
        });
        return;
      }
      if (result.outcome === "interrupted") {
        setMessage(undefined);
        return;
      }
      throw new Error("invalid transfer result");
    } catch (error) {
      if (generation === requestGeneration.current && focused.current) {
        setMessage(safeFailure(error, true));
      }
    } finally {
      if (customFee) {
        void discardEip1559FeeEditSource(
          database,
          customFee.source.operationId,
        ).catch(() => undefined);
      }
      protectedReviewActive.current = false;
      signedSubmissionActive.current = false;
      if (generation === requestGeneration.current) {
        executionAbort.current = undefined;
        setLoading(undefined);
      }
    }
  }, [
    amountDecimal,
    canReview,
    cancelRequests,
    database,
    loading,
    consumeFeeEdit,
    publicState,
    recipientInput,
    revalidateEnsForAdmission,
    router,
    selectedSigner,
    vault,
  ]);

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
    closeContactPicker();
  };

  const acceptScannedAddress = useCallback(
    (scanned: ParsedAddressQr) => {
      if (!publicState) return;
      cancelRequests();
      clearMaxAmount();
      ensController.withdraw();
      setCopyFeedback(false);
      setEnsObservation(undefined);
      setRecipientError(undefined);
      setRecipientStatus("resolved");
      setContactId(undefined);
      setManualRecipientProvenance("scanned");
      setManualAddress(scanned.address);
      if (scanned.nativeValueBaseUnits !== undefined) {
        maxAmountDerived.current = false;
        setAmountDecimal(
          formatBaseUnits(
            scanned.nativeValueBaseUnits,
            publicState.chain.nativeCurrency.decimals,
          ),
        );
      }
      closeScanner();
    },
    [cancelRequests, clearMaxAmount, closeScanner, ensController, publicState],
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
      const parsed = parseAddressQr(data, "native-payment");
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
    <View style={styles.flow}>
      <SendFeedback message={message} feeFailure={feeControl.failure} />
      <WrenActionShelf>
        <WrenButton
          accessibilityHint="Opens the protected review before anything is signed"
          busy={loading === "review"}
          busyLabel="Preparing review…"
          disabled={
            !canReview ||
            loading !== undefined ||
            vault.phase !== "ready" ||
            !vault.status.canSignNativeTransfer
          }
          label="Review"
          onPress={() => void executeTransfer()}
        />
      </WrenActionShelf>
    </View>
  );

  if (publicError) {
    return (
      <WrenScreen onBack={leaveSend} title="Send">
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
      <WrenScreen onBack={leaveSend} title="Send">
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
      <WrenScreen onBack={leaveSend} title="Send">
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
      <WrenScreen onBack={leaveSend} title="Send">
        <View style={styles.centered}>
          <WrenStateView
            actionLabel="Choose network in Wallet"
            kind="empty"
            message="Select Ethereum, Base, or Sepolia in Wallet to send. Enable the network in Control if needed."
            onAction={() =>
              navigateOnce({
                pathname: "/",
                params: { sheet: "network", origin: "send" },
              })
            }
            title="Send unavailable"
          />
        </View>
      </WrenScreen>
    );
  }

  if (
    routeAsset.chainId !== undefined &&
    routeAsset.chainId !== publicState.chain.id
  ) {
    const assetNetworkName = networkPresentationName(
      routeAsset.chainId,
      publicState.chains.find((chain) => chain.id === routeAsset.chainId)
        ?.name ?? routeAsset.chainId,
    );
    return (
      <>
        <WrenScreen onBack={leaveSend} title="Send">
          <View style={styles.centered}>
            <WrenStateView
              actionLabel="Choose network in Wallet"
              kind="empty"
              message={`This asset uses ${assetNetworkName}. Wallet is using ${networkPresentationName(publicState.chain.id, publicState.chain.name)}.`}
              onAction={() =>
                void navigateOnce({
                  pathname: "/",
                  params: { sheet: "network", origin: "send" },
                })
              }
              title="Choose the sending network"
            />
            <WrenButton
              label="Choose another asset"
              variant="secondary"
              onPress={() => setAssetPickerOpen(true)}
            />
          </View>
        </WrenScreen>
        <SendAssetChooser
          choices={assetChoices}
          current={routeAsset}
          currentChainId={publicState.chain.id}
          error={
            enabledAssets.phase === "error" ? enabledAssets.message : undefined
          }
          loading={enabledAssets.phase === "loading"}
          onChoose={chooseAsset}
          onClose={() => setAssetPickerOpen(false)}
          visible={assetPickerOpen}
        />
      </>
    );
  }

  if (routeAsset.kind === "erc20") {
    if (
      vault.phase !== "ready" ||
      vault.status.qualificationBuild !== true ||
      vault.status.canTransferErc20 !== true
    ) {
      return (
        <WrenScreen onBack={leaveSend} title="Send token">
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
      <>
        <Erc20SendScreen
          canEditFees={vault.status.canEditEip1559Fees === true}
          focused={isFocused}
          key={`${routeAsset.chainId}:${routeAsset.contractAddress}`}
          onChooseAsset={() => setAssetPickerOpen(true)}
          onDone={leaveSend}
          onOpenOperation={(operationId) =>
            router.replace({
              pathname: "/activity/[operationId]",
              params: { operationId },
            })
          }
          publicState={publicState}
          route={routeAsset}
        />
        <SendAssetChooser
          choices={assetChoices}
          current={routeAsset}
          currentChainId={publicState.chain.id}
          error={
            enabledAssets.phase === "error" ? enabledAssets.message : undefined
          }
          loading={enabledAssets.phase === "loading"}
          onChoose={chooseAsset}
          onClose={() => setAssetPickerOpen(false)}
          visible={assetPickerOpen}
        />
      </>
    );
  }

  if (loading === "broadcasting") {
    return (
      <BroadcastingTransferScreen
        networkName={networkPresentationName(
          publicState.chain.id,
          publicState.chain.name,
        )}
      />
    );
  }

  return (
    <>
      <WrenScreen actionShelf={actionShelf} onBack={leaveSend} title="Send">
        <View
          importantForAccessibility={
            contactPickerOpen || scanOpen ? "no-hide-descendants" : "auto"
          }
          style={styles.flow}
        >
          <NativeTransferComposer
            amountsHidden={privacy.accountValuesHidden}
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
            canReview={canReview && loading === undefined}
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
            feeControl={
              vault.phase === "ready" &&
              vault.status.qualificationBuild === true &&
              vault.status.canEditEip1559Fees === true ? (
                <SendFeeControl
                  busy={feeControl.busy}
                  custom={Boolean(feeControl.custom)}
                  disabled={
                    !canReview || loading !== undefined || feeControl.busy
                  }
                  onPress={feeControl.open}
                />
              ) : null
            }
            scannerOpen={scanOpen}
            manualAddress={manualAddress}
            manualCanonicalAddress={
              resolvedRecipient?.kind === "address"
                ? resolvedRecipient.address
                : undefined
            }
            manualRecipientProvenance={manualRecipientProvenance}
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
              setManualAddress("");
            }}
            onChooseAsset={() => setAssetPickerOpen(true)}
            onOpenContacts={openContactPicker}
            onOpenScanner={openScanner}
            onCopyRecipient={() => void copyResolvedRecipient()}
            onRefreshBalance={nativeBalance.refresh}
            onReview={() => void executeTransfer()}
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
            signerLabel={
              publicState.accountLabels[publicState.signer.id] ?? "Local wallet"
            }
          />
          {vault.phase === "error" ? (
            <WrenNotice
              message="Secure signing could not be checked."
              title="Signing unavailable"
              tone="warning"
            >
              <WrenButton
                label="Try again"
                onPress={vault.refresh}
                variant="secondary"
              />
            </WrenNotice>
          ) : vault.phase === "ready" && !vault.status.canSignNativeTransfer ? (
            <WrenNotice
              message="This wallet cannot sign transfers on this device."
              title="Signing unavailable"
              tone="warning"
            />
          ) : null}
        </View>
      </WrenScreen>
      <SendRecipientPicker
        accountLabels={publicState.accountLabels}
        accounts={publicState.accounts}
        contacts={publicState.contacts}
        onChooseAccount={(account) => {
          setManualRecipient(account.address);
          closeContactPicker();
        }}
        onChooseContact={chooseContact}
        onClose={closeContactPicker}
        onShown={() => contactPickerFlight.release()}
        open={contactPickerOpen}
      />
      <SendAddressScanner
        acceptsNativeAmount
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
      <SendAssetChooser
        choices={assetChoices}
        current={routeAsset}
        currentChainId={publicState.chain.id}
        error={
          enabledAssets.phase === "error" ? enabledAssets.message : undefined
        }
        loading={enabledAssets.phase === "loading"}
        onChoose={chooseAsset}
        onClose={() => setAssetPickerOpen(false)}
        visible={assetPickerOpen}
      />
      {feeControl.sheet}
    </>
  );
}

function Erc20SendScreen({
  canEditFees,
  focused,
  onChooseAsset,
  onDone,
  onOpenOperation,
  publicState,
  route,
}: {
  readonly canEditFees: boolean;
  readonly focused: boolean;
  readonly onChooseAsset: () => void;
  readonly onDone: () => void;
  readonly onOpenOperation: (operationId: string) => void;
  readonly publicState: PublicState;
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
  const [message, setMessage] = useState<SendMessage>();
  const [loading, setLoading] = useState<"review" | "broadcasting">();
  const [contactOpen, setContactOpen] = useState(false);
  const [scanOpen, setScanOpen] = useState(false);
  const [scanError, setScanError] = useState<string>();
  const [scanMismatch, setScanMismatch] = useState<
    Extract<AddressQrChainMatch, { kind: "chain-mismatch" }> | undefined
  >();
  const generation = useRef(0);
  const execution = useRef<AbortController | undefined>(undefined);
  const ensAdmission = useRef<AbortController | undefined>(undefined);
  const appIsActive = useRef(AppState.currentState === "active");
  const protectedReviewActive = useRef(false);
  const signedSubmissionActive = useRef(false);
  const resetTokenFeeControl = useRef<() => void>(() => undefined);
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
    if (signedSubmissionActive.current) return;
    generation.current += 1;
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
    resetTokenFeeControl.current();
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
      // Android authentication is part of the native review. The native
      // boundary remains authoritative while its system prompt is visible.
      if (protectedReviewActive.current || signedSubmissionActive.current)
        return;
      if (appIsActive.current) return;
      // Priced evidence is foreground-bound. A background transition discards
      // it and interrupts any native review owned by this screen.
      cancel();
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
    const frame = requestAnimationFrame(() => {
      const node = findNodeHandle(heading.current);
      if (node) AccessibilityInfo.setAccessibilityFocus(node);
    });
    return () => cancelAnimationFrame(frame);
  }, []);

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

  const prepareTokenFeeSource = useCallback(
    async (signal: AbortSignal) => {
      if (!canReview || !resolvedRecipient || amount === undefined) {
        throw new Error("fee-unavailable");
      }
      if (!(await revalidateEns())) throw new Error("recipient-changed");
      if (signal.aborted) throw new Error("cancelled");
      return prepareErc20TransferFeeEditSource(
        database,
        {
          signerId: publicState.signer.id,
          contractAddress: route.contractAddress,
          recipient: resolvedRecipient.address,
          amountBaseUnits: amount,
        },
        { signal },
      );
    },
    [
      amount,
      canReview,
      database,
      publicState.signer.id,
      resolvedRecipient,
      revalidateEns,
      route.contractAddress,
    ],
  );
  const feeControl = useEip1559FeeControl(database, prepareTokenFeeSource);
  const consumeTokenFeeEdit = feeControl.consume;
  useEffect(() => {
    resetTokenFeeControl.current = feeControl.reset;
    return () => {
      resetTokenFeeControl.current = () => undefined;
    };
  }, [feeControl.reset]);

  const executeTransfer = useCallback(async () => {
    if (!canReview || !resolvedRecipient || amount === undefined) return;
    const customFee = consumeTokenFeeEdit();
    cancel();
    const request = generation.current;
    const abort = new AbortController();
    execution.current = abort;
    signedSubmissionActive.current = false;
    setLoading("review");
    setMessage(undefined);
    try {
      if (!(await revalidateEns())) {
        throw new Erc20TransferExecutionError("authority-changed");
      }
      if (request !== generation.current || !focused || !appIsActive.current)
        return;
      const transferInput = {
        signerId: publicState.signer.id,
        contractAddress: route.contractAddress,
        recipient: resolvedRecipient.address,
        amountBaseUnits: amount,
      };
      const executionOptions = {
        signal: abort.signal,
        beforeNativeSigning: async () => {
          protectedReviewActive.current = true;
        },
        afterNativeSigning: async () => {
          protectedReviewActive.current = false;
          signedSubmissionActive.current = true;
          if (
            request === generation.current &&
            focused &&
            appIsActive.current
          ) {
            setLoading("broadcasting");
          }
        },
      };
      const result = customFee
        ? await executeAndSubmitErc20TransferFeeEdit(
            database,
            transferInput,
            customFee,
            executionOptions,
          )
        : await executeAndSubmitErc20Transfer(
            database,
            transferInput,
            executionOptions,
          );
      if (request !== generation.current) return;
      if ("operation" in result) {
        signedSubmissionActive.current = false;
        onOpenOperation(result.operation.operationId);
        return;
      }
      if (!focused || !appIsActive.current) return;
      if (result.outcome === "rejected") {
        setMessage({
          text: "Nothing was signed.",
          title: "Transfer cancelled",
          tone: "notice",
        });
      } else if (result.outcome === "expired") {
        setMessage({
          text: "Nothing was signed. Review again to refresh fees.",
          title: "Review expired",
          tone: "notice",
        });
      } else if (result.outcome === "interrupted") {
        setMessage(undefined);
      }
    } catch (error) {
      if (request === generation.current && focused && appIsActive.current) {
        setMessage(erc20Failure(error));
      }
    } finally {
      if (customFee) {
        void discardEip1559FeeEditSource(
          database,
          customFee.source.operationId,
        ).catch(() => undefined);
      }
      protectedReviewActive.current = false;
      signedSubmissionActive.current = false;
      if (request === generation.current) {
        execution.current = undefined;
        setLoading(undefined);
      }
    }
  }, [
    amount,
    canReview,
    cancel,
    database,
    consumeTokenFeeEdit,
    focused,
    onOpenOperation,
    publicState.signer.id,
    resolvedRecipient,
    revalidateEns,
    route.contractAddress,
  ]);

  const setRecipient = useCallback(
    (value: string, source: ManualRecipientProvenance = "manual") => {
      cancel();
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
  if (definition && loading === "broadcasting") {
    return (
      <BroadcastingTransferScreen
        networkName={networkPresentationName(
          publicState.chain.id,
          publicState.chain.name,
        )}
      />
    );
  }
  const main = definition ? (
    <Erc20TransferComposer
      accountValuesHidden={privacy.accountValuesHidden}
      amountDecimal={amountDecimal}
      amountTooHigh={amountTooHigh}
      canUseMax={
        knownBalance !== undefined &&
        !privacy.accountValuesHidden &&
        loading === undefined
      }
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
      feeControl={
        canEditFees ? (
          <SendFeeControl
            busy={feeControl.busy}
            custom={Boolean(feeControl.custom)}
            disabled={!canReview || feeControl.busy || loading !== undefined}
            onPress={feeControl.open}
          />
        ) : null
      }
      onAmountChange={(value) => {
        cancel();
        setAmountDecimal(value);
      }}
      onUseMax={() => {
        if (knownBalance === undefined || privacy.accountValuesHidden) return;
        cancel();
        setAmountDecimal(formatBaseUnits(knownBalance, definition.decimals));
      }}
      onChooseAsset={onChooseAsset}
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
      signerLabel={
        publicState.accountLabels[publicState.signer.id] ?? "Local wallet"
      }
    />
  ) : portfolio.phase === "ready" ? (
    <WrenStateView
      actionLabel="Refresh assets"
      kind="empty"
      message="This token is not in the current wallet inventory."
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
            <View style={styles.flow}>
              <SendFeedback message={message} feeFailure={feeControl.failure} />
              <WrenActionShelf>
                <WrenButton
                  busy={loading === "review"}
                  busyLabel="Preparing review…"
                  disabled={!canReview}
                  label="Review"
                  onPress={() => void executeTransfer()}
                />
              </WrenActionShelf>
            </View>
          ) : undefined
        }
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
        </View>
      </WrenScreen>
      <SendRecipientPicker
        accountLabels={publicState.accountLabels}
        accounts={publicState.accounts}
        contacts={publicState.contacts}
        onChooseAccount={(account) => {
          setRecipient(account.address);
          closeContacts();
        }}
        onChooseContact={(contact) => {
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
      {feeControl.sheet}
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

function SendAssetChooser({
  choices,
  current,
  currentChainId,
  error,
  loading,
  onChoose,
  onClose,
  visible,
}: Readonly<{
  choices: readonly SendAssetChoice[];
  current: Exclude<SendRouteAsset, { readonly kind: "invalid" }>;
  currentChainId: Eip155ChainId;
  error: string | undefined;
  loading: boolean;
  onChoose: (choice: SendAssetChoice) => void;
  onClose: () => void;
  visible: boolean;
}>) {
  const selected = (choice: SendAssetChoice) =>
    choice.kind === current.kind &&
    choice.chainId === (current.chainId ?? currentChainId) &&
    (choice.kind === "native" ||
      (current.kind === "erc20" &&
        choice.contractAddress === current.contractAddress));
  return (
    <WrenSheet onClose={onClose} title="Send asset" visible={visible}>
      <View style={styles.assetChoices}>
        {choices.map((choice) => (
          <WrenSelectionOption
            accessibilityHint={`Sends on ${choice.detail}`}
            key={
              choice.kind === "native"
                ? `${choice.chainId}:native`
                : `${choice.chainId}:${choice.contractAddress}`
            }
            label={`${choice.label} · ${choice.detail}`}
            onPress={() => onChoose(choice)}
            selected={selected(choice)}
          />
        ))}
        {loading ? (
          <Text accessibilityLiveRegion="polite" style={styles.assetChoiceNote}>
            Loading token balances…
          </Text>
        ) : null}
        {error ? (
          <Text accessibilityRole="alert" style={styles.assetChoiceNote}>
            Token balances are unavailable. Native assets can still be chosen.
          </Text>
        ) : null}
      </View>
    </WrenSheet>
  );
}

function BroadcastingTransferScreen({
  networkName,
}: Readonly<{ networkName: string }>) {
  const heading = useRef<Text>(null);

  useEffect(() => {
    const back = BackHandler.addEventListener("hardwareBackPress", () => true);
    const frame = requestAnimationFrame(() => {
      const node = findNodeHandle(heading.current);
      if (node) AccessibilityInfo.setAccessibilityFocus(node);
    });
    return () => {
      back.remove();
      cancelAnimationFrame(frame);
    };
  }, []);

  return (
    <>
      <Stack.Screen options={{ gestureEnabled: false }} />
      <WrenScreen
        hero={
          <View style={styles.broadcastHeader}>
            <ActivityIndicator color={wrenColors.gold} size="small" />
            <Text
              accessibilityRole="header"
              ref={heading}
              style={wrenTextStyles.title}
            >
              Sending…
            </Text>
          </View>
        }
        scroll={false}
        title="Sending"
      >
        <View style={styles.broadcastBody}>
          <Text style={styles.broadcastMessage}>
            Waiting for {networkName} to accept the signed transfer.
          </Text>
        </View>
      </WrenScreen>
    </>
  );
}

const styles = StyleSheet.create({
  flow: { gap: wrenSpace[4] },
  centered: { gap: wrenSpace[3], padding: wrenSpace[6] },
  broadcastHeader: {
    alignItems: "center",
    flexDirection: "row",
    gap: wrenSpace[3],
  },
  broadcastBody: { paddingTop: wrenSpace[2] },
  broadcastMessage: {
    ...wrenTextStyles.body,
    color: wrenColors.textTertiary,
    maxWidth: 520,
  },
  assetChoices: { gap: wrenSpace[2] },
  assetChoiceNote: {
    ...wrenTextStyles.small,
    color: wrenColors.textMuted,
    marginTop: wrenSpace[1],
  },
});
