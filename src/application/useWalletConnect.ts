import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState } from "react-native";
import type { SQLiteDatabase } from "expo-sqlite";
import { getRandomBytesAsync } from "expo-crypto";

import {
  getWalletConnectTransport,
  type WalletConnectProposalView,
  type WalletConnectSessionView,
  type WalletConnectTransactionFeedback,
  type WalletConnectSigningHandler,
  type WalletConnectTransactionHandler,
  type WalletConnectChainHandler,
  type WalletConnectTransport,
  type WalletConnectAuthorityWithdrawal,
  WalletConnectApprovalFailure,
  type WalletConnectPairingState,
} from "../adapters/walletConnect/client";
import { nativeVault } from "../adapters/nativeVault/vault";
import { isProtectedNativePresentationActive } from "../adapters/nativeVault/nativePresentation";
import type { Account, SecretAccount } from "../domain/account";
import type { Eip712Review } from "../domain/eip712";
import type { Eip712V3CompatibilityReview } from "../domain/eip712V3Compatibility";
import type { PersonalSignReview } from "../domain/personalSign";
import { createWalletConnectOperationFence } from "./walletConnectOperationFence";
import {
  createProductionWalletCallHandler,
  createProductionWalletConnectTransactionHandler,
  type WalletConnectApprovalPresenter,
} from "./walletCallRuntime.native";
import { createWalletConnectChainHandler } from "./walletConnectChainSelection";
import { nativeAuthorityCoordinator } from "./nativeSecretAccounts";
import type { WalletCallOperationStatusResult } from "../domain/walletCallReceipt";
import { createSqliteWalletConnectActivityRecorder } from "../adapters/sqlite/activityEvents";
import {
  presentWalletConnectProposal,
  presentWalletConnectRequester,
} from "../components/walletConnect/sessionPresentation";
import { createQualifiedWalletConnectSafetyRuntime } from "./walletConnectSafeGuardrailComposition";
import type { SessionGuardrailAdmission } from "./sessionGuardrails";
import {
  MAX_WALLETCONNECT_SAFE_PENDING_REVIEWS,
  type WalletConnectSafeInteractiveReview,
} from "./walletConnectSafeMethods";
import {
  createWalletConnectReviewQueue,
  projectWalletConnectAuthorityPresentation,
  type WalletConnectAuthorityPresentation,
} from "./walletConnectReviewQueue";

const PROJECT_ID = /^[0-9a-f]{32}$/i;
const DEFAULT_SUPPORTED_CHAINS = Object.freeze(["eip155:1"]);
/** A completed safe review may still need one explicit, non-actionable UI outcome. */
export const WALLETCONNECT_SAFE_REVIEW_SETTLEMENT_MESSAGE =
  "This WalletConnect request did not finish. It was not allowed.";

type TransportStatus = "disabled" | "starting" | "ready" | "error";

function pairingRecoveryMessage(pairing: WalletConnectPairingState) {
  if (pairing.milestone === "proposal-timeout") {
    return "No connection request arrived. Scan again or paste a new URI.";
  }
  if (pairing.milestone !== "failed") return;
  switch (pairing.failure) {
    case "offline":
      return "WalletConnect could not reach the relay. Check your connection, then try again.";
    case "relay-auth":
      return "This build cannot use the WalletConnect relay. Check its project configuration.";
    case "expired-or-duplicate":
      return "This WalletConnect URI expired or was already used. Scan a new code or paste a new URI.";
    case "subscribe":
      return "WalletConnect could not listen for the connection request. Try again with a new URI.";
    default:
      return "WalletConnect could not start this connection. Scan again or paste a new URI.";
  }
}

function approvalRecoveryMessage(error: unknown) {
  if (!(error instanceof WalletConnectApprovalFailure)) {
    return "The connection did not finish. Check your connection, then scan a new code.";
  }
  switch (error.category) {
    case "request-expired":
      return "This request expired. Scan a new code.";
    case "authority-changed":
      return "The selected account changed. Scan a new code and review it again.";
    case "unsupported-request":
      return "This app requires access Wren cannot grant. Start a new request with supported networks and methods.";
    case "relay-configuration":
      return "This build cannot finish the relay connection. Check its WalletConnect project settings.";
    case "approval-timeout":
      return "The app did not confirm in time. Check your connection, then scan a new code.";
    case "storage-unavailable":
      return "WalletConnect was paused because its local safety state could not be saved. Restart Wren, then scan a new code.";
    case "session-not-established":
      return "The app did not establish a session. Scan a new code and try again.";
    case "session-capabilities-mismatch":
      return "The app established a session Wren could not accept. Scan a new code and try again.";
    case "relay-unavailable":
      return "The relay did not finish the connection. Check your connection, then scan a new code.";
  }
}

