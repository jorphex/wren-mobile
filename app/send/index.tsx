import * as Clipboard from "expo-clipboard";
import {
  Stack,
  useFocusEffect,
  useLocalSearchParams,
  useRouter,
} from "expo-router";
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

import { usePublicDatabase } from "../../src/components/PublicDatabaseProvider";
import { RpcAdapterError, RpcRouter } from "../../src/adapters/rpc/router";
import { readEvmChainRegistryInTransaction } from "../../src/adapters/sqlite/chains";
import { listContactsInTransaction } from "../../src/adapters/sqlite/contacts";
import { readAccountRegistryInTransaction } from "../../src/adapters/sqlite/accountRegistry";
import { listAccountProfiles } from "../../src/adapters/sqlite/accountProfiles";
import { subscribeToAccountRegistry } from "../../src/application/accountRegistry";
import { accountDisplayLabels } from "../../src/application/accountLabels";
import {
  readChainRegistry,
  selectActiveChain,
  subscribeToChainRegistry,
} from "../../src/application/chainRegistry";
import { nativeAuthorityCoordinator } from "../../src/application/nativeSecretAccounts";
import WrenVaultModule from "../../modules/wren-vault";
import {
  NativeTransferPreflightAuthorityError,
  type NativeTransferPreflightRequest,
} from "../../src/application/nativeTransferPreflight";
import { ContractCallPreflightAuthorityError } from "../../src/application/contractCallPreflight";
import { NativeTransferExecutionAuthorityError } from "../../src/application/nativeTransferExecution";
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
import { useCopyFeedback } from "../../src/components/useCopyFeedback";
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
  EnsNameHasNoAddressError,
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

function ensFailureKind(error: unknown): RecipientError {
  return error instanceof EnsNameHasNoAddressError
    ? "ens-no-record"
    : "ens-unavailable";
}

function reviewDeadlineFailure(error: unknown): SendMessage | undefined {
  if (!(
    error instanceof NativeTransferExecutionAuthorityError ||
    error instanceof Erc20TransferExecutionError
  ))
    return undefined;
  const { code } = error;
  if (code === "review-expired")
    return {
      title: "Review expired",
      text: "Check Activity for the latest transfer state before reviewing again.",
      tone: "notice",
    };
  if (code === "preparation-timeout")
    return {
      title: "Network checks timed out",
      text: "Nothing was signed. Try again or check your network settings in Control.",
      tone: "error",
    };
  return undefined;
}

function sendError(title: string, text: string): SendMessage {
  return { text, title, tone: "error" };
}

function rpcFailure(error: RpcAdapterError): SendMessage {
  return error.code === "wrong-chain"
    ? sendError(
        "Wrong network response",
        "This network returned an unexpected response. Check your network settings in Control.",
      )
    : sendError(
        "Network unavailable",
        "Could not reach this network. Try again or check your network settings in Control.",
      );
}

function nativeTransferFailure(error: unknown): SendMessage {
  const deadlineFailure = reviewDeadlineFailure(error);
  if (deadlineFailure) return deadlineFailure;
  if (error instanceof NativeTransferPreflightAuthorityError) {
    if (error.code === "unsupported-fee-semantics") {
      return sendError(
        "Network unsupported",
        "Sending isn’t supported on this network yet.",
      );
    }
    if (error.code === "signer-unavailable") {
      return sendError(
        "Wallet changed",
        "This wallet is no longer available. Choose it again.",
      );
    }
    if (error.code === "network-changed") {
      return sendError(
        "Network changed",
        "Check the asset’s network and review the transfer again.",
      );
    }
  }
  if (
    error instanceof NativeTransferPreflightError &&
    error.code === NATIVE_TRANSFER_PREFLIGHT_VALIDATION.InsufficientBalance
  ) {
    return sendError(
      "Network fee required",
      "You don’t have enough funds to cover the network fee.",
    );
  }
  if (error instanceof RpcAdapterError) return rpcFailure(error);
  const nativeFailure = readNativeFailure(error, NATIVE_TRANSFER_FAILURES);
  if (nativeFailure) return nativeFailure;
  if (error instanceof NativeTransferSubmissionError) {
    return submissionFailure(error);
  }
  return sendError("Check failed", "Could not check this transfer. Try again.");
}

