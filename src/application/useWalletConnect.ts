import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  getWalletConnectTransport,
  type WalletConnectProposalView,
  type WalletConnectSessionView,
  type WalletConnectSigningHandler,
  type WalletConnectTransport,
  type WalletConnectAuthorityWithdrawal,
} from "../adapters/walletConnect/client";
import { nativeVault } from "../adapters/nativeVault/vault";
import type { Account, SecretAccount } from "../domain/account";
import type { Eip712Review } from "../domain/eip712";
import type { PersonalSignReview } from "../domain/personalSign";
import { createWalletConnectOperationFence } from "./walletConnectOperationFence";

const PROJECT_ID = /^[0-9a-f]{32}$/i;
const DEFAULT_SUPPORTED_CHAINS = Object.freeze(["eip155:1"]);

type TransportStatus = "disabled" | "starting" | "ready" | "error";

export interface WalletConnectState {
  readonly status: TransportStatus;
  readonly sessions: number;
  readonly sessionViews: readonly WalletConnectSessionView[];
  readonly proposals: readonly WalletConnectProposalView[];
  readonly message: string | undefined;
}

function configuredProjectId() {
  const candidate = process.env.EXPO_PUBLIC_WALLETCONNECT_PROJECT_ID?.trim();
  return candidate && PROJECT_ID.test(candidate) ? candidate : undefined;
}

const NATIVE_SIGNING_HANDLER: WalletConnectSigningHandler = Object.freeze({
  personalSign: (account: SecretAccount, review: PersonalSignReview) =>
    nativeVault.personalSign(account, review),
  eip712V4: (account: SecretAccount, review: Eip712Review) =>
    nativeVault.eip712V4(account, review),
  cancel: () => nativeVault.lock(),
});

export function useWalletConnect(
  account: Account | undefined,
  canSign: boolean,
  accountStateReady: boolean,
  supportedChains: readonly string[] = DEFAULT_SUPPORTED_CHAINS,
) {
  const [projectId] = useState(() => configuredProjectId());
  const transport = useRef<WalletConnectTransport | undefined>(undefined);
  const configuredOnce = useRef(false);
  const operationFence = useRef(createWalletConnectOperationFence());
  const [busy, setBusy] = useState(false);
  const [state, setState] = useState<WalletConnectState>({
    status: projectId ? "starting" : "disabled",
    sessions: 0,
    sessionViews: [],
    proposals: [],
    message: undefined,
  });
  const supportedChainsIdentity = supportedChains.join("\u0000");
  const stableSupportedChains = useMemo(
    () => Object.freeze(supportedChainsIdentity.split("\u0000")),
    [supportedChainsIdentity],
  );

  useEffect(() => {
    if (!projectId) return;

    let active = true;
    let unsubscribe: (() => void) | undefined;
    void getWalletConnectTransport(projectId)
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
          } else {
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
          });
        }
      });

    return () => {
      active = false;
      unsubscribe?.();
    };
  }, [projectId]);

  useEffect(() => {
    if (state.status !== "ready") return;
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
      canSign && account?.type !== "watch" ? NATIVE_SIGNING_HANDLER : undefined,
      stableSupportedChains,
    );
    configuredOnce.current = true;
  }, [
    account,
    accountStateReady,
    canSign,
    state.status,
    stableSupportedChains,
  ]);

  const run = useCallback(
    async <Result>(
      operation: (client: WalletConnectTransport) => Promise<Result>,
    ): Promise<Result> => {
      const client = transport.current;
      if (!client) throw new Error("WalletConnect is not ready");
      const operationId = operationFence.current.begin();
      setBusy(true);
      setState((current) => ({ ...current, message: undefined }));
      try {
        return await operation(client);
      } catch {
        setState((current) => ({
          ...current,
          message: "WalletConnect action failed.",
        }));
        throw new Error("WalletConnect action failed");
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
      client.setAccount(account, undefined, stableSupportedChains);
      configuredOnce.current = true;
    },
    [
      account,
      accountStateReady,
      projectId,
      stableSupportedChains,
      state.status,
    ],
  );

  return {
    busy,
    state,
    pair: (uri: string) => run((client) => client.pair(uri)),
    approveProposal: () => {
      const proposal = state.proposals[0];
      if (!account || !proposal)
        return Promise.reject(new Error("Proposal is not approvable"));
      return run((client) => client.approveProposal(proposal.id));
    },
    rejectProposal: () => {
      const proposal = state.proposals[0];
      if (!proposal)
        return Promise.reject(new Error("Proposal is not available"));
      return run((client) => client.rejectProposal(proposal.id));
    },
    disconnectAllSessions: () =>
      run((client) => client.disconnectAllSessions()),
    disconnectSession: (id: string) =>
      run((client) => client.disconnectSession(id)),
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
      return run((client) =>
        client.withdrawAllSessionsForCurrentAccount(expectedAccountId),
      );
    },
  };
}