type WalletConnectConfirmation =
  | Readonly<{ kind: "connection"; accountId: string; app: string }>
  | Readonly<{ kind: "signing-network"; accountId: string; chainId: string }>;

export interface WalletConnectState {
  readonly status: TransportStatus;
  readonly sessions: number;
  readonly sessionViews: readonly WalletConnectSessionView[];
  readonly proposals: readonly WalletConnectProposalView[];
  /** Local-only pairing lifecycle; it never retains the pairing URI. */
  readonly pairing: WalletConnectPairingState;
  readonly message: string | undefined;
  readonly walletCallStatus: WalletCallOperationStatusResult | undefined;
  readonly transactionFeedback: WalletConnectTransactionFeedback | undefined;
  readonly confirmation: WalletConnectConfirmation | undefined;
  readonly chainSwitch:
    | Readonly<{
        readonly requester: Readonly<{
          readonly label: string;
          readonly url: string | null;
        }>;
        readonly chainId: string;
        readonly chainName: string;
      }>
    | undefined;
  readonly safeMethodReview:
    | Readonly<{
        readonly reviewId: string;
        readonly fingerprint: string;
        readonly kind: WalletConnectSafeInteractiveReview["kind"];
        readonly review: WalletConnectSafeInteractiveReview;
        readonly requester: Readonly<{
          readonly label: string;
          readonly url: string | null;
        }>;
        readonly account: Readonly<{
          readonly id: string;
          readonly address: string;
        }>;
        readonly chainId: string;
      }>
    | undefined;
  readonly guardrailWarning:
    | Readonly<{
        readonly reviewId: string;
        readonly fingerprint: string;
        readonly phase:
          "request-time" | "queued-change" | "immediate-pre-native";
        readonly review: Exclude<
          SessionGuardrailAdmission,
          { state: "admitted" }
        >["review"];
        readonly requester: Readonly<{
          readonly label: string;
          readonly url: string | null;
        }>;
        readonly account: Readonly<{
          readonly id: string;
          readonly address: string;
        }>;
        readonly chainId: string;
      }>
    | undefined;
}

export interface WalletConnectQualificationOptions {
  readonly database: SQLiteDatabase;
  readonly qualificationBuild: boolean;
  readonly canSignPersonalMessage: boolean;
  readonly canSignEip712V3: boolean;
  readonly canSignEip712V4: boolean;
  readonly canSignNativeTransfer: boolean;
  readonly canSignContractCall: boolean;
  readonly canExecuteWalletCalls: boolean;
  readonly signingChains?: readonly string[] | undefined;
  readonly presentApproval?: WalletConnectApprovalPresenter;
  /** Explicit product authority; never inferred from signing authority. */
  readonly canManageWalletChains: boolean;
}

type WalletConnectAuthorityReview = WalletConnectAuthorityPresentation<
  NonNullable<WalletConnectState["safeMethodReview"]>,
  NonNullable<WalletConnectState["guardrailWarning"]>
>;

function configuredProjectId() {
  const candidate = process.env.EXPO_PUBLIC_WALLETCONNECT_PROJECT_ID?.trim();
  return candidate && PROJECT_ID.test(candidate) ? candidate : undefined;
}

function createNativeSigningHandler(
  qualification: Pick<
    WalletConnectQualificationOptions,
    | "qualificationBuild"
    | "canSignPersonalMessage"
    | "canSignEip712V3"
    | "canSignEip712V4"
  >,
): WalletConnectSigningHandler | undefined {
  if (qualification?.qualificationBuild !== true) return;
  const personalSign = qualification.canSignPersonalMessage === true;
  const eip712V3 = qualification.canSignEip712V3 === true;
  const eip712V4 = qualification.canSignEip712V4 === true;
  if (!personalSign && !eip712V3 && !eip712V4) return;
  return Object.freeze({
    ...(personalSign && {
      personalSign: (account: SecretAccount, review: PersonalSignReview) =>
        nativeVault.personalSign(account, review),
    }),
    ...(eip712V4 && {
      eip712V4: (account: SecretAccount, review: Eip712Review) =>
        nativeVault.eip712V4(account, review),
    }),
    ...(eip712V3 && {
      eip712V3: (account: SecretAccount, review: Eip712V3CompatibilityReview) =>
        nativeVault.eip712V3(account, review),
      cancelEip712V3: (identity: string) =>
        nativeVault.cancelEip712V3(identity),
    }),
    cancel: () => nativeVault.lock(),
  }) as WalletConnectSigningHandler;
}