function submissionFailure(error: NativeTransferSubmissionError): SendMessage {
  const { code: submissionCode } = error;
  if (
    submissionCode === "submission-uncertain" ||
    submissionCode === "reconciliation-uncertain"
  ) {
    return sendError(
      "Submission uncertain",
      "The signed transfer may have reached the network. Check Activity before trying again.",
    );
  }
  if (submissionCode === "network-changed") {
    return sendError(
      "Network changed",
      "The network changed before submission. The signed transfer was not sent.",
    );
  }
  return sendError(
    "Submission stopped",
    "Couldn’t send the signed transfer. Open Activity to check its status or retry.",
  );
}

function erc20Failure(error: unknown): SendMessage {
  const deadlineFailure = reviewDeadlineFailure(error);
  if (deadlineFailure) return deadlineFailure;
  if (error instanceof Erc20TransferExecutionError) {
    const { code: executionCode } = error;
    if (executionCode === "authority-changed") {
      return sendError(
        "Transfer changed",
        "The account, network, token, recipient, or fee changed. Review again.",
      );
    }
    if (executionCode === "token-unavailable") {
      return sendError(
        "Token unavailable",
        "This token is no longer available in the wallet.",
      );
    }
    if (executionCode === "rpc-failed") {
      return sendError(
        "Network unavailable",
        "Could not check current network data. Try again.",
      );
    }
    if (executionCode === "storage-failed") {
      return sendError(
        "Wallet storage unavailable",
        "Wren could not safely record this transfer. Nothing was signed or sent.",
      );
    }
    if (executionCode === "unavailable") {
      return sendError(
        "Send unavailable",
        "Secure token review is unavailable right now.",
      );
    }
    return sendError(
      "Transfer invalid",
      "Transfer details are invalid. Check them and try again.",
    );
  }
  if (error instanceof ContractCallPreflightAuthorityError) {
    const { code: authorityCode } = error;
    if (
      authorityCode === "signer-unavailable" ||
      authorityCode === "network-changed" ||
      authorityCode === "anchor-changed" ||
      authorityCode === "expired"
    ) {
      return sendError(
        "Transfer changed",
        "The account, network, or fee changed. Review again.",
      );
    }
    if (authorityCode === "unsupported-fee-semantics") {
      return sendError(
        "Network unsupported",
        "This network is not available for token sends.",
      );
    }
    if (authorityCode === "rpc-failed") {
      return sendError(
        "Network unavailable",
        "Could not check current network data. Try again.",
      );
    }
    if (authorityCode === "cancelled") {
      return sendError("Review stopped", "Network checks stopped. Try again.");
    }
    if (authorityCode === "target-not-contract") {
      return sendError(
        "Token unavailable",
        "The selected token contract is unavailable.",
      );
    }
    return sendError(
      "Review unavailable",
      "Transfer checks could not use the current details.",
    );
  }
  if (error instanceof ContractCallPreflightError) {
    const { code: railCode } = error;
    if (railCode === CONTRACT_CALL_PREFLIGHT_VALIDATION.InsufficientBalance) {
      return sendError(
        "Network fee required",
        "You don’t have enough funds to cover the network fee.",
      );
    }
    return sendError(
      "Details changed",
      "Network fees or balances changed. Please review again.",
    );
  }
  if (error instanceof Erc20TransferPreflightError) {
    const { code: evidenceCode } = error;
    if (
      evidenceCode === ERC20_TRANSFER_PREFLIGHT_VALIDATION.TokenBalanceInvalid
    ) {
      return sendError(
        "Balance changed",
        "The token balance changed. Review the current balance and try again.",
      );
    }
    return sendError(
      "Details changed",
      "Network fees or balances changed. Please review again.",
    );
  }
  if (error instanceof Erc20TransferSigningError) {
    const { code: signingCode } = error;
    return {
      text:
        signingCode === "expired"
          ? "Fee data expired. Review again."
          : "Transfer details changed before signing. Please review again.",
      title: signingCode === "expired" ? "Review expired" : "Details changed",
      tone: "error",
    };
  }
  if (error instanceof RpcAdapterError) return rpcFailure(error);
  const nativeFailure = readNativeFailure(error, NATIVE_ERC20_FAILURES);
  if (nativeFailure) return nativeFailure;
  if (error instanceof NativeTransferSubmissionError) {
    return submissionFailure(error);
  }
  return sendError(
    "Transfer stopped",
    "Wren stopped before signing because this transfer could not be verified.",
  );
}

