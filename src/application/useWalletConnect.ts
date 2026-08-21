import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState } from "react-native";
import type { SQLiteDatabase } from "expo-sqlite";
import { getRandomBytesAsync } from "expo-crypto";

import {
  getWalletConnectTransport,
  type WalletConnectProposalView,
  type WalletConnectSessionView,
  type WalletConnectSigningHandler,
  type WalletConnectTransactionHandler,
  type WalletConnectChainHandler,
  type WalletConnectTransport,
  type WalletConnectAuthorityWithdrawal,
} from "../adapters/walletConnect/client";
import { nativeVault } from "../adapters/nativeVault/vault";
import type { Account, SecretAccount } from "../domain/account";
import type { Eip712Review } from "../domain/eip712";
import type { Eip712V3CompatibilityReview } from "../domain/eip712V3Compatibility";
import type { PersonalSignReview } from "../domain/personalSign";
import { createWalletConnectOperationFence } from "./walletConnectOperationFence";
import {
  createProductionWalletCallHandler,
  createProductionWalletConnectChainHandler,
  createProductionWalletConnectTransactionHandler,
} from "./walletCallRuntime.native";
import type { WalletCallOperationStatusResult } from "../domain/walletCallReceipt";
import { createSqliteWalletConnectActivityRecorder } from "../adapters/sqlite/activityEvents";
import { presentWalletConnectRequester } from "../components/walletConnect/sessionPresentation";

const PROJECT_ID = /^[0-9a-f]{32}$/i;
const DEFAULT_SUPPORTED_CHAINS = Object.freeze(["eip155:1"]);

type TransportStatus = "disabled" | "starting" | "ready" | "error";

export interface WalletConnectState {
  readonly status: TransportStatus;
  readonly sessions: number;
  readonly sessionViews: readonly WalletConnectSessionView[];
  readonly proposals: readonly WalletConnectProposalView[];
  readonly message: string | undefined;
  readonly walletCallStatus: WalletCallOperationStatusResult | undefined;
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
  /** Explicit product authority; never inferred from signing authority. */
  readonly canManageWalletChains: boolean;
}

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
    message: undefined,
    walletCallStatus: undefined,
    chainSwitch: undefined,
  });
  const supportedChainsIdentity = supportedChains.join("\u0000");
  const stableSupportedChains = useMemo(
    () => Object.freeze(supportedChainsIdentity.split("\u0000")),
    [supportedChainsIdentity],
  );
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
        if (chainPresentation.current) return resolve(false);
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
    let unsubscribe: (() => void) | undefined;
    void getWalletConnectTransport(projectId, qualificationBuild)
      .then((nextTransport) => {
        if (!active) return;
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
            message: "WalletConnect could not start.",
            walletCallStatus: undefined,
            chainSwitch: undefined,
          });
        }
      });

    return () => {
      active = false;
      unsubscribe?.();
    };
  }, [projectId, qualificationBuild, restartRevision]);

  useEffect(() => {
    if (state.status !== "ready") return;
    const qualified = qualificationBuild && qualificationDatabase !== undefined;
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
        { showStatus: presentWalletCallStatus },
      );
      walletCallHandlerDatabase.current = qualificationDatabase;
    }
    const transactionsQualified =
      qualified && (canSignNativeTransfer || canSignContractCall);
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
        createProductionWalletConnectTransactionHandler(qualificationDatabase);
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
      chainHandler.current = createProductionWalletConnectChainHandler(
        qualificationDatabase,
        { confirmSwitch: presentChainSwitch },
      );
      chainHandlerDatabase.current = qualificationDatabase;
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
    // Phase 1 intentionally supplies no safety runtime: without the real
    // guardrail warning presenter, transport keeps legacy V3 unadvertised even
    // when this native handler exists. Phase 2 must compose that final port.
    transport.current?.setAccount(
      account,
      account?.type !== "watch" ? signingHandler : undefined,
      stableSupportedChains,
      walletCallHandler.current,
      transactionHandler.current,
      chainHandler.current,
      activityRecorder.current,
    );
    configuredOnce.current = true;
  }, [
    account,
    accountStateReady,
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
    signingHandler,
  ]);

  useEffect(() => {
    const interruptPresentation = () => {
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
      if (next === "active") return;
      interruptPresentation();
      transport.current?.cancelActiveSigningReview();
      void walletCallHandler.current?.cancel().catch(() => undefined);
    });
    return () => {
      subscription.remove();
      interruptPresentation();
      transport.current?.cancelActiveSigningReview();
      void walletCallHandler.current?.cancel().catch(() => undefined);
    };
  }, []);

  const run = useCallback(
    async <Result>(
      operation: (client: WalletConnectTransport) => Promise<Result>,
      failureMessage: string,
    ): Promise<Result> => {
      const client = transport.current;
      if (!client) {
        setState((current) => ({ ...current, message: failureMessage }));
        throw new Error(failureMessage);
      }
      let operationId: number;
      try {
        operationId = operationFence.current.begin();
      } catch {
        setState((current) => ({ ...current, message: failureMessage }));
        throw new Error(failureMessage);
      }
      setBusy(true);
      setState((current) => ({ ...current, message: undefined }));
      try {
        return await operation(client);
      } catch {
        setState((current) => ({
          ...current,
          message: failureMessage,
        }));
        throw new Error(failureMessage);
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

  return {
    busy,
    state,
    confirmWalletCallStatusShown,
    dismissWalletCallStatus,
    resolveChainSwitch,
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
    approveProposal: () => {
      const proposal = state.proposals[0];
      if (!account || !proposal) {
        const message = "Could not approve this connection.";
        setState((current) => ({ ...current, message }));
        return Promise.reject(new Error(message));
      }
      return run(
        (client) => client.approveProposal(proposal.id),
        "Could not approve this connection.",
      );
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