export function useWalletConnect(
  account: Account | undefined,
  accountStateReady: boolean,
  supportedChains: readonly string[] = DEFAULT_SUPPORTED_CHAINS,
  qualification?: WalletConnectQualificationOptions,
  accountRevision = 0,
  authorityTransientlyUnavailable = false,
) {
  const [projectId] = useState(() => configuredProjectId());
  const [restartRevision, setRestartRevision] = useState(0);
  const qualificationBuild = qualification?.qualificationBuild === true;
  const canSignPersonalMessage = qualification?.canSignPersonalMessage === true;
  const canSignEip712V3 = qualification?.canSignEip712V3 === true;
  const canSignEip712V4 = qualification?.canSignEip712V4 === true;
  const canSignNativeTransfer = qualification?.canSignNativeTransfer === true;
  const canSignContractCall = qualification?.canSignContractCall === true;
  const canExecuteWalletCalls = qualification?.canExecuteWalletCalls === true;
  const canManageWalletChains = qualification?.canManageWalletChains === true;
  const qualificationDatabase = qualification?.database;
  const qualifiedSigningChains = qualification?.signingChains;
  const presentApproval = qualification?.presentApproval;
  const signingChains = useRef<readonly string[]>([]);
  const signingHandler = useMemo(
    () =>
      createNativeSigningHandler({
        qualificationBuild,
        canSignPersonalMessage,
        canSignEip712V3,
        canSignEip712V4,
      }),
    [
      qualificationBuild,
      canSignPersonalMessage,
      canSignEip712V3,
      canSignEip712V4,
    ],
  );
  const transport = useRef<WalletConnectTransport | undefined>(undefined);
  const configuredOnce = useRef(false);
  const operationFence = useRef(createWalletConnectOperationFence());
  const walletCallHandler = useRef<
    ReturnType<typeof createProductionWalletCallHandler> | undefined
  >(undefined);
  const walletCallHandlerDatabase = useRef<SQLiteDatabase | undefined>(
    undefined,
  );
  const transactionHandler = useRef<
    WalletConnectTransactionHandler | undefined
  >(undefined);
  const transactionHandlerDatabase = useRef<SQLiteDatabase | undefined>(
    undefined,
  );
  const chainHandler = useRef<WalletConnectChainHandler | undefined>(undefined);
  const chainHandlerDatabase = useRef<SQLiteDatabase | undefined>(undefined);
  const qualifiedDatabase = useRef<SQLiteDatabase | undefined>(undefined);
  const activityRecorder = useRef<
    ReturnType<typeof createSqliteWalletConnectActivityRecorder> | undefined
  >(undefined);
  const safetyRuntime = useRef<
    ReturnType<typeof createQualifiedWalletConnectSafetyRuntime> | undefined
  >(undefined);
  const safetyRuntimeDatabase = useRef<SQLiteDatabase | undefined>(undefined);
  const currentSafetyReviews = useRef<
    Readonly<{
      readonly safe: WalletConnectSafeInteractiveReview | undefined;
      readonly warning: WalletConnectState["guardrailWarning"];
    }>
  >({ safe: undefined, warning: undefined });
  const authorityReviewQueue = useRef(
    createWalletConnectReviewQueue<WalletConnectAuthorityReview>(
      MAX_WALLETCONNECT_SAFE_PENDING_REVIEWS,
    ),
  );
  const [busy, setBusy] = useState(false);
  const statusPresentation = useRef<
    | {
        readonly resolve: () => void;
        readonly reject: () => void;
        readonly timer: ReturnType<typeof setTimeout>;
      }
    | undefined
  >(undefined);
  const [state, setState] = useState<WalletConnectState>({
    status: projectId ? "starting" : "disabled",
    sessions: 0,
    sessionViews: [],
    proposals: [],
    pairing: Object.freeze({
      generation: 0,
      milestone: "idle" as const,
      failure: undefined,
    }),
    message: undefined,
    walletCallStatus: undefined,
    transactionFeedback: undefined,
    confirmation: undefined,
    chainSwitch: undefined,
    safeMethodReview: undefined,
    guardrailWarning: undefined,
  });
  const confirmation = state.confirmation;
  useEffect(() => {
    if (!confirmation) return;
    const timeout = setTimeout(() => {
      setState((current) =>
        current.confirmation === confirmation
          ? { ...current, confirmation: undefined }
          : current,
      );
    }, 6_000);
    return () => clearTimeout(timeout);
  }, [confirmation]);
  const supportedChainsIdentity = supportedChains.join("\u0000");
  const stableSupportedChains = useMemo(
    () => Object.freeze(supportedChainsIdentity.split("\u0000")),
    [supportedChainsIdentity],
  );
  const mirrorSafetyPresentation = useCallback(() => {
    const { safe, warning } = projectWalletConnectAuthorityPresentation<
      NonNullable<WalletConnectState["safeMethodReview"]>,
      NonNullable<WalletConnectState["guardrailWarning"]>
    >(authorityReviewQueue.current.current());
    // This ref is set before React state so lifecycle interrupts cannot see a
    // stale owner while a batch of WalletConnect events is rendering.
    currentSafetyReviews.current = Object.freeze({
      safe: safe?.review,
      warning,
    });
    setState((current) =>
      current.safeMethodReview === safe && current.guardrailWarning === warning
        ? current
        : {
            ...current,
            safeMethodReview: safe,
            guardrailWarning: warning,
          },
    );
  }, []);
  const presentWalletCallStatus = useCallback(
    (status: WalletCallOperationStatusResult) =>
      new Promise<void>((resolve, reject) => {
        if (statusPresentation.current) {
          reject(new Error("A wallet-call status is already being shown"));
          return;
        }
        const timer = setTimeout(() => {
          if (!statusPresentation.current) return;
          statusPresentation.current = undefined;
          setState((current) => ({
            ...current,
            walletCallStatus: undefined,
          }));
          reject(new Error("Wallet-call status was not shown"));
        }, 10_000);
        statusPresentation.current = { resolve, reject, timer };
        setState((current) => ({ ...current, walletCallStatus: status }));
      }),
    [],
  );
  const chainPresentation = useRef<
    | {
        readonly resolve: (approved: boolean) => void;
        readonly timer: ReturnType<typeof setTimeout>;
      }
    | undefined
  >(undefined);
  const presentChainSwitch = useCallback(
    (review: NonNullable<WalletConnectState["chainSwitch"]>) =>
      new Promise<boolean>((resolve) => {
        if (chainPresentation.current || AppState.currentState !== "active")
          return resolve(false);
        const timer = setTimeout(() => {
          const pending = chainPresentation.current;
          if (!pending) return;
          chainPresentation.current = undefined;
          setState((current) => ({ ...current, chainSwitch: undefined }));
          pending.resolve(false);
        }, 30_000);
        chainPresentation.current = { resolve, timer };
        setState((current) => ({
          ...current,
          chainSwitch: Object.freeze({
            ...review,
            requester: presentWalletConnectRequester(review.requester),
          }),
        }));
      }),
    [],
  );
  useEffect(() => {
    if (!projectId) return;

    let active = true;
    let initializedTransport: WalletConnectTransport | undefined;
    let unsubscribe: (() => void) | undefined;
    const activeAuthorityReviewQueue = authorityReviewQueue.current;
    void getWalletConnectTransport(projectId, qualificationBuild)
      .then((nextTransport) => {
        if (!active) return;
        initializedTransport = nextTransport;
        transport.current = nextTransport;
        unsubscribe = nextTransport.subscribe((event) => {
          if (event.type === "proposal") {
            setState((current) => ({
              ...current,
              proposals: [
                ...current.proposals.filter(
                  (proposal) => proposal.id !== event.proposal.id,
                ),
                event.proposal,
              ],
            }));
          } else if (event.type === "pairing") {
            setState((current) => ({
              ...current,
              pairing: event.pairing,
              message: pairingRecoveryMessage(event.pairing),
            }));
          } else if (event.type === "proposal-closed") {
            setState((current) => ({
              ...current,
              proposals: current.proposals.filter(
                (proposal) => proposal.id !== event.id,
              ),
            }));
          } else if (event.type === "sessions-changed") {
            setState((current) => ({
              ...current,
              status: "ready",
              sessions: event.count,
              sessionViews: event.sessions,
              message: undefined,
            }));
          } else if (event.type === "transaction-feedback") {
            setState((current) => ({
              ...current,
              transactionFeedback: event.feedback,
            }));
          } else if (event.type === "signing-network-selected") {
            setState((current) => ({
              ...current,
              confirmation: {
                kind: "signing-network",
                accountId: event.accountId,
                chainId: event.chainId,
              },
            }));
          } else if (event.type === "safe-method-review") {
            if (!active || AppState.currentState !== "active") {
              void nextTransport.rejectSafeMethodReview(event.review.reviewId);
              return;
            }
            const presentation = Object.freeze({
              reviewId: event.review.reviewId,
              fingerprint: event.review.fingerprint,
              kind: event.review.kind,
              review: event.review,
              requester: presentWalletConnectRequester(event.requester),
              account: event.account,
              chainId: event.chainId,
            });
            if (
              activeAuthorityReviewQueue.enqueue({
                reviewId: presentation.reviewId,
                presentationKind: "safe",
                presentation,
              }) === undefined
            ) {
              void nextTransport.rejectSafeMethodReview(event.review.reviewId);
              return;
            }
            mirrorSafetyPresentation();
          } else if (event.type === "safe-method-review-closed") {
            activeAuthorityReviewQueue.close(event.reviewId);
            mirrorSafetyPresentation();
          } else if (event.type === "guardrail-warning") {
            if (!active || AppState.currentState !== "active") {
              nextTransport.rejectGuardrailWarning(event.reviewId);
              return;
            }
            const presentation = Object.freeze({
              reviewId: event.reviewId,
              fingerprint: event.fingerprint,
              phase: event.phase,
              review: event.review,
              requester: presentWalletConnectRequester(event.requester),
              account: event.account,
              chainId: event.chainId,
            });
            if (
              activeAuthorityReviewQueue.enqueue({
                reviewId: presentation.reviewId,
                presentationKind: "warning",
                presentation,
              }) === undefined
            ) {
              nextTransport.rejectGuardrailWarning(event.reviewId);
              return;
            }
            mirrorSafetyPresentation();
          } else if (event.type === "guardrail-warning-closed") {
            activeAuthorityReviewQueue.close(event.reviewId);
            mirrorSafetyPresentation();
          }
        });
      })
      .catch(() => {
        if (active) {
          setState({
            status: "error",
            sessions: 0,
            sessionViews: [],
            proposals: [],
            pairing: Object.freeze({
              generation: 0,
              milestone: "idle" as const,
              failure: undefined,
            }),
            message: "WalletConnect could not start.",
            walletCallStatus: undefined,
            transactionFeedback: undefined,
            confirmation: undefined,
            chainSwitch: undefined,
            safeMethodReview: undefined,
            guardrailWarning: undefined,
          });
        }
      });

    return () => {
      active = false;
      // A hook teardown is an authority withdrawal. Retire every unsigned
      // request before the shared transport loses this provider's account.
      activeAuthorityReviewQueue.clear();
      currentSafetyReviews.current = Object.freeze({
        safe: undefined,
        warning: undefined,
      });
      setState((current) => ({
        ...current,
        safeMethodReview: undefined,
        guardrailWarning: undefined,
        transactionFeedback: undefined,
        confirmation: undefined,
      }));
      void initializedTransport?.withdrawLifecycleAuthority();
      initializedTransport?.cancelPairing();
      unsubscribe?.();
      if (transport.current === initializedTransport) {
        transport.current = undefined;
        configuredOnce.current = false;
      }
    };
  }, [
    mirrorSafetyPresentation,
    projectId,
    qualificationBuild,
    restartRevision,
  ]);

  useEffect(() => {
    if (state.status !== "ready") return;
    const qualified = qualificationBuild && qualificationDatabase !== undefined;
    signingChains.current = qualifiedSigningChains ?? [];
    const supportsChain = (id: string) => signingChains.current.includes(id);
    if (
      walletCallHandler.current &&
      (!qualified ||
        walletCallHandlerDatabase.current !== qualificationDatabase)
    ) {
      void walletCallHandler.current.cancel().catch(() => undefined);
      walletCallHandler.current = undefined;
      walletCallHandlerDatabase.current = undefined;
    }
    const walletCallsQualified = qualified && canExecuteWalletCalls;
    if (walletCallsQualified && !walletCallHandler.current) {
      walletCallHandler.current = createProductionWalletCallHandler(
        qualificationDatabase,
        { showStatus: presentWalletCallStatus, supportsChain },
      );
      walletCallHandlerDatabase.current = qualificationDatabase;
    }
    const transactionsQualified =
      qualified && canSignNativeTransfer && canSignContractCall;
    if (
      transactionHandler.current &&
      (!transactionsQualified ||
        transactionHandlerDatabase.current !== qualificationDatabase)
    ) {
      void transactionHandler.current.cancel().catch(() => undefined);
      transactionHandler.current = undefined;
      transactionHandlerDatabase.current = undefined;
    }
    if (transactionsQualified && !transactionHandler.current) {
      transactionHandler.current =
        createProductionWalletConnectTransactionHandler(
          qualificationDatabase,
          supportsChain,
          presentApproval,
        );
      transactionHandlerDatabase.current = qualificationDatabase;
    }
    const chainsQualified = qualified && canManageWalletChains;
    if (
      chainHandler.current &&
      (!chainsQualified ||
        chainHandlerDatabase.current !== qualificationDatabase)
    ) {
      chainHandler.current = undefined;
      chainHandlerDatabase.current = undefined;
    }
    if (chainsQualified && !chainHandler.current) {
      chainHandler.current = createWalletConnectChainHandler(
        qualificationDatabase,
        nativeAuthorityCoordinator,
        presentChainSwitch,
      );
      chainHandlerDatabase.current = qualificationDatabase;
    }
    const safetyQualified =
      qualified &&
      canSignEip712V3 &&
      canManageWalletChains &&
      transport.current !== undefined;
    if (
      safetyRuntime.current &&
      (!safetyQualified ||
        safetyRuntimeDatabase.current !== qualificationDatabase)
    ) {
      safetyRuntime.current = undefined;
      safetyRuntimeDatabase.current = undefined;
    }
    if (safetyQualified && !safetyRuntime.current && transport.current) {
      safetyRuntime.current = createQualifiedWalletConnectSafetyRuntime(
        qualificationDatabase,
        transport.current,
        {
          // The transport event below is the single owner of presentation.
          // This bridge only proves a UI path exists to the safety runtime.
          presentSafeMethodReview: () => undefined,
          presentGuardrailWarning: () => undefined,
        },
      );
      safetyRuntimeDatabase.current = qualificationDatabase;
    }
    if (qualified && qualifiedDatabase.current !== qualificationDatabase) {
      activityRecorder.current = createSqliteWalletConnectActivityRecorder(
        qualificationDatabase,
        getRandomBytesAsync,
      );
      qualifiedDatabase.current = qualificationDatabase;
    }
    if (!qualified || !walletCallsQualified) {
      if (!walletCallsQualified && walletCallHandler.current) {
        void walletCallHandler.current.cancel().catch(() => undefined);
        walletCallHandler.current = undefined;
        walletCallHandlerDatabase.current = undefined;
      }
    }
    if (!qualified) {
      transactionHandler.current = undefined;
      transactionHandlerDatabase.current = undefined;
      chainHandler.current = undefined;
      chainHandlerDatabase.current = undefined;
      qualifiedDatabase.current = undefined;
      safetyRuntime.current = undefined;
      safetyRuntimeDatabase.current = undefined;
    }
    if (authorityTransientlyUnavailable) {
      transport.current?.suspendAuthorityAdmission();
      return;
    }
    if (!accountStateReady) {
      if (configuredOnce.current) {
        transport.current?.setAccount(
          undefined,
          undefined,
          DEFAULT_SUPPORTED_CHAINS,
        );
      }
      return;
    }
    transport.current?.setAccount(
      account,
      account?.type !== "watch" ? signingHandler : undefined,
      stableSupportedChains,
      walletCallHandler.current,
      transactionHandler.current,
      chainHandler.current,
      activityRecorder.current,
      safetyRuntime.current,
    );
    configuredOnce.current = true;
  }, [
    account,
    accountStateReady,
    accountRevision,
    authorityTransientlyUnavailable,
    state.status,
    stableSupportedChains,
    presentWalletCallStatus,
    presentChainSwitch,
    qualificationBuild,
    canSignPersonalMessage,
    canSignEip712V3,
    canSignEip712V4,
    canSignNativeTransfer,
    canSignContractCall,
    canExecuteWalletCalls,
    canManageWalletChains,
    qualificationDatabase,
    qualifiedSigningChains,
    presentApproval,
    signingHandler,
  ]);

  useEffect(() => {
    const interruptPresentation = () => {
      authorityReviewQueue.current.clear();
      currentSafetyReviews.current = Object.freeze({
        safe: undefined,
        warning: undefined,
      });
      setState((current) => ({
        ...current,
        safeMethodReview: undefined,
        guardrailWarning: undefined,
      }));
      void transport.current?.rejectAllSafeMethodReviews();
      transport.current?.rejectAllGuardrailWarnings();
      const pending = statusPresentation.current;
      if (pending) {
        clearTimeout(pending.timer);
        statusPresentation.current = undefined;
        pending.reject();
        setState((current) => ({
          ...current,
          walletCallStatus: undefined,
        }));
      }
      const pendingChain = chainPresentation.current;
      if (pendingChain) {
        clearTimeout(pendingChain.timer);
        chainPresentation.current = undefined;
        setState((current) => ({ ...current, chainSwitch: undefined }));
        pendingChain.resolve(false);
      }
    };
    const subscription = AppState.addEventListener("change", (next) => {
      if (next === "active") {
        transport.current?.ensureRelayConnected();
        return;
      }
      if (isProtectedNativePresentationActive()) return;
      interruptPresentation();
      transport.current?.cancelPairing();
      transport.current?.cancelActiveSigningReview();
      void walletCallHandler.current?.cancel().catch(() => undefined);
    });
    return () => {
      subscription.remove();
      interruptPresentation();
      transport.current?.cancelPairing();
      transport.current?.cancelActiveSigningReview();
      void walletCallHandler.current?.cancel().catch(() => undefined);
    };
  }, []);

  const run = useCallback(
    async <Result>(
      operation: (client: WalletConnectTransport) => Promise<Result>,
      failureMessage: string | ((error: unknown) => string),
    ): Promise<Result> => {
      const fallback =
        typeof failureMessage === "string"
          ? failureMessage
          : "This WalletConnect action did not finish.";
      const client = transport.current;
      if (!client) {
        setState((current) => ({ ...current, message: fallback }));
        throw new Error(fallback);
      }
      let operationId: number;
      try {
        operationId = operationFence.current.begin();
      } catch {
        setState((current) => ({ ...current, message: fallback }));
        throw new Error(fallback);
      }
      setBusy(true);
      setState((current) => ({ ...current, message: undefined }));
      try {
        return await operation(client);
      } catch (error) {
        const safeMessage =
          typeof failureMessage === "string"
            ? failureMessage
            : failureMessage(error);
        setState((current) => ({
          ...current,
          // A transport pairing event may have supplied more useful safe copy.
          message: current.message ?? safeMessage,
        }));
        throw new Error(safeMessage);
      } finally {
        if (operationFence.current.complete(operationId)) setBusy(false);
      }
    },
    [],
  );

  const restoreCurrentAccount = useCallback(
    async (expectedAccountId: string): Promise<void> => {
      if (!accountStateReady || account?.id !== expectedAccountId) {
        throw new Error("WalletConnect account authority changed");
      }
      if (!projectId) return;
      const client = transport.current;
      if (!client || state.status !== "ready") {
        throw new Error("WalletConnect is not ready");
      }
      client.setAccount(
        account,
        account.type !== "watch" ? signingHandler : undefined,
        stableSupportedChains,
        walletCallHandler.current,
        transactionHandler.current,
        chainHandler.current,
        activityRecorder.current,
        safetyRuntime.current,
      );
      configuredOnce.current = true;
    },
    [
      account,
      accountStateReady,
      projectId,
      signingHandler,
      stableSupportedChains,
      state.status,
    ],
  );
  const confirmWalletCallStatusShown = useCallback(() => {
    const pending = statusPresentation.current;
    if (!pending) return;
    clearTimeout(pending.timer);
    statusPresentation.current = undefined;
    pending.resolve();
  }, []);
  const dismissWalletCallStatus = useCallback(() => {
    const pending = statusPresentation.current;
    if (pending) {
      clearTimeout(pending.timer);
      statusPresentation.current = undefined;
      pending.reject();
    }
    setState((current) => ({
      ...current,
      walletCallStatus: undefined,
    }));
  }, []);
  const resolveChainSwitch = useCallback((approved: boolean) => {
    const pending = chainPresentation.current;
    if (!pending) return;
    clearTimeout(pending.timer);
    chainPresentation.current = undefined;
    setState((current) => ({ ...current, chainSwitch: undefined }));
    pending.resolve(approved);
  }, []);
  const retainFailedSafeMethodReview = useCallback(
    (
      reviewId: string,
      presentation: WalletConnectState["safeMethodReview"],
    ) => {
      if (!presentation) return;
      setState((current) => {
        // A subsequent request must never be covered by an older failure.
        if (
          current.safeMethodReview !== undefined &&
          current.safeMethodReview.reviewId !== reviewId
        ) {
          return current;
        }
        return {
          ...current,
          safeMethodReview: presentation,
          message: WALLETCONNECT_SAFE_REVIEW_SETTLEMENT_MESSAGE,
        };
      });
    },
    [],
  );
  const approveSafeMethodReview = useCallback(
    async (reviewId: string, fingerprint: string) => {
      const presentation =
        state.safeMethodReview?.reviewId === reviewId
          ? state.safeMethodReview
          : undefined;
      const approved = await run(
        (client) => client.approveSafeMethodReview(reviewId, fingerprint),
        "Could not approve this WalletConnect request.",
      );
      if (!approved) retainFailedSafeMethodReview(reviewId, presentation);
      return approved;
    },
    [retainFailedSafeMethodReview, run, state.safeMethodReview],
  );
  const rejectSafeMethodReview = useCallback(
    async (reviewId: string) => {
      if (
        state.message === WALLETCONNECT_SAFE_REVIEW_SETTLEMENT_MESSAGE &&
        state.safeMethodReview?.reviewId === reviewId
      ) {
        setState((current) =>
          current.message === WALLETCONNECT_SAFE_REVIEW_SETTLEMENT_MESSAGE &&
          current.safeMethodReview?.reviewId === reviewId
            ? {
                ...current,
                message: undefined,
                safeMethodReview: undefined,
              }
            : current,
        );
        return true;
      }
      const presentation =
        state.safeMethodReview?.reviewId === reviewId
          ? state.safeMethodReview
          : undefined;
      const rejected = await run(
        (client) => client.rejectSafeMethodReview(reviewId),
        "Could not reject this WalletConnect request.",
      );
      if (!rejected) retainFailedSafeMethodReview(reviewId, presentation);
      return rejected;
    },
    [retainFailedSafeMethodReview, run, state.message, state.safeMethodReview],
  );
  const approveGuardrailWarning = useCallback(
    (reviewId: string, fingerprint: string) =>
      transport.current?.approveGuardrailWarning(reviewId, fingerprint) ??
      false,
    [],
  );
  const rejectGuardrailWarning = useCallback(
    (reviewId: string) =>
      transport.current?.rejectGuardrailWarning(reviewId) ?? false,
    [],
  );
  const suspendAuthorityAdmission = useCallback((origin?: unknown) => {
    transport.current?.suspendAuthorityAdmission(origin);
  }, []);
  const cancelPairing = useCallback(() => {
    transport.current?.cancelPairing();
  }, []);
  const dismissTransactionFeedback = useCallback(
    (feedback: WalletConnectTransactionFeedback) => {
      setState((current) =>
        current.transactionFeedback === feedback
          ? { ...current, transactionFeedback: undefined }
          : current,
      );
    },
    [],
  );
  const feedback = state.transactionFeedback;
  useEffect(() => {
    if (
      feedback?.phase !== "submitted" &&
      feedback?.phase !== "signed" &&
      feedback?.phase !== "expired"
    ) {
      return;
    }
    const delayMs = feedback.phase === "submitted" ? 8_000 : 6_000;
    const timeout = setTimeout(
      () => dismissTransactionFeedback(feedback),
      delayMs,
    );
    return () => clearTimeout(timeout);
  }, [dismissTransactionFeedback, feedback]);

  return {
    busy,
    state,
    confirmWalletCallStatusShown,
    dismissWalletCallStatus,
    dismissTransactionFeedback,
    resolveChainSwitch,
    approveSafeMethodReview,
    rejectSafeMethodReview,
    approveGuardrailWarning,
    rejectGuardrailWarning,
    suspendAuthorityAdmission,
    cancelPairing,
    retryStart: () => {
      if (!projectId || state.status === "starting") return;
      setState((current) => ({
        ...current,
        status: "starting",
        message: undefined,
      }));
      setRestartRevision((current) => current + 1);
    },
    pair: (uri: string) =>
      run((client) => client.pair(uri), "Could not pair this app."),
    approveProposal: (
      proposalId: number,
      expected: Readonly<{
        readonly accountId: string;
        readonly revision: number;
      }>,
    ) => {
      const proposal = state.proposals.find(
        (candidate) => candidate.id === proposalId,
      );
      if (
        !account ||
        !proposal ||
        expected.revision !== accountRevision ||
        expected.accountId !== account.id ||
        proposal.grantable?.accountId !== expected.accountId
      ) {
        const message = "Could not approve this connection.";
        setState((current) => ({ ...current, message }));
        return Promise.reject(new Error(message));
      }
      return run(async (client) => {
        await client.approveProposal(proposal.id, expected.accountId);
        setState((current) => ({
          ...current,
          confirmation: {
            kind: "connection",
            accountId: expected.accountId,
            app: presentWalletConnectProposal(proposal).label,
          },
        }));
      }, approvalRecoveryMessage);
    },
    rejectProposal: () => {
      const proposal = state.proposals[0];
      if (!proposal) {
        const message = "Could not reject this connection.";
        setState((current) => ({ ...current, message }));
        return Promise.reject(new Error(message));
      }
      return run(
        (client) => client.rejectProposal(proposal.id),
        "Could not reject this connection.",
      );
    },
    disconnectAllSessions: () =>
      run(
        (client) => client.disconnectAllSessions(),
        "Could not disconnect connected apps.",
      ),
    disconnectSession: (id: string) =>
      run(
        (client) => client.disconnectSession(id),
        "Could not disconnect this app.",
      ),
    restoreCurrentAccount,
    withdrawAllSessionsForCurrentAccount: (
      expectedAccountId: string,
    ): Promise<WalletConnectAuthorityWithdrawal> => {
      if (account?.id !== expectedAccountId) {
        return Promise.reject(
          new Error("WalletConnect account authority changed"),
        );
      }
      if (!projectId) {
        return Promise.resolve(
          Object.freeze({
            accountId: expectedAccountId,
            localAuthorityDenied: true as const,
            topics: Object.freeze([]),
            remoteDisconnect: "not-needed" as const,
          }),
        );
      }
      return run(
        (client) =>
          client.withdrawAllSessionsForCurrentAccount(expectedAccountId),
        "Could not withdraw connected-app access.",
      );
    },
  };
}