const NATIVE_ERC20_FAILURES = new Map<string, SendMessage>([
  [
    "E_ERC20_TRANSFER_BUSY",
    sendError(
      "Wallet busy",
      "Finish the current signing prompt, then try again.",
    ),
  ],
  [
    "E_ERC20_TRANSFER_AUTHORITY",
    sendError(
      "Transfer changed",
      "The selected account or network changed. Review again.",
    ),
  ],
  [
    "E_ERC20_TRANSFER_REQUEST",
    sendError(
      "Details changed",
      "Transfer details changed. Please review again.",
    ),
  ],
  [
    "E_ERC20_TRANSFER_ANALYSIS",
    sendError(
      "Details changed",
      "Network fees or balances changed. Please review again.",
    ),
  ],
  [
    "E_ERC20_TRANSFER_FEE_POLICY",
    sendError(
      "Custom fee unavailable",
      "Reset the fee to Automatic and review again.",
    ),
  ],
  [
    "E_ERC20_TRANSFER_DEVICE_LOCK",
    sendError(
      "Device lock required",
      "Set a device screen lock before signing.",
    ),
  ],
  [
    "E_ERC20_TRANSFER_AUTHENTICATION",
    sendError(
      "Authentication failed",
      "Authentication did not complete. Nothing was signed.",
    ),
  ],
  [
    "E_ERC20_TRANSFER_FAILED",
    sendError(
      "Authentication failed",
      "Authentication did not complete. Nothing was signed.",
    ),
  ],
  [
    "E_ERC20_TRANSFER_UNAVAILABLE",
    sendError(
      "Send unavailable",
      "Secure token review is unavailable right now.",
    ),
  ],
  [
    "E_ERC20_TRANSFER_STORAGE",
    sendError(
      "Wallet unavailable",
      "Secure wallet storage is unavailable right now.",
    ),
  ],
]);

const NATIVE_TRANSFER_FAILURES = new Map<string, SendMessage>([
  [
    "E_NATIVE_TRANSFER_BUSY",
    sendError(
      "Wallet busy",
      "Finish the current signing prompt, then try again.",
    ),
  ],
  [
    "E_NATIVE_TRANSFER_DEVICE_LOCK_REQUIRED",
    sendError(
      "Device lock required",
      "Turn on a device passcode or biometric lock, then try again.",
    ),
  ],
  [
    "E_NATIVE_TRANSFER_UNAVAILABLE",
    sendError(
      "Review unavailable",
      "Transfer signing isn’t available in this version of Wren.",
    ),
  ],
  [
    "E_NATIVE_TRANSFER_INVALID_REQUEST",
    sendError(
      "Details changed",
      "Transfer details changed before signing. Please review again.",
    ),
  ],
  [
    "E_NATIVE_TRANSFER_FAILED",
    sendError(
      "Authentication did not finish",
      "Nothing was signed. Try again when ready.",
    ),
  ],
]);

function readNativeFailure(
  error: unknown,
  failures: ReadonlyMap<string, SendMessage>,
): SendMessage | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  try {
    const { code } = error as { readonly code?: unknown };
    return typeof code === "string" ? failures.get(code) : undefined;
  } catch {
    return undefined;
  }
}

export default function SendScreen() {
  const database = usePublicDatabase();
  const router = useRouter();
  const params = useLocalSearchParams<{
    asset?: string | string[];
    chainId?: string | string[];
    contractAddress?: string | string[];
  }>();
  const navigateOnce = useSingleNavigation();
  const contactPickerFlight = useSingleAction();
  const scanFlight = useSingleAction();
  const [publicSnapshot, setPublicState] = useState<PublicState>();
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
  const [copiedRecipient, showCopyFeedback, clearCopyFeedback] =
    useCopyFeedback<string>();
  const [maxQuote, setMaxQuote] = useState<NativeMaxQuote>();
  const [loading, setLoading] = useState<"max" | "review" | "broadcasting">();
  const [message, setMessage] = useState<SendMessage>();
  const loadGeneration = useRef(0);
  const chainSelectionOrigin = useRef(Symbol("Send chain selection"));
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
  const stageHeading = useRef<Text>(null);
  const vault = useVaultLifecycle(database);
  const openSweep =
    vault.status?.qualificationBuild && vault.status.canSignSweepCall
      ? () => navigateOnce("/send/sweep")
      : undefined;
  const enabledAssets = useEnabledAssetPortfolios(
    database,
    assetPickerOpen && publicSnapshot !== undefined,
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
  const assetChainId =
    routeAsset.kind === "invalid" ? undefined : routeAsset.chainId;
  const publicState = useMemo(() => {
    if (!publicSnapshot || !assetChainId) return publicSnapshot;
    const chain = publicSnapshot.chains.find(
      ({ id, enabled }) => id === assetChainId && enabled,
    );
    return chain ? { ...publicSnapshot, chain } : publicSnapshot;
  }, [assetChainId, publicSnapshot]);

  const prepareSendChain = useCallback(
    async (chainId: Eip155ChainId, assertCurrent: () => void) => {
      const registry = await readChainRegistry(database);
      assertCurrent();
      if (registry.selected.id !== chainId) {
        await selectActiveChain(database, nativeAuthorityCoordinator, chainId, {
          origin: chainSelectionOrigin.current,
          beforeCommit: assertCurrent,
        });
        assertCurrent();
      }
    },
    [database],
  );

  const assetChoices = useMemo<readonly SendAssetChoice[]>(() => {
    if (!publicState) return Object.freeze([]);
    const aggregate =
      "portfolio" in enabledAssets ? enabledAssets.portfolio : undefined;
    const tokenChoices =
      aggregate?.chains.flatMap((chainPortfolio) =>
        isSendSupportedChain(chainPortfolio.chain.id, "erc20")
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
      const unsubscribeChain = subscribeToChainRegistry((origin) => {
        if (origin !== chainSelectionOrigin.current) reloadAuthority();
      });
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

  const resolvedRecipient = useMemo((): ResolvedSendRecipient | undefined => {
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
  const copyResolvedRecipient = useCallback(async () => {
    if (!resolvedRecipient) return;
    try {
      if (!(await Clipboard.setStringAsync(resolvedRecipient.address)))
        throw new Error("clipboard-write-failed");
      showCopyFeedback(resolvedRecipient.address);
    } catch {
      setMessage({ text: "Could not copy the full address.", tone: "error" });
    }
  }, [resolvedRecipient, showCopyFeedback]);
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
      if (!publicState || !selectedSigner || !resolvedRecipient || !canReview) {
        throw new Error("fee-unavailable");
      }
      if (!(await revalidateEnsForAdmission())) {
        throw new Error("recipient-changed");
      }
      await prepareSendChain(publicState.chain.id, () => {
        if (
          signal.aborted ||
          !focused.current ||
          AppState.currentState !== "active"
        )
          throw new Error("recipient-unavailable");
      });
      return prepareNativeTransferFeeEditSource(
        database,
        {
          signerId: selectedSigner.id,
          expectedChainId: publicState.chain.id,
          recipient: resolvedRecipient,
          amountDecimal,
        },
        { signal },
      );
    },
    [
      amountDecimal,
      canReview,
      database,
      prepareSendChain,
      publicState,
      resolvedRecipient,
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
    const recipient = resolvedRecipient;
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
          text: "This ENS name changed or couldn’t be checked on Ethereum Mainnet. Verify the full address before continuing.",
          tone: "error",
        });
        setLoading(undefined);
      }
      return;
    }
    if (
      generation !== requestGeneration.current ||
      !focused.current ||
      AppState.currentState !== "active"
    )
      return;
    try {
      await prepareSendChain(publicState.chain.id, () => {
        if (
          generation !== requestGeneration.current ||
          !focused.current ||
          AppState.currentState !== "active"
        )
          throw new Error("Max cancelled");
      });
      const rpc = new RpcRouter({
        chainId: publicState.chain.id,
        endpoints: publicState.chain.rpcEndpoints,
      });
      activeRouter.current = rpc;
      const quote = await buildNativeMax(database, rpc, {
        recipient,
        signerId: selectedSigner.id,
      });
      if (
        generation !== requestGeneration.current ||
        !focused.current ||
        AppState.currentState !== "active"
      )
        return;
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
    prepareSendChain,
    publicState,
    resolvedRecipient,
    recipientStatus,
    revalidateEnsForAdmission,
    selectedSigner,
  ]);

  const executeTransfer = useCallback(async () => {
    if (
      !publicState ||
      !selectedSigner ||
      !resolvedRecipient ||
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
            text: "This ENS name changed or couldn’t be checked on Ethereum Mainnet. Verify the full address before continuing.",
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
      await prepareSendChain(publicState.chain.id, () => {
        if (
          abort.signal.aborted ||
          !focused.current ||
          AppState.currentState !== "active"
        )
          throw new Error("Transfer cancelled");
      });
      const reviewRequest: NativeTransferPreflightRequest = Object.freeze({
        signerId: selectedSigner.id,
        expectedChainId: publicState.chain.id,
        recipient: resolvedRecipient,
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
          if (generation === requestGeneration.current && focused.current) {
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
      if (!focused.current) return;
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
        setMessage(nativeTransferFailure(error));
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
    prepareSendChain,
    publicState,
    resolvedRecipient,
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
      clearCopyFeedback();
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
    [cancelRequests, clearCopyFeedback, clearMaxAmount, ensController],
  );

  const chooseContact = (contact: Contact) => {
    cancelRequests();
    clearMaxAmount();
    ensController.withdraw();
    clearCopyFeedback();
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
      clearCopyFeedback();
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
    [
      cancelRequests,
      clearCopyFeedback,
      clearMaxAmount,
      closeScanner,
      ensController,
      publicState,
    ],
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
            message="This token link isn’t valid. No transfer was started."
            onAction={() => navigateOnce("/assets")}
            title="Token not found"
          />
        </View>
      </WrenScreen>
    );
  }

  if (
    !isSendSupportedChain(publicState.chain.id, routeAsset.kind) ||
    (routeAsset.chainId !== undefined &&
      routeAsset.chainId !== publicState.chain.id)
  ) {
    return (
      <>
        <WrenScreen onBack={leaveSend} title="Send">
          <View style={styles.centered}>
            <WrenStateView
              actionLabel="Choose another asset"
              kind="empty"
              message="Sending this asset needs an enabled network that supports transfers. Manage networks in Control."
              onAction={() => setAssetPickerOpen(true)}
              title="Send unavailable"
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
    const canTransfer =
      vault.phase === "ready" &&
      vault.status.qualificationBuild === true &&
      vault.status.canTransferErc20 === true;
    if (
      !canTransfer &&
      (!WrenVaultModule.qualificationBuild || vault.phase !== "starting")
    ) {
      return (
        <WrenScreen onBack={leaveSend} title="Send token">
          <View style={styles.centered}>
            <WrenStateView
              actionLabel="Back to assets"
              kind="empty"
              message="Token transfers aren’t available in this version of Wren. No transfer was created."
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
          canEditFees={vault.status?.canEditEip1559Fees === true}
          canTransfer={canTransfer}
          focused={isFocused}
          key={`${routeAsset.chainId}:${routeAsset.contractAddress}`}
          onChooseAsset={() => setAssetPickerOpen(true)}
          onDone={leaveSend}
          onOpenSweep={openSweep}
          onOpenOperation={(operationId) =>
            router.replace({
              pathname: "/activity/[operationId]",
              params: { operationId },
            })
          }
          prepareSendChain={prepareSendChain}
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
              clearCopyFeedback();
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
            recipientCopied={
              copiedRecipient !== undefined &&
              copiedRecipient === resolvedRecipient?.address
            }
            usingMax={loading === "max"}
            ref={stageHeading}
            signer={publicState.signer}
            signerLabel={
              publicState.accountLabels[publicState.signer.id] ?? "Local wallet"
            }
          />
          {openSweep ? (
            <WrenButton
              disabled={loading !== undefined}
              label="Advanced · Sweep assets"
              onPress={openSweep}
              variant="secondary"
            />
          ) : null}
          {maxQuote?.evidence.additionalFeeEstimate !== undefined &&
          !privacy.accountValuesHidden ? (
            <WrenNotice
              title="Max fee estimate"
              message={`Max sets aside ${amountText(maxQuote.evidence.executionFeeCap, publicState.chain.nativeCurrency)} for gas plus an estimated ${amountText(maxQuote.evidence.additionalFeeEstimate, publicState.chain.nativeCurrency)} for L1 network fees. Actual fees may vary.`}
              tone="uncertain"
            />
          ) : null}
          {vault.phase === "error" ? (
            <WrenNotice
              message="Wren couldn’t verify secure storage on this device. Try again."
              title="Can’t check signing"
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
  canTransfer,
  focused,
  onChooseAsset,
  onDone,
  onOpenOperation,
  onOpenSweep,
  prepareSendChain,
  publicState,
  route,
}: {
  readonly canEditFees: boolean;
  readonly canTransfer: boolean;
  readonly focused: boolean;
  readonly onChooseAsset: () => void;
  readonly onDone: () => void;
  readonly onOpenOperation: (operationId: string) => void;
  readonly onOpenSweep: (() => void) | undefined;
  readonly prepareSendChain: (
    chainId: Eip155ChainId,
    assertCurrent: () => void,
  ) => Promise<void>;
  readonly publicState: PublicState;
  readonly route: Extract<SendRouteAsset, { readonly kind: "erc20" }>;
}) {
  const database = usePublicDatabase();
  const portfolio = useAssetPortfolio(database, true, route.chainId);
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
    canTransfer &&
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
      await prepareSendChain(route.chainId, () => {
        if (signal.aborted || !focused || !appIsActive.current)
          throw new Error("cancelled");
      });
      return prepareErc20TransferFeeEditSource(
        database,
        {
          signerId: publicState.signer.id,
          expectedChainId: route.chainId,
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
      focused,
      prepareSendChain,
      publicState.signer.id,
      resolvedRecipient,
      revalidateEns,
      route.chainId,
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
      await prepareSendChain(route.chainId, () => {
        if (abort.signal.aborted || !appIsActive.current)
          throw new Erc20TransferExecutionError("authority-changed");
      });
      const transferInput = {
        signerId: publicState.signer.id,
        expectedChainId: route.chainId,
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
          if (request === generation.current && focused) {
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
      if (!focused) return;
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
      if (request === generation.current && focused) {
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
    prepareSendChain,
    publicState.signer.id,
    resolvedRecipient,
    revalidateEns,
    route.chainId,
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
      message="This token isn’t in your wallet right now. Refresh assets to check again."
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
          : "Loading token balance…"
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
          {onOpenSweep ? (
            <WrenButton
              disabled={loading !== undefined}
              label="Advanced · Sweep assets"
              onPress={onOpenSweep}
              variant="secondary"
            />
          ) : null}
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
