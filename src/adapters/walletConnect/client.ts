import AsyncStorage from "@react-native-async-storage/async-storage";
import { Core } from "@walletconnect/core";
import {
  formatJsonRpcError,
  formatJsonRpcResult,
  type JsonRpcResponse as WalletKitJsonRpcResponse,
} from "@walletconnect/jsonrpc-utils";
import { pino } from "@walletconnect/logger";
import {
  buildApprovedNamespaces,
  getSdkError,
  isConformingNamespaces,
  parseUri,
} from "@walletconnect/utils";
import type { SessionTypes } from "@walletconnect/types";
import { WalletKit, type WalletKitTypes } from "@reown/walletkit";
import { getAddress, keccak256, toUtf8Bytes } from "ethers";

import type { Account, SecretAccount } from "../../domain/account";
import type { Eip155ChainId } from "../../domain/chain";
import {
  editableWalletConnectApproval,
  walletConnectApprovalData,
} from "../../domain/walletConnectApproval";
import {
  MAX_EIP712_PAYLOAD_BYTES,
  type Eip712Review,
} from "../../domain/eip712";
import type { Eip712V3CompatibilityReview } from "../../domain/eip712V3Compatibility";
import {
  MAX_PERSONAL_SIGN_MESSAGE_BYTES,
  type PersonalSignReview,
} from "../../domain/personalSign";
import {
  admitSessionRequest,
  createSessionGrant,
  ETH_SEND_TRANSACTION_METHOD,
  EIP712_V3_METHOD,
  EIP712_V4_METHOD,
  PERSONAL_SIGN_METHOD,
  supportedSessionMethods,
  WALLET_CALL_SESSION_METHODS,
  WALLET_SEND_CALLS_METHOD,
  WALLET_SWITCH_ETHEREUM_CHAIN_METHOD,
  type IncomingSessionRequest,
} from "../../domain/walletConnect";
import {
  parseWalletConnectTransaction,
  WALLETCONNECT_TRANSACTION_FIELDS,
  WALLETCONNECT_TRANSACTION_QUANTITIES,
  type WalletConnectTransaction,
} from "../../domain/walletConnectTransaction";
import { MAX_CONTRACT_CALL_DATA_BYTES } from "../../domain/contractCallLimits";
import {
  WALLETCONNECT_SAFE_METHODS,
  parseWalletConnectSafeMethod,
  type WalletConnectSafeMethod,
} from "../../domain/walletConnectSafeMethods";
import {
  resolveWalletConnectRequest,
  type WalletConnectRequestResolution,
  type WalletConnectRequestRuntime,
} from "../../application/walletConnectRequests";
import {
  resolveWalletCallTransportRequest,
  snapshotWalletCallTransportRequestResult,
  type WalletCallTransportDependencies,
  type WalletCallTransportRequest,
  type WalletCallTransportResolution,
} from "../../application/walletCallWalletConnect";
import type { WalletCallExecutionRuntime } from "../../application/walletCallExecution";
import type {
  NativeEip712V3SignResult,
  NativeEip712V4SignResult,
  NativePersonalSignResult,
} from "../../ports/vault";
import {
  WalletConnectRequestJournal,
  type JsonRpcResponse,
  type WalletConnectRequestIdentity,
  type AsyncStringKeyValueStore,
} from "./requestJournal";
import { WalletConnectRevocationStore } from "./revocationStore";
import {
  MAX_APPROVAL_DENIAL_TOPICS,
  WalletConnectApprovalDenialStore,
  type WalletConnectApprovalDenial,
} from "./approvalDenialStore";
import type { WalletConnectActivityRecorder } from "../sqlite/activityEvents";
import type { WalletConnectSafeGuardrailRuntime } from "../../application/walletConnectSafeGuardrailRuntime";
import {
  createWalletConnectEip712GuardrailIntent,
  createWalletConnectTransactionGuardrailIntent,
  createWalletConnectWalletCallGuardrailIntent,
} from "../../application/walletConnectSafeGuardrailRuntime";
import type { DappGuardrailIntent } from "../../domain/dappGuardrail";
import type { SessionGuardrailAdmission } from "../../application/sessionGuardrails";
import {
  WalletConnectSafeMethodFailure,
  type WalletConnectSafeInteractiveReview,
  type WalletConnectSafeRequestContext,
} from "../../application/walletConnectSafeMethods";

const DEFAULT_SUPPORTED_CHAINS = Object.freeze(["eip155:1"]);
const SUPPORTED_EVENTS = Object.freeze(["accountsChanged", "chainChanged"]);
const TOPIC = /^[0-9a-f]{64}$/;
const SYMMETRIC_KEY = /^[0-9a-f]{64}$/;
const EIP155_NAMESPACE = /^eip155:[1-9][0-9]*$/;
const EIP155_CHAIN = /^eip155:([1-9][0-9]*)$/;
const MAX_EIP155_CHAIN_ID = (1n << 256n) - 1n;
const MAX_SESSION_CHAINS = 32;
const MAX_SESSION_NAMESPACES = MAX_SESSION_CHAINS;
const MAX_SESSION_METHODS = 32;
const MAX_SESSION_METHOD_LENGTH = 120;
const MAX_SESSION_ACCOUNTS = 64;
const MAX_SESSION_ACCOUNT_LENGTH = 160;
const EVM_ADDRESS_PARAM = /^0x[0-9a-fA-F]{40}$/;
const MAX_PENDING_REQUESTS = 256;
/** Bound locally retained pairing-cancellation evidence. */
const MAX_PENDING_PAIRING_CLEANUPS = 16;
/** Core deletion is authoritative; this only covers in-flight event delivery. */
const PAIRING_CANCELLATION_FENCE_MS = 60_000;
const SETTLEMENT_RETRY_DELAY_MS = 2_000;
const MAX_SAFE_JOURNAL_BYTES = 64 * 1_024;
const MAX_REQUEST_TTL_SECONDS = 15 * 60;
const REQUEST_CLOCK_SKEW_SECONDS = 5;
/** A denial write must not leave a timed-out approval waiting indefinitely. */
const APPROVAL_DENIAL_PERSIST_TIMEOUT_MS = 2_000;
/** Failed approval evidence outlives the relay proposal and any late session it creates. */
const APPROVAL_DENIAL_LIFETIME_SECONDS = 30 * 24 * 60 * 60;
/** A paired relay must promptly deliver a proposal or the user can recover. */
export const WALLETCONNECT_PROPOSAL_TIMEOUT_MS = 45_000;
/** Approval must settle or return control; a late session is revoked locally. */
export const WALLETCONNECT_APPROVAL_TIMEOUT_MS = 30_000;

const PAIRING_CLEANUP_STORAGE_KEY =
  "wren.walletconnect.pairing-cleanup-topics.v1";

export class WalletConnectPairingCleanupStore {
  private topics: string[] | undefined;
  private unavailable = false;
  private transition: Promise<void> = Promise.resolve();

  constructor(private readonly storage: AsyncStringKeyValueStore) {}

  private run<T>(operation: () => Promise<T>) {
    const next = this.transition.then(operation, operation);
    this.transition = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private async load() {
    if (this.unavailable) return undefined;
    try {
      const value = await this.storage.getItem(PAIRING_CLEANUP_STORAGE_KEY);
      const parsed: unknown = value === null ? [] : JSON.parse(value);
      if (
        !Array.isArray(parsed) ||
        parsed.length > MAX_PENDING_PAIRING_CLEANUPS ||
        parsed.some(
          (topic) => typeof topic !== "string" || !TOPIC.test(topic),
        ) ||
        new Set(parsed).size !== parsed.length
      ) {
        this.unavailable = true;
        return undefined;
      }
      this.topics = [...parsed].sort();
      return this.topics;
    } catch {
      this.unavailable = true;
      return undefined;
    }
  }

  private async replace(topics: readonly string[]) {
    try {
      await this.storage.setItem(
        PAIRING_CLEANUP_STORAGE_KEY,
        JSON.stringify([...topics].sort()),
      );
      this.topics = [...topics].sort();
      return true;
    } catch {
      this.unavailable = true;
      return false;
    }
  }

  list() {
    return this.run(async () => {
      const topics = this.topics ?? (await this.load());
      return topics ? Object.freeze([...topics]) : undefined;
    });
  }

  record(topic: string) {
    if (!TOPIC.test(topic)) return Promise.resolve(false);
    return this.run(async () => {
      const topics = this.topics ?? (await this.load());
      if (
        !topics ||
        (topics.length >= MAX_PENDING_PAIRING_CLEANUPS &&
          !topics.includes(topic))
      ) {
        return false;
      }
      return topics.includes(topic) ? true : this.replace([...topics, topic]);
    });
  }

  retire(topic: string) {
    if (!TOPIC.test(topic)) return Promise.resolve(false);
    return this.run(async () => {
      const topics = this.topics ?? (await this.load());
      if (!topics) return false;
      return (
        !topics.includes(topic) ||
        this.replace(topics.filter((candidate) => candidate !== topic))
      );
    });
  }
}

export type WalletConnectApprovalFailureCategory =
  | "request-expired"
  | "authority-changed"
  | "unsupported-request"
  | "relay-unavailable"
  | "relay-configuration"
  | "approval-timeout"
  | "storage-unavailable"
  | "session-not-established"
  | "session-capabilities-mismatch";

/** Safe, bounded diagnostics for proposal approval. Raw relay errors stay internal. */
export class WalletConnectApprovalFailure extends Error {
  constructor(readonly category: WalletConnectApprovalFailureCategory) {
    super(
      category === "authority-changed"
        ? "WalletConnect proposal authority changed"
        : `WalletConnect approval failed: ${category}`,
    );
    this.name = "WalletConnectApprovalFailure";
  }
}

type Client = Awaited<ReturnType<typeof WalletKit.init>>;
type PendingSafeReview = {
  readonly identity: WalletConnectRequestIdentity;
  readonly review: WalletConnectSafeInteractiveReview;
  readonly runtime: WalletConnectSafeGuardrailRuntime;
  readonly settled: Promise<void>;
  readonly markSettled: () => void;
  readonly expiry: ReturnType<typeof setTimeout>;
  settling: boolean;
  lifecycleRejected: boolean;
  responseDelivery: Promise<void> | undefined;
};
type QualifiedChainResolution = Readonly<{
  readonly outcome: "error";
  readonly code: 4901 | 4902 | -32602;
  readonly message: string;
}>;

class WalletConnectGuardrailReviewCancelled extends Error {
  constructor() {
    super("WalletConnect guardrail review was cancelled");
  }
}

export interface WalletConnectProposalView {
  readonly id: number;
  readonly expiresAt: number;
  readonly name: string;
  readonly description: string;
  readonly url: string;
  readonly icons: readonly string[];
  readonly requestedChains: readonly string[];
  readonly requestedMethods: readonly string[];
  readonly verification: "UNKNOWN" | "VALID" | "INVALID";
  readonly flaggedAsScam: boolean;
  /**
   * Immutable local capability snapshot used for this exact proposal. The UI
   * must use these values — never a later, independently derived capability
   * list — and approval rechecks that the same snapshot is still current.
   */
  readonly grantable:
    | Readonly<{
        readonly accountId: string;
        readonly accountAddress: string;
        readonly chains: readonly string[];
        readonly methods: readonly string[];
        readonly chainMethods: readonly Readonly<{
          chainId: string;
          methods: readonly string[];
          omittedMethods: readonly string[];
        }>[];
      }>
    | undefined;
  readonly compatibleWithCurrentCapabilities: boolean;
}

type WalletConnectProposalGrant = Readonly<{
  readonly accountId: string;
  readonly accountAddress: string;
  readonly chains: readonly string[];
  readonly methods: readonly string[];
  readonly compatible: boolean;
  readonly namespaces: SessionTypes.Namespaces | undefined;
  readonly namespaceFingerprint: `0x${string}` | undefined;
}>;

type WalletConnectSafeRequester = Readonly<{
  readonly label: string;
  readonly url: string | null;
}>;

export interface WalletConnectSessionView {
  /** Opaque WalletConnect topic used only to address this exact session. */
  readonly id: string;
  readonly name: string;
  readonly url: string;
  /** Exact granted account when the session contains one unambiguous EVM address. */
  readonly accountAddress: string | null;
  readonly accountAvailability: "single" | "multiple" | "not-reported";
  /** False when an SDK session cannot be projected completely within bounds. */
  readonly permissionsAvailable: boolean;
  readonly chains: readonly string[];
  readonly methods: readonly string[];
  /** WalletConnect expiry in Unix seconds, or null when the SDK omits valid evidence. */
  readonly expiresAt: number | null;
}

export interface WalletConnectSigningHandler {
  personalSign(
    account: SecretAccount,
    review: PersonalSignReview,
  ): Promise<NativePersonalSignResult>;
  eip712V4?(
    account: SecretAccount,
    review: Eip712Review,
  ): Promise<NativeEip712V4SignResult>;
  eip712V3?(
    account: SecretAccount,
    review: Eip712V3CompatibilityReview,
  ): Promise<NativeEip712V3SignResult>;
  /** Idempotently cancels only the matching active legacy V3 native review. */
  cancelEip712V3?(identity: string): Promise<void>;
  cancel(): Promise<void>;
}

/**
 * A single EIP-1193 transaction is deliberately delegated to the same
 * qualified native review/outbox boundary as the local Send flow. The
 * transport never receives a raw private key or signed transaction bytes.
 */
export interface WalletConnectTransactionHandler {
  supportsChain(chainId: string): boolean;
  readonly supportsApprovalEditor?: true;
  executeSendTransaction(request: {
    readonly topic: string;
    readonly id: number;
    readonly chainId: string;
    readonly account: SecretAccount;
    readonly transaction: WalletConnectTransaction;
    readonly expiresAt: number;
    readonly authorizeApproval?: (amount: bigint) => Promise<`0x${string}`>;
    readonly selectNetwork?: () => ReturnType<
      WalletConnectChainHandler["switchChain"]
    >;
    /** Runs after preflight and immediately before the native signer is invoked. */
    readonly recheckImmediatelyBeforeNative?: () => Promise<void>;
    /** Observes the durable signed operation before broadcast. */
    readonly onSubmitting?: (operationId: string) => void;
  }): Promise<
    | Readonly<{
        readonly outcome: "submitted";
        readonly transactionHash: string;
      }>
    | Readonly<{
        readonly outcome:
          | "rejected"
          | "expired"
          | "interrupted"
          | "unavailable"
          | "uncertain"
          | "invalid-transaction"
          | "select-network";
      }>
    | Readonly<{
        readonly outcome: "failed";
        readonly reason?: "pending-nonce-mismatch" | "preflight";
      }>
  >;
  cancel(): Promise<void>;
}

export type WalletConnectTransactionFeedback = Readonly<{
  accountId: string;
  chainId: string;
  phase:
    | "preparing"
    | "submitting"
    | "submitted"
    | "signed"
    | "expired"
    | "uncertain"
    | "failed";
  operationId?: string;
  message?: string;
}>;

/** Bounded configured-chain changes; arbitrary RPC URLs never cross WC. */
export interface WalletConnectChainHandler {
  switchChain(request: {
    readonly chainId: string;
    readonly requester: Readonly<{
      readonly label: string;
      readonly url: string | null;
    }>;
    readonly assertCurrent: () => void;
  }): Promise<
    "approved" | "unchanged" | "rejected" | "unknown-chain" | "unavailable"
  >;
}

/** Qualified EIP-5792 execution and status boundary supplied by composition. */
export interface WalletConnectWalletCallHandler extends Pick<
  WalletCallTransportDependencies,
  "readStatus" | "showStatus"
> {
  /** True only when native bundle review can faithfully present this chain. */
  supportsChain(chainId: string): boolean;
  executeSendCalls(
    request: Parameters<WalletCallTransportDependencies["executeSendCalls"]>[0],
    readRuntime: (topic: string) => WalletCallExecutionRuntime | undefined,
  ): ReturnType<WalletCallTransportDependencies["executeSendCalls"]>;
  /** Cancels any process-local native wallet-call review/session. */
  cancel(): Promise<void>;
}

/**
 * Evidence that every session which could use the currently selected account
 * was durably denied locally.  A scheduled remote disconnect is deliberately
 * not part of this proof: relay availability must not keep account removal
 * from waiting on the network, and a failed disconnect never reopens local
 * authority.
 */
export interface WalletConnectAuthorityWithdrawal {
  readonly localAuthorityDenied: true;
  /** Exact account authority that was fenced before persistence may change. */
  readonly accountId: string | null;
  readonly topics: readonly string[];
  readonly remoteDisconnect: "not-needed" | "scheduled";
}

export type WalletConnectTransportEvent =
  | { readonly type: "proposal"; readonly proposal: WalletConnectProposalView }
  | { readonly type: "proposal-closed"; readonly id: number }
  | {
      /**
       * Local-only pairing progress. It intentionally excludes URI, pairing
       * topic, peer metadata, and raw relay errors.
       */
      readonly type: "pairing";
      readonly pairing: WalletConnectPairingState;
    }
  | {
      readonly type: "sessions-changed";
      readonly count: number;
      readonly sessions: readonly WalletConnectSessionView[];
    }
  | {
      readonly type: "transaction-feedback";
      readonly feedback: WalletConnectTransactionFeedback | undefined;
    }
  | {
      readonly type: "signing-network-selected";
      readonly accountId: string;
      readonly chainId: string;
    }
  | {
      readonly type: "safe-method-review";
      /** Review evidence excludes raw topic and peer metadata. */
      readonly review: WalletConnectSafeInteractiveReview;
      /** Sanitized peer metadata only; raw topics never leave this transport. */
      readonly requester: WalletConnectSafeRequester;
      /** Exact authority that admitted this review. */
      readonly account: Readonly<{
        readonly id: string;
        readonly address: string;
      }>;
      readonly chainId: string;
    }
  | {
      readonly type: "safe-method-review-closed";
      readonly reviewId: string;
    }
  | {
      readonly type: "guardrail-warning";
      readonly reviewId: string;
      readonly fingerprint: string;
      readonly phase: "request-time" | "queued-change" | "immediate-pre-native";
      readonly review: Exclude<
        SessionGuardrailAdmission,
        { state: "admitted" }
      >["review"];
      readonly requester: WalletConnectSafeRequester;
      readonly account: Readonly<{
        readonly id: string;
        readonly address: string;
      }>;
      readonly chainId: string;
    }
  | {
      readonly type: "guardrail-warning-closed";
      readonly reviewId: string;
    };

export type WalletConnectPairingFailureCategory =
  "offline" | "relay-auth" | "expired-or-duplicate" | "subscribe" | "unknown";

export type WalletConnectPairingMilestone =
  | "idle"
  | "pairing"
  | "awaiting-proposal"
  | "proposal-received"
  | "proposal-timeout"
  | "failed";

export type WalletConnectPairingState = Readonly<{
  readonly generation: number;
  readonly milestone: WalletConnectPairingMilestone;
  readonly failure: WalletConnectPairingFailureCategory | undefined;
}>;

type TransportListener = (event: WalletConnectTransportEvent) => void;

function valuesFromNamespaces(
  namespaces: Record<
    string,
    { readonly chains?: readonly string[]; readonly methods: readonly string[] }
  >,
) {
  const chains = new Set<string>();
  const methods = new Set<string>();

  for (const [namespace, value] of Object.entries(namespaces)) {
    if (namespace === "eip155")
      value.chains?.forEach((chain) => chains.add(chain));
    else if (namespace.startsWith("eip155:")) chains.add(namespace);
    value.methods.forEach((method) => methods.add(method));
  }

  return { chains: [...chains].sort(), methods: [...methods].sort() };
}

const UNSAFE_DISPLAY_CHARACTERS =
  /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu;

const safeMetadataText = (value: unknown, limit: number) =>
  typeof value === "string"
    ? value
        .replace(UNSAFE_DISPLAY_CHARACTERS, "")
        .replace(/\s+/gu, " ")
        .trim()
        .slice(0, limit)
    : "";

function normalizeSupportedChains(chains: readonly string[]) {
  if (chains.length === 0) {
    throw new Error("Invalid WalletConnect chain capabilities");
  }
  const normalized = new Set<string>();
  for (const chain of chains) {
    if (!canonicalSessionChain(chain)) {
      throw new Error("Invalid WalletConnect chain capability");
    }
    normalized.add(chain);
  }
  if (normalized.size !== chains.length) {
    throw new Error("Duplicate WalletConnect chain capability");
  }
  return Object.freeze(
    [...normalized].sort((left, right) => {
      const leftId = BigInt(left.slice("eip155:".length));
      const rightId = BigInt(right.slice("eip155:".length));
      return leftId < rightId ? -1 : leftId > rightId ? 1 : 0;
    }),
  );
}

function supportedNamespaces(
  account: Account,
  canPersonalSign: boolean,
  canEip712V3: boolean,
  canEip712V4: boolean,
  canWalletCalls: boolean,
  canSendTransaction: boolean,
  canManageChains: boolean,
  supportedChains: readonly string[],
  safeMethods: readonly WalletConnectSafeMethod[] = [],
) {
  return {
    eip155: {
      chains: [...supportedChains],
      methods: [
        ...supportedSessionMethods(
          account,
          canPersonalSign,
          canEip712V4,
          canWalletCalls,
          canSendTransaction,
          canManageChains,
          canEip712V3,
        ),
        ...safeMethods,
      ],
      events: [...SUPPORTED_EVENTS],
      accounts: supportedChains.map((chain) => `${chain}:${account.address}`),
    },
  };
}

type ChainMethodCheck = (chainId: string, method: string) => boolean;

function namespaceIncludesChain(
  namespace: string,
  chains: readonly string[] | undefined,
  chainId: string,
): boolean {
  return (
    namespace === chainId ||
    (namespace === "eip155" && (!chains || chains.includes(chainId)))
  );
}

function projectApprovedNamespaces(
  proposal: WalletKitTypes.SessionProposal["params"],
  supported: ReturnType<typeof supportedNamespaces>,
  supportsMethod: ChainMethodCheck,
): SessionTypes.Namespaces {
  const required = Object.entries(proposal.requiredNamespaces);
  const optional = Object.entries(proposal.optionalNamespaces ?? {});
  const declarations = [...required, ...optional];
  const requested = (chain: string, scopes: typeof required) =>
    scopes.some(([key, scope]) =>
      namespaceIncludesChain(key, scope.chains, chain),
    );
  const { chains, accounts } = supported.eip155;
  if (chains.length > MAX_SESSION_CHAINS) {
    const requiredChains = new Set(
      chains.filter((chain) => requested(chain, required)),
    );
    const boundedChains = [
      ...requiredChains,
      ...chains.filter(
        (chain) =>
          !requiredChains.has(chain) &&
          (declarations.length === 0 || requested(chain, optional)),
      ),
    ].slice(0, MAX_SESSION_CHAINS);
    const included = new Set(boundedChains);
    supported = {
      eip155: {
        ...supported.eip155,
        chains: boundedChains,
        accounts: accounts.filter((account) =>
          included.has(account.slice(0, account.lastIndexOf(":"))),
        ),
      },
    };
  }
  const projected = buildApprovedNamespaces({
    proposal,
    supportedNamespaces: supported,
  });
  const common = projected.eip155;
  if (!common) return projected;
  const perChain = common.accounts.map<
    [string, SessionTypes.Namespaces[string]]
  >((account) => {
    const chain = account.slice(0, account.lastIndexOf(":"));
    const methods = common.methods.filter(
      (method) =>
        supportsMethod(chain, method) &&
        (declarations.length === 0 ||
          declarations.some(
            ([namespace, scope]) =>
              namespaceIncludesChain(namespace, scope.chains, chain) &&
              scope.methods.includes(method),
          )),
    );
    return [
      chain,
      {
        chains: [chain],
        accounts: [account],
        methods,
        events: [...common.events],
      },
    ];
  });
  const first = perChain[0]?.[1];
  if (!first) return {};
  if (
    perChain.every(([, scope]) => sameStringSet(scope.methods, first.methods))
  ) {
    return { eip155: { ...common, methods: first.methods } };
  }
  // A flat namespace can represent one group. Keep every other scope disjoint.
  const groups = new Map<string, string[]>();
  for (const [chain, scope] of perChain) {
    const key = JSON.stringify(scope.methods);
    const group = groups.get(key);
    if (group) group.push(chain);
    else groups.set(key, [chain]);
  }
  const largest = [...groups.values()].sort(
    (left, right) => right.length - left.length,
  )[0];
  if (!largest || largest.length === 1) return Object.fromEntries(perChain);
  const grouped = perChain.filter(([chain]) => largest.includes(chain));
  return {
    eip155: {
      chains: largest,
      accounts: grouped.flatMap(([, scope]) => scope.accounts),
      methods: grouped[0]![1].methods,
      events: [...common.events],
    },
    ...Object.fromEntries(
      perChain.filter(([chain]) => !largest.includes(chain)),
    ),
  };
}

function createProposalGrant(
  proposal: WalletKitTypes.SessionProposal["params"],
  account: Account | undefined,
  canPersonalSign: boolean,
  canEip712V3: boolean,
  canEip712V4: boolean,
  canWalletCalls: boolean,
  canSendTransaction: boolean,
  canManageChains: boolean,
  supportedChains: readonly string[],
  supportsMethod: ChainMethodCheck,
  safeMethods: readonly WalletConnectSafeMethod[] = [],
): WalletConnectProposalGrant | undefined {
  if (!account) return;
  const supported = supportedNamespaces(
    account,
    canPersonalSign,
    canEip712V3,
    canEip712V4,
    canWalletCalls,
    canSendTransaction,
    canManageChains,
    supportedChains,
    safeMethods,
  );
  let namespaces: SessionTypes.Namespaces | undefined;
  let namespaceFingerprint: `0x${string}` | undefined;
  try {
    const projected = projectApprovedNamespaces(
      proposal,
      supported,
      supportsMethod,
    );
    if (
      !isConformingNamespaces(proposal.requiredNamespaces, projected, "approve")
    ) {
      namespaceFingerprint = approvalNamespaceFingerprint(projected);
      if (namespaceFingerprint) namespaces = projected;
    }
  } catch {
    // A projection that the SDK cannot approve stays unavailable.
  }
  return Object.freeze({
    accountId: account.id,
    accountAddress: account.address,
    chains: Object.freeze(supported.eip155.chains),
    methods: Object.freeze(supported.eip155.methods),
    compatible: namespaces !== undefined,
    namespaces,
    namespaceFingerprint,
  });
}

function sameProposalGrant(
  left: WalletConnectProposalGrant | undefined,
  right: WalletConnectProposalGrant | undefined,
) {
  return (
    left?.accountId === right?.accountId &&
    left?.accountAddress === right?.accountAddress &&
    left?.compatible === right?.compatible &&
    left?.namespaceFingerprint === right?.namespaceFingerprint &&
    left?.chains.length === right?.chains.length &&
    left?.chains.every((chain, index) => chain === right?.chains[index]) &&
    left?.methods.length === right?.methods.length &&
    left?.methods.every((method, index) => method === right?.methods[index])
  );
}

function inspectProposal(
  event: WalletKitTypes.SessionProposal,
  grantable: WalletConnectProposalGrant | undefined,
): WalletConnectProposalView {
  const proposal = event.params;
  const required = valuesFromNamespaces(proposal.requiredNamespaces);
  const optional = valuesFromNamespaces(proposal.optionalNamespaces);
  const metadata = proposal.proposer.metadata;
  const verification = event.verifyContext.verified.validation;
  const approved = grantable?.namespaces
    ? createSessionGrant(
        event.params.pairingTopic,
        proposal.expiryTimestamp,
        grantable.namespaces,
      )
    : undefined;
  const requested = [
    ...Object.entries(proposal.requiredNamespaces),
    ...Object.entries(proposal.optionalNamespaces ?? {}),
  ];
  const chainMethods = approved?.chainApprovals.map(({ chainId, methods }) =>
    Object.freeze({
      chainId,
      methods,
      omittedMethods: Object.freeze(
        approved.methods.filter(
          (method) =>
            !methods.includes(method) &&
            requested.some(
              ([key, scope]) =>
                namespaceIncludesChain(key, scope.chains, chainId) &&
                scope.methods.includes(method),
            ),
        ),
      ),
    }),
  );

  const icons = Array.isArray(metadata.icons)
    ? metadata.icons
        .filter((icon): icon is string => typeof icon === "string")
        .slice(0, 4)
        .map((icon) => safeMetadataText(icon, 1024))
        .filter((icon) => icon.length > 0)
    : [];

  return Object.freeze({
    id: event.id,
    expiresAt: proposal.expiryTimestamp,
    name: safeMetadataText(metadata.name, 120) || "Unknown app",
    description: safeMetadataText(metadata.description, 280),
    url: safeMetadataText(metadata.url, 512),
    icons: Object.freeze(icons),
    requestedChains: Object.freeze([
      ...new Set([...required.chains, ...optional.chains]),
    ]),
    requestedMethods: Object.freeze([
      ...new Set([...required.methods, ...optional.methods]),
    ]),
    verification:
      verification === "VALID" || verification === "INVALID"
        ? verification
        : "UNKNOWN",
    flaggedAsScam: event.verifyContext.verified.isScam === true,
    grantable:
      grantable === undefined
        ? undefined
        : Object.freeze({
            accountId: grantable.accountId,
            accountAddress: grantable.accountAddress,
            chains: Object.freeze(approved?.chains ?? []),
            methods: Object.freeze(approved?.methods ?? []),
            chainMethods: Object.freeze(chainMethods ?? []),
          }),
    compatibleWithCurrentCapabilities:
      grantable?.compatible === true && approved !== undefined,
  });
}

function validatePairingUri(candidate: string) {
  if (
    typeof candidate !== "string" ||
    candidate.length === 0 ||
    candidate.length > 4096
  ) {
    throw new Error("Invalid WalletConnect URI");
  }
  const uri = candidate.trim();
  if (uri.length === 0 || !uri.startsWith("wc:")) {
    throw new Error("Invalid WalletConnect URI");
  }

  try {
    const parsed = parseUri(uri);
    if (
      parsed.version !== 2 ||
      !TOPIC.test(parsed.topic) ||
      !parsed.symKey ||
      !SYMMETRIC_KEY.test(parsed.symKey) ||
      !parsed.relay.protocol
    ) {
      throw new Error("Invalid WalletConnect URI");
    }
    return Object.freeze({ uri, pairingTopic: parsed.topic });
  } catch {
    throw new Error("Invalid WalletConnect URI");
  }
}

const RELAY_AUTH_ERROR =
  /allowlist|allow.?list|project.?id|unauthori[sz]ed|forbidden|\b40[13]\b/u;

const REVIEW_QUEUED_METHODS: ReadonlySet<string> = new Set([
  PERSONAL_SIGN_METHOD,
  EIP712_V3_METHOD,
  EIP712_V4_METHOD,
  WALLET_SEND_CALLS_METHOD,
  ETH_SEND_TRANSACTION_METHOD,
  WALLET_SWITCH_ETHEREUM_CHAIN_METHOD,
  "wallet_addEthereumChain",
  "wallet_watchAsset",
  "wallet_requestPermissions",
]);

const ACTIVITY_METHOD_CLASS: ReadonlyMap<
  string,
  "accounts" | "personal-sign" | "eip712" | "send-transaction" | "wallet-call"
> = new Map([
  ["eth_accounts", "accounts"],
  ["eth_requestAccounts", "accounts"],
  [PERSONAL_SIGN_METHOD, "personal-sign"],
  [EIP712_V3_METHOD, "eip712"],
  [EIP712_V4_METHOD, "eip712"],
  [ETH_SEND_TRANSACTION_METHOD, "send-transaction"],
  ...WALLET_CALL_SESSION_METHODS.map(
    (method) => [method, "wallet-call"] as const,
  ),
]);

/** Categorizes only fixed, local-safe diagnostics; raw relay text is discarded. */
function pairingFailureCategory(
  error: unknown,
): WalletConnectPairingFailureCategory {
  const message = error instanceof Error ? error.message.toLowerCase() : "";
  if (/offline|network|internet|fetch|socket|timeout/u.test(message)) {
    return "offline";
  }
  if (RELAY_AUTH_ERROR.test(message)) {
    return "relay-auth";
  }
  if (/expired|duplicate|already.*pair|pairing.*exist/u.test(message)) {
    return "expired-or-duplicate";
  }
  if (/subscri/u.test(message)) return "subscribe";
  return "unknown";
}

function approvalRelayFailure(error: unknown): WalletConnectApprovalFailure {
  const message = error instanceof Error ? error.message.toLowerCase() : "";
  if (RELAY_AUTH_ERROR.test(message)) {
    return new WalletConnectApprovalFailure("relay-configuration");
  }
  return new WalletConnectApprovalFailure("relay-unavailable");
}

/**
 * Hashes a bounded, exact namespace shape. The marker contains no account address or peer
 * metadata, yet can identify only the session that a timed-out approval was about to create.
 */
function approvalNamespaceFingerprint(
  candidate: unknown,
): `0x${string}` | undefined {
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
    return;
  }
  let namespaceKeys: string[];
  try {
    namespaceKeys = Object.keys(candidate as Record<string, unknown>);
  } catch {
    return;
  }
  if (
    namespaceKeys.length === 0 ||
    namespaceKeys.length > MAX_SESSION_NAMESPACES
  ) {
    return;
  }
  const canonical: {
    readonly namespace: string;
    readonly accounts: readonly string[];
    readonly chains: readonly string[];
    readonly events: readonly string[];
    readonly methods: readonly string[];
  }[] = [];
  let accountCount = 0;
  let chainCount = 0;
  const distinctMethods = new Set<string>();
  const distinctEvents = new Set<string>();
  for (const namespace of namespaceKeys.sort()) {
    if (namespace.length === 0 || namespace.length > 120) return;
    const value = (candidate as Record<string, unknown>)[namespace];
    if (!value || typeof value !== "object" || Array.isArray(value)) return;
    const record = value as Record<string, unknown>;
    if (
      !Array.isArray(record.accounts) ||
      !Array.isArray(record.methods) ||
      !Array.isArray(record.events) ||
      (record.chains !== undefined && !Array.isArray(record.chains))
    ) {
      return;
    }
    const accounts = record.accounts;
    const methods = record.methods;
    const events = record.events;
    const chains = record.chains ?? [];
    accountCount += accounts.length;
    chainCount += chains.length;
    if (
      accountCount > MAX_SESSION_ACCOUNTS ||
      methods.length > MAX_SESSION_METHODS ||
      events.length > MAX_SESSION_METHODS ||
      chainCount > MAX_SESSION_CHAINS ||
      accounts.some(
        (value) =>
          typeof value !== "string" ||
          value.length === 0 ||
          value.length > MAX_SESSION_ACCOUNT_LENGTH,
      ) ||
      methods.some(
        (value) =>
          typeof value !== "string" ||
          value.length === 0 ||
          value.length > MAX_SESSION_METHOD_LENGTH,
      ) ||
      events.some(
        (value) =>
          typeof value !== "string" || value.length === 0 || value.length > 120,
      ) ||
      chains.some(
        (value) => typeof value !== "string" || !canonicalSessionChain(value),
      )
    ) {
      return;
    }
    for (const method of methods) distinctMethods.add(method);
    for (const event of events) distinctEvents.add(event);
    if (
      distinctMethods.size > MAX_SESSION_METHODS ||
      distinctEvents.size > MAX_SESSION_METHODS
    )
      return;
    canonical.push({
      namespace,
      accounts: [...accounts].sort(),
      chains: [...chains].sort(),
      events: [...events].sort(),
      methods: [...methods].sort(),
    });
  }
  try {
    return keccak256(toUtf8Bytes(JSON.stringify(canonical))) as `0x${string}`;
  } catch {
    return;
  }
}

export class WalletConnectTransport {
  private readonly listeners = new Set<TransportListener>();
  private readonly proposals = new Map<
    number,
    WalletKitTypes.SessionProposal
  >();
  private readonly proposalGrants = new Map<
    number,
    WalletConnectProposalGrant | undefined
  >();
  /** Changes synchronously before any proposal-relevant authority mutation. */
  private proposalAuthorityEpoch = 0n;
  private readonly revokedTopics: Set<string>;
  /** Timed-out approval markers stay through the late-session denial lifetime. */
  private readonly approvalDenials = new Map<
    string,
    WalletConnectApprovalDenial
  >();
  /** A failed durable denial write permanently pauses this transport instance. */
  private approvalDenialStorageUnavailable = false;
  private readonly activeRequests = new Set<string>();
  /** Retains validated pairing evidence across SDK session_delete ordering. */
  private readonly sessionPairingTopics = new Map<string, string>();
  private account: Account | undefined;
  private accountConfigured = false;
  /** A transient provider refresh pauses admission without deleting sessions. */
  private authoritySuspended = false;
  private activeSafeSettlementReviewId: string | undefined;
  private activeChainRegistryCommit:
    | Readonly<{ readonly reviewId: string; readonly origin: object }>
    | undefined;
  private preservedChainRegistryCommitOrigin: object | undefined;
  private supportedChains: readonly string[] = DEFAULT_SUPPORTED_CHAINS;
  private signingHandler: WalletConnectSigningHandler | undefined;
  private walletCallHandler: WalletConnectWalletCallHandler | undefined;
  private transactionHandler: WalletConnectTransactionHandler | undefined;
  private chainHandler: WalletConnectChainHandler | undefined;
  private activityRecorder: WalletConnectActivityRecorder | undefined;
  /** Undefined is the intentional false gate: safe methods stay unadvertised. */
  private safetyRuntime: WalletConnectSafeGuardrailRuntime | undefined;
  private readonly safeReviews = new Map<string, PendingSafeReview>();
  private readonly safetyCancellation = new Map<string, Promise<void>>();
  private readonly safetyRevocations = new Map<
    string,
    WalletConnectSafeGuardrailRuntime
  >();
  private readonly guardrailReviews = new Map<
    string,
    {
      readonly identity: string;
      readonly fingerprint: string;
      readonly timer: ReturnType<typeof setTimeout>;
      resolve: (fingerprint: string) => void;
      reject: () => void;
    }
  >();
  /** One exact review fingerprint, retained only for this in-flight request. */
  private readonly guardrailAcknowledgements = new Map<string, string>();
  private reviewQueue: Promise<void> = Promise.resolve();
  private restoredRequestsQueued = false;
  private readonly deferredRequests = new Map<
    string,
    WalletKitTypes.SessionRequest
  >();
  private readonly queuedReviewRequests = new Set<string>();
  private settlementRetryTimer: ReturnType<typeof setTimeout> | undefined;
  private settlementRetryRunning = false;
  private relayReconnectInFlight = false;
  private readonly remoteDisconnects = new Map<string, Promise<void>>();
  /** Prevent concurrent session teardown paths from deleting one pairing twice. */
  private readonly remotePairingDisconnects = new Map<string, Promise<void>>();
  private readonly attemptedRemoteDisconnects = new Set<string>();
  private readonly failedRemoteDisconnects = new Set<string>();
  private withdrawalTransition: Promise<void> = Promise.resolve();
  private pairingGeneration = 0;
  private pairingTimeout: ReturnType<typeof setTimeout> | undefined;
  private activePairingGeneration: number | undefined;
  private activePairingCompletion:
    | {
        readonly generation: number;
        readonly promise: Promise<WalletConnectPairingMilestone>;
        readonly resolve: (milestone: WalletConnectPairingMilestone) => void;
      }
    | undefined;
  /** Retained only while matching this exact pending relay proposal. */
  private activePairingTopic: string | undefined;
  /**
   * Topics cancelled locally stay fenced until an intentional new pairing
   * attempt reuses that exact URI. A Core disconnect is best-effort, so this
   * local fence is what prevents a relay race from reaching the UI.
   */
  private readonly cancelledPairingTopics = new Map<string, number>();
  /** Durable cleanup obligations survive Core session removal and restart. */
  private readonly pairingCleanupTopics = new Set<string>();
  private pairingCleanupStorageUnavailable = false;
  /** Saturation rejects all proposals until expired fences free capacity. */
  private pairingAdmissionFenced = false;
  /**
   * A WalletKit pair() can resolve after its lifecycle has been cancelled.
   * Retain the exact validated topic by generation so that completion gets a
   * second Core cleanup attempt even when a later generation has started.
   */
  private readonly cancelledPendingPairings = new Map<number, string>();
  private activePairingOperation:
    | { readonly generation: number; readonly topic: string; settled: boolean }
    | undefined;
  private activeSigning:
    | {
        readonly identity: string;
        readonly requestId: number;
        readonly topic: string;
        readonly cancel: () => Promise<void>;
        readonly timer: ReturnType<typeof setTimeout>;
        readonly exactCancellation: boolean;
        cancelled: boolean;
      }
    | undefined;

  private constructor(
    private readonly client: Client,
    private readonly requestJournal: WalletConnectRequestJournal,
    private readonly revocationStore: WalletConnectRevocationStore,
    private readonly approvalDenialStore: WalletConnectApprovalDenialStore,
    private readonly pairingCleanupStore: WalletConnectPairingCleanupStore,
    revokedTopics: readonly string[],
    approvalDenials: readonly WalletConnectApprovalDenial[],
    pairingCleanupTopics: readonly string[],
    private readonly qualificationBuild = false,
    private readonly proposalTimeoutMs = WALLETCONNECT_PROPOSAL_TIMEOUT_MS,
    private readonly approvalTimeoutMs = WALLETCONNECT_APPROVAL_TIMEOUT_MS,
  ) {
    this.revokedTopics = new Set(revokedTopics);
    for (const denial of approvalDenials) {
      this.approvalDenials.set(this.approvalDenialKey(denial), denial);
    }
    pairingCleanupTopics.forEach((topic) =>
      this.pairingCleanupTopics.add(topic),
    );
    this.rememberSessionPairings(this.client.getActiveSessions());
    client.on("session_proposal", (event) => this.receiveProposal(event));
    client.on("proposal_expire", ({ id }) => {
      this.proposals.delete(id);
      this.proposalGrants.delete(id);
      this.emit({ type: "proposal-closed", id });
    });
    client.on("session_delete", ({ topic }) => {
      if (!TOPIC.test(topic)) return;
      const pairingTopic =
        this.sessionPairingTopics.get(topic) ??
        this.client.getActiveSessions()[topic]?.pairingTopic;
      this.sessionPairingTopics.delete(topic);
      this.fenceTopics([topic]);
      void this.serializeWithdrawal(() =>
        this.prepareTopicRevocations([topic]),
      ).catch(() => undefined);
      if (!this.client.getActiveSessions()[topic]) {
        void this.revocationStore.confirmRemoved(topic).then((confirmed) => {
          if (!confirmed) return;
          this.revokedTopics.delete(topic);
          this.emitSessionCount();
        });
      }
      if (
        typeof pairingTopic === "string" &&
        TOPIC.test(pairingTopic) &&
        !this.pairingHasLiveReference(pairingTopic, topic)
      ) {
        void this.teardownUnusedSessionPairings([pairingTopic]);
      }
      this.emitSessionCount();
    });
    client.on("session_request", (event) => {
      this.observeTimedOutApprovalSessions();
      this.enqueueRequest(event);
    });
    client.on("session_request_expire", ({ id }) => {
      this.cancelActiveSigning(undefined, id);
    });
    this.observeTimedOutApprovalSessions();
    this.retryPairingCleanups();
  }

  static async create(projectId: string, qualificationBuild = false) {
    const logger = pino({ enabled: false });
    const core = new Core({
      projectId,
      customStoragePrefix: "wren-mobile-0.1",
      logger,
      telemetryEnabled: false,
    });
    const client = await WalletKit.init({
      // These packages resolve the same @walletconnect/types release, but its
      // Core declarations conflict under exactOptionalPropertyTypes.
      core: core as WalletKitTypes.Options["core"],
      // Use Wren's bounded review queue. WalletKit's queue waits for relay
      // acknowledgement before emitting an otherwise independent request.
      signConfig: { disableRequestQueue: true },
      metadata: {
        name: qualificationBuild ? "Wren Qualification" : "Wren",
        description: "Standalone EVM wallet for iOS and Android",
        url: "https://github.com/jorphex/wren-mobile",
        icons: [
          "https://raw.githubusercontent.com/jorphex/wren/main/asset/brand/exports/app/wren-app-icon-512.png",
        ],
        redirect: {
          native: qualificationBuild ? "wren-qualification://" : "wren://",
        },
      },
    });

    const requestJournal = new WalletConnectRequestJournal({
      storage: AsyncStorage,
    });
    const revocationStore = new WalletConnectRevocationStore(AsyncStorage);
    const approvalDenialStore = new WalletConnectApprovalDenialStore(
      AsyncStorage,
    );
    const pairingCleanupStore = new WalletConnectPairingCleanupStore(
      AsyncStorage,
    );
    let revokedTopics = await revocationStore.list();
    if (!revokedTopics) {
      throw new Error("WalletConnect revocation state is unavailable");
    }
    for (const topic of revokedTopics) {
      if (
        !client.getActiveSessions()[topic] &&
        !(await revocationStore.confirmRemoved(topic))
      ) {
        throw new Error("WalletConnect revocation state is unavailable");
      }
    }
    revokedTopics = await revocationStore.list();
    if (!revokedTopics) {
      throw new Error("WalletConnect revocation state is unavailable");
    }
    const approvalDenials = await approvalDenialStore.list();
    if (!approvalDenials) {
      throw new Error("WalletConnect approval-denial state is unavailable");
    }
    const pairingCleanupTopics = await pairingCleanupStore.list();
    if (!pairingCleanupTopics) {
      throw new Error("WalletConnect pairing cleanup state is unavailable");
    }
    return new WalletConnectTransport(
      client,
      requestJournal,
      revocationStore,
      approvalDenialStore,
      pairingCleanupStore,
      revokedTopics,
      approvalDenials,
      pairingCleanupTopics,
      qualificationBuild,
    );
  }

  setAccount(
    account: Account | undefined,
    signingHandler?: WalletConnectSigningHandler,
    supportedChains: readonly string[] = DEFAULT_SUPPORTED_CHAINS,
    walletCallHandler?: WalletConnectWalletCallHandler,
    transactionHandler?: WalletConnectTransactionHandler,
    chainHandler?: WalletConnectChainHandler,
    activityRecorder?: WalletConnectActivityRecorder,
    safetyRuntime?: WalletConnectSafeGuardrailRuntime,
  ) {
    if (this.approvalDenialStorageUnavailable) {
      this.suspendAuthorityAdmission();
      return;
    }
    const nextSupportedChains = normalizeSupportedChains(supportedChains);
    const signerChanged = !sameSigningAccount(this.account, account);
    const nextSigningHandler =
      account?.type !== "watch" ? signingHandler : undefined;
    const nextWalletCallHandler =
      account?.type !== "watch" ? walletCallHandler : undefined;
    const nextTransactionHandler =
      account?.type !== "watch" ? transactionHandler : undefined;
    const nextChainHandler =
      account?.type !== "watch" ? chainHandler : undefined;
    const previousSafetyRuntime = this.safetyRuntime;
    const nextSafetyRuntime = account ? safetyRuntime : undefined;
    const handlerChanged = this.signingHandler !== nextSigningHandler;
    const walletCallHandlerChanged =
      this.walletCallHandler !== nextWalletCallHandler;
    const transactionHandlerChanged =
      this.transactionHandler !== nextTransactionHandler;
    const chainHandlerChanged = this.chainHandler !== nextChainHandler;
    const safetyRuntimeChanged = this.safetyRuntime !== nextSafetyRuntime;
    const supportedChainsChanged =
      this.supportedChains.length !== nextSupportedChains.length ||
      this.supportedChains.some(
        (chainId, index) => chainId !== nextSupportedChains[index],
      );
    const proposalAuthorityChanged =
      signerChanged ||
      supportedChainsChanged ||
      handlerChanged ||
      walletCallHandlerChanged ||
      transactionHandlerChanged ||
      chainHandlerChanged ||
      safetyRuntimeChanged;
    const shouldRevokeSessions =
      this.accountConfigured &&
      (signerChanged ||
        handlerChanged ||
        walletCallHandlerChanged ||
        transactionHandlerChanged ||
        chainHandlerChanged ||
        safetyRuntimeChanged);
    if (proposalAuthorityChanged) this.proposalAuthorityEpoch += 1n;
    this.accountConfigured = true;
    this.authoritySuspended = false;
    this.preservedChainRegistryCommitOrigin = undefined;
    this.account = account;
    this.supportedChains = nextSupportedChains;
    this.signingHandler = nextSigningHandler;
    this.walletCallHandler = nextWalletCallHandler;
    this.transactionHandler = nextTransactionHandler;
    this.chainHandler = nextChainHandler;
    this.activityRecorder = activityRecorder;
    this.safetyRuntime = nextSafetyRuntime;
    if (
      signerChanged ||
      handlerChanged ||
      walletCallHandlerChanged ||
      transactionHandlerChanged ||
      chainHandlerChanged ||
      safetyRuntimeChanged ||
      !this.signingHandler
    ) {
      this.cancelActiveSigning();
    }
    const activeSessions = this.observedActiveSessions();
    const topicsToRevoke = shouldRevokeSessions
      ? Object.keys(activeSessions)
      : Object.entries(activeSessions)
          .filter(
            ([topic, session]) =>
              this.revokedTopics.has(topic) ||
              !account ||
              !sessionMatchesCapabilities(
                session,
                account,
                this.canPersonalSign(),
                this.canEip712V3(),
                this.canEip712V4(),
                this.canWalletCalls(),
                this.canSendTransaction(),
                this.canManageChains(),
                this.supportedChains,
                (chain, method) => this.supportsChainMethod(chain, method),
                this.advertisedSafeMethods(),
              ),
          )
          .map(([topic]) => topic);
    if (topicsToRevoke.length > 0) {
      void this.disconnectTopics(
        topicsToRevoke,
        safetyRuntimeChanged ? previousSafetyRuntime : this.safetyRuntime,
      );
    }
    if (!this.restoredRequestsQueued) {
      this.restoredRequestsQueued = true;
      const restored: WalletKitTypes.SessionRequest[] = [];
      for (const request of this.deferredRequests.values()) {
        if (restored.length >= MAX_PENDING_REQUESTS) break;
        restored.push(request);
      }
      const pending = this.client.getPendingSessionRequests();
      for (
        let index = 0;
        index < pending.length && restored.length < MAX_PENDING_REQUESTS;
        index += 1
      ) {
        const request = pending[index];
        if (request) restored.push(request);
      }
      this.deferredRequests.clear();
      const validated = restored.flatMap((request) => {
        const metadata = restoredRequestMetadata(request);
        return metadata ? [{ request, ...metadata }] : [];
      });
      const uniqueRestored = [
        ...new Map(validated.map((entry) => [entry.identity, entry])).values(),
      ]
        .sort(
          (left, right) =>
            left.expiresAt - right.expiresAt || left.id - right.id,
        )
        .map((entry) => entry.request);
      uniqueRestored.forEach((request) => this.enqueueRequest(request));
    }
    this.ensureRelayConnected();
    void this.retryPendingSettlements();

    for (const pending of Object.values(
      this.client.getPendingSessionProposals(),
    )) {
      const knownProposal = this.proposals.get(pending.id);
      const event =
        knownProposal ??
        ({
          id: pending.id,
          params: pending,
          verifyContext: {
            verified: { origin: "", validation: "UNKNOWN", verifyUrl: "" },
          },
        } as WalletKitTypes.SessionProposal);
      this.receiveProposal(event);
    }
    this.retryPairingCleanups();
  }

  subscribe(listener: TransportListener) {
    this.listeners.add(listener);
    const sessions = this.sessionViews();
    listener({ type: "sessions-changed", count: sessions.length, sessions });
    return () => {
      this.listeners.delete(listener);
    };
  }

  async pair(candidate: string) {
    const { uri, pairingTopic } = validatePairingUri(candidate);
    this.pruneCancelledPairingTopics();
    if (this.pairingAdmissionFenced || this.pairingCleanupStorageUnavailable) {
      throw new Error("WalletConnect pairing cleanup capacity is exhausted");
    }
    if (this.hasCancelledPendingPairing(pairingTopic)) {
      throw new Error("WalletConnect pairing cleanup is still pending");
    }
    if (
      !this.cancelledPairingTopics.has(pairingTopic) &&
      this.cancelledPairingTopics.size >= MAX_PENDING_PAIRING_CLEANUPS
    ) {
      throw new Error("Too many WalletConnect pairing cleanups are pending");
    }
    if (this.cancelledPendingPairings.size >= MAX_PENDING_PAIRING_CLEANUPS) {
      throw new Error("Too many WalletConnect pairing cleanups are pending");
    }
    const { generation, completion } = this.beginPairing(pairingTopic);
    const operation = { generation, topic: pairingTopic, settled: false };
    this.activePairingOperation = operation;
    const pairing = this.client.pair({ uri });
    void pairing.then(
      () => {
        operation.settled = true;
        if (this.activePairingOperation === operation) {
          this.activePairingOperation = undefined;
        }
        if (this.cancelledPendingPairings.get(generation) !== pairingTopic) {
          return;
        }
        this.cancelledPendingPairings.delete(generation);
        void this.schedulePairingCleanup(pairingTopic).catch(() => undefined);
      },
      () => {
        operation.settled = true;
        if (this.activePairingOperation === operation) {
          this.activePairingOperation = undefined;
        }
        this.cancelledPendingPairings.delete(generation);
      },
    );
    const result = await Promise.race([
      pairing.then(
        () => ({ kind: "paired" as const }),
        (error: unknown) => ({ kind: "failed" as const, error }),
      ),
      completion.then((milestone) => ({
        kind: "lifecycle" as const,
        milestone,
      })),
    ]);
    if (result.kind === "lifecycle") {
      if (result.milestone === "proposal-received") return;
      throw new Error(
        result.milestone === "proposal-timeout"
          ? "WalletConnect pairing timed out"
          : "WalletConnect pairing cancelled",
      );
    }
    if (result.kind === "failed") {
      if (this.activePairingGeneration === generation) {
        this.finishPairing(
          generation,
          "failed",
          pairingFailureCategory(result.error),
        );
      }
      throw result.error;
    }
    if (this.activePairingGeneration !== generation) return;
    this.emitPairing(generation, "awaiting-proposal");
  }

  /** Invalidates a pending relay wait on close, backgrounding, or replacement. */
  cancelPairing(): void {
    const generation = this.activePairingGeneration;
    if (generation === undefined) return;
    const pairingTopic = this.activePairingTopic;
    this.clearPairingTimeout();
    this.activePairingGeneration = undefined;
    this.activePairingTopic = undefined;
    const completion = this.activePairingCompletion;
    this.activePairingCompletion = undefined;
    this.cancelPairingTopic(generation, pairingTopic);
    this.emitPairing(generation, "idle");
    completion?.resolve("idle");
  }

  private beginPairing(pairingTopic: string) {
    this.cancelPairing();
    // A deliberate new scan of the same pairing URI supersedes its previous
    // local fence. The older operation, if still pending, retains its own
    // generation-scoped cleanup obligation above.
    this.cancelledPairingTopics.delete(pairingTopic);
    const generation = ++this.pairingGeneration;
    let resolveCompletion:
      ((milestone: WalletConnectPairingMilestone) => void) | undefined;
    const completion = new Promise<WalletConnectPairingMilestone>((resolve) => {
      resolveCompletion = resolve;
    });
    this.activePairingGeneration = generation;
    this.activePairingTopic = pairingTopic;
    this.activePairingCompletion = {
      generation,
      promise: completion,
      resolve: (milestone) => resolveCompletion?.(milestone),
    };
    this.emitPairing(generation, "pairing");
    this.pairingTimeout = setTimeout(() => {
      if (this.activePairingGeneration !== generation) return;
      this.finishPairing(generation, "proposal-timeout");
    }, this.proposalTimeoutMs);
    return { generation, completion };
  }

  private completePairingWithProposal(pairingTopic: unknown) {
    const generation = this.activePairingGeneration;
    if (generation === undefined || pairingTopic !== this.activePairingTopic) {
      return;
    }
    this.finishPairing(generation, "proposal-received");
  }

  private finishPairing(
    generation: number,
    milestone: Exclude<
      WalletConnectPairingMilestone,
      "idle" | "pairing" | "awaiting-proposal"
    >,
    failure?: WalletConnectPairingFailureCategory,
  ) {
    if (this.activePairingGeneration !== generation) return;
    const pairingTopic = this.activePairingTopic;
    this.clearPairingTimeout();
    this.activePairingGeneration = undefined;
    this.activePairingTopic = undefined;
    const completion = this.activePairingCompletion;
    this.activePairingCompletion = undefined;
    if (milestone === "proposal-timeout") {
      this.cancelPairingTopic(generation, pairingTopic);
    }
    this.emitPairing(generation, milestone, failure);
    completion?.resolve(milestone);
  }

  private receiveProposal(event: WalletKitTypes.SessionProposal) {
    const pairingTopic = event.params.pairingTopic;
    if (
      this.pairingAdmissionFenced ||
      this.pairingCleanupStorageUnavailable ||
      this.pairingCleanupTopics.has(pairingTopic) ||
      (typeof pairingTopic === "string" &&
        this.isCancelledPairingTopic(pairingTopic))
    ) {
      // Do not retain or display a proposal from a pairing the user has
      // already cancelled. Reject asynchronously because event delivery is
      // synchronous and recovery must never wait on a relay round-trip.
      void this.client
        .rejectSession({ id: event.id, reason: getSdkError("USER_REJECTED") })
        .catch(() => undefined);
      return;
    }
    this.proposals.set(event.id, event);
    const grantable = this.currentProposalGrant(event.params);
    this.proposalGrants.set(event.id, grantable);
    this.emit({
      type: "proposal",
      proposal: inspectProposal(event, grantable),
    });
    this.completePairingWithProposal(pairingTopic);
  }

  private cancelPairingTopic(generation: number, pairingTopic: unknown) {
    if (typeof pairingTopic !== "string" || !TOPIC.test(pairingTopic)) return;
    this.fenceCancelledPairingTopic(pairingTopic);
    if (
      this.activePairingOperation?.generation === generation &&
      !this.activePairingOperation.settled
    ) {
      this.cancelledPendingPairings.set(generation, pairingTopic);
    }
    void this.schedulePairingCleanup(pairingTopic).catch(() => undefined);
  }

  private hasCancelledPendingPairing(pairingTopic: string) {
    return [...this.cancelledPendingPairings.values()].some(
      (topic) => topic === pairingTopic,
    );
  }

  private isCancelledPairingTopic(pairingTopic: string) {
    this.pruneCancelledPairingTopics();
    return (
      this.cancelledPairingTopics.has(pairingTopic) ||
      this.hasCancelledPendingPairing(pairingTopic)
    );
  }

  private pruneCancelledPairingTopics() {
    const now = Date.now();
    for (const [topic, expiresAt] of this.cancelledPairingTopics) {
      if (expiresAt <= now) this.cancelledPairingTopics.delete(topic);
    }
    if (this.cancelledPairingTopics.size < MAX_PENDING_PAIRING_CLEANUPS) {
      this.pairingAdmissionFenced = false;
    }
  }

  private fenceCancelledPairingTopic(pairingTopic: string) {
    this.pruneCancelledPairingTopics();
    if (
      !this.cancelledPairingTopics.has(pairingTopic) &&
      this.cancelledPairingTopics.size >= MAX_PENDING_PAIRING_CLEANUPS
    ) {
      this.pairingAdmissionFenced = true;
      return false;
    }
    this.cancelledPairingTopics.set(
      pairingTopic,
      Date.now() + PAIRING_CANCELLATION_FENCE_MS,
    );
    return true;
  }

  private clearPairingTimeout() {
    if (!this.pairingTimeout) return;
    clearTimeout(this.pairingTimeout);
    this.pairingTimeout = undefined;
  }

  private emitPairing(
    generation: number,
    milestone: WalletConnectPairingMilestone,
    failure?: WalletConnectPairingFailureCategory,
  ) {
    this.emit({
      type: "pairing",
      pairing: Object.freeze({ generation, milestone, failure }),
    });
  }

  /** Pause admission synchronously while public account/chain authority reloads. */
  suspendAuthorityAdmission(origin?: unknown): void {
    if (this.authoritySuspended) {
      if (
        this.preservedChainRegistryCommitOrigin !== undefined &&
        this.preservedChainRegistryCommitOrigin !== origin
      ) {
        this.preservedChainRegistryCommitOrigin = undefined;
        void this.rejectAllSafeMethodReviews();
      }
      return;
    }
    const activeCommit = this.activeChainRegistryCommit;
    const preservedReviewId =
      activeCommit !== undefined &&
      origin !== undefined &&
      activeCommit.origin === origin
        ? activeCommit.reviewId
        : undefined;
    this.authoritySuspended = true;
    this.preservedChainRegistryCommitOrigin =
      preservedReviewId !== undefined &&
      origin !== null &&
      typeof origin === "object"
        ? origin
        : undefined;
    this.proposalAuthorityEpoch += 1n;
    this.restoredRequestsQueued = false;
    this.cancelActiveSigning();
    if (preservedReviewId) {
      void this.rejectSafeMethodReviewsExcept(preservedReviewId);
    } else {
      void this.rejectAllSafeMethodReviews();
    }
    this.rejectAllGuardrailWarnings();
    for (const [id, proposal] of this.proposals) {
      this.proposalGrants.set(id, undefined);
      this.emit({
        type: "proposal",
        proposal: inspectProposal(proposal, undefined),
      });
    }
  }

  /** Opaque identity used only by the exact active add-chain persistence call. */
  currentChainRegistryCommitOrigin(): unknown {
    return this.activeChainRegistryCommit?.origin;
  }

  async approveProposal(id: number, expectedAccountId: string) {
    // WalletKit 1.5.6 returns an array at runtime even though its declaration
    // still describes an id-keyed record. Object.values is correct for both
    // representations and avoids treating a JSON-RPC id as an array offset.
    const proposal = Object.values(
      this.client.getPendingSessionProposals(),
    ).find((candidate) => candidate.id === id);
    const displayedProposal = this.proposals.get(id);
    if (!proposal) {
      throw new WalletConnectApprovalFailure("request-expired");
    }
    const account = this.account;
    const displayedGrant = this.proposalGrants.get(id);
    const currentGrant = this.currentProposalGrant(proposal);
    if (
      !account ||
      this.authoritySuspended ||
      displayedProposal?.params !== proposal ||
      account.id !== expectedAccountId ||
      displayedGrant?.accountId !== expectedAccountId ||
      !sameProposalGrant(displayedGrant, currentGrant) ||
      currentGrant?.compatible !== true
    ) {
      throw new WalletConnectApprovalFailure("authority-changed");
    }
    const approvalEpoch = this.proposalAuthorityEpoch;
    const approvalGrant = displayedGrant;
    const approvalSafetyRuntime = this.safetyRuntime;
    const approvalTopicsBefore = new Set(this.activeSessionTopics());

    const namespaces = currentGrant.namespaces;
    const namespaceFingerprint = currentGrant.namespaceFingerprint;
    if (!namespaces || !namespaceFingerprint) {
      throw new WalletConnectApprovalFailure("unsupported-request");
    }
    const approvalDenial = this.createApprovalDenial(
      proposal,
      namespaceFingerprint,
      approvalTopicsBefore,
    );
    if (
      !approvalDenial ||
      !(await this.persistApprovalDenial(approvalDenial))
    ) {
      this.failClosedApprovalDenial(approvalSafetyRuntime);
      throw new WalletConnectApprovalFailure("storage-unavailable");
    }
    // The durable marker is deliberately not active in this process while the exact approval is
    // in flight. A restart fails closed from persisted evidence, while this live approval can
    // still settle and retire that evidence atomically before it exposes a session.
    const approval = Promise.resolve().then(() =>
      this.client.approveSession({ id, namespaces }),
    );
    const timeout = Symbol("walletconnect-approval-timeout");
    let timer: ReturnType<typeof setTimeout> | undefined;
    let approvedSession: SessionTypes.Struct;
    let approvalReturned = false;
    let denialActivated = false;
    const deny = (matchingTopic?: string) => {
      denialActivated = true;
      this.activateApprovalDenial(
        approvalDenial,
        approvalSafetyRuntime,
        matchingTopic,
      );
    };
    try {
      const result = await Promise.race([
        approval,
        new Promise<typeof timeout>((resolve) => {
          timer = setTimeout(() => resolve(timeout), this.approvalTimeoutMs);
        }),
      ]);
      if (result === timeout) {
        this.proposals.delete(id);
        this.proposalGrants.delete(id);
        this.emit({ type: "proposal-closed", id });
        deny();
        void approval
          .then(
            (lateSession) => {
              deny(lateSession.topic);
            },
            () => {
              deny();
            },
          )
          .finally(() => {
            deny();
          })
          .catch(() => undefined);
        throw new WalletConnectApprovalFailure("approval-timeout");
      }
      approvedSession = result;
      approvalReturned = true;
    } catch (error) {
      if (!denialActivated) deny();
      if (error instanceof WalletConnectApprovalFailure) throw error;
      throw approvalRelayFailure(error);
    } finally {
      if (timer) clearTimeout(timer);
      if (!approvalReturned && !denialActivated) deny();
    }
    const approvedTopic = approvedSession.topic;
    const authorityChanged =
      this.proposalAuthorityEpoch !== approvalEpoch ||
      this.proposals.get(id) !== displayedProposal ||
      !sameProposalGrant(this.proposalGrants.get(id), approvalGrant) ||
      !sameProposalGrant(this.currentProposalGrant(proposal), approvalGrant);
    this.proposals.delete(id);
    this.proposalGrants.delete(id);
    this.emit({ type: "proposal-closed", id });
    const activeSession = TOPIC.test(approvedTopic)
      ? this.observedActiveSessions()[approvedTopic]
      : undefined;
    const sessionEstablished = activeSession !== undefined;
    const sessionMatchesApproval =
      sessionEstablished &&
      sessionMatchesApprovedNamespaces(approvedSession, namespaces) &&
      sessionMatchesApprovedNamespaces(activeSession, namespaces) &&
      sessionMatchesCapabilities(
        activeSession,
        account,
        this.canPersonalSign(),
        this.canEip712V3(),
        this.canEip712V4(),
        this.canWalletCalls(),
        this.canSendTransaction(),
        this.canManageChains(),
        this.supportedChains,
        (chain, method) => this.supportsChainMethod(chain, method),
        this.advertisedSafeMethods(),
      );
    if (authorityChanged || !sessionEstablished || !sessionMatchesApproval) {
      deny(approvedTopic);
      throw new WalletConnectApprovalFailure(
        authorityChanged
          ? "authority-changed"
          : sessionEstablished
            ? "session-capabilities-mismatch"
            : "session-not-established",
      );
    }
    if (!(await this.retireApprovalDenial(approvalDenial))) {
      deny(approvedTopic);
      throw new WalletConnectApprovalFailure("storage-unavailable");
    }
    this.emitSessionCount();
  }

  /**
   * Atomically withdraw a mounted provider's admission authority, reject its
   * unsigned reviews, and only then clear journals and disconnect sessions.
   * The mutations before the returned promise are intentionally synchronous.
   */
  withdrawLifecycleAuthority(): Promise<void> {
    const topics = this.activeSessionTopics();
    const runtime = this.safetyRuntime;
    this.proposalAuthorityEpoch += 1n;
    this.accountConfigured = true;
    this.account = undefined;
    this.supportedChains = DEFAULT_SUPPORTED_CHAINS;
    this.signingHandler = undefined;
    this.walletCallHandler = undefined;
    this.transactionHandler = undefined;
    this.chainHandler = undefined;
    this.activityRecorder = undefined;
    this.safetyRuntime = undefined;
    this.cancelActiveSigning();
    this.rejectAllGuardrailWarnings();

    return (async () => {
      // Topics remain unfenced until every protocol-visible rejection has had
      // the opportunity to settle. Fencing earlier makes settlement discard
      // the response while clearing the exact same journal.
      await this.rejectAllSafeMethodReviews(true);
      this.fenceTopics(topics, runtime);
      await this.serializeWithdrawal(() =>
        this.prepareTopicRevocations(topics),
      );
      await Promise.allSettled(
        topics.map((topic) => this.scheduleRemoteDisconnect(topic)),
      );
    })();
  }

  async rejectProposal(id: number) {
    const rejection = this.client.rejectSession({
      id,
      reason: getSdkError("USER_REJECTED"),
    });
    const timeout = Symbol("walletconnect-rejection-timeout");
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await Promise.race([
        rejection,
        new Promise<typeof timeout>((resolve) => {
          timer = setTimeout(() => resolve(timeout), this.approvalTimeoutMs);
        }),
      ]);
      if (result === timeout) {
        // The SDK may still settle after the UI has recovered. Observe that
        // completion so it cannot become an unhandled rejection, but leave
        // the proposal in place until a rejection is confirmed.
        void rejection.catch(() => undefined);
        throw new WalletConnectApprovalFailure("approval-timeout");
      }
    } catch (error) {
      if (error instanceof WalletConnectApprovalFailure) throw error;
      throw approvalRelayFailure(error);
    } finally {
      if (timer) clearTimeout(timer);
    }
    this.proposals.delete(id);
    this.proposalGrants.delete(id);
    this.emit({ type: "proposal-closed", id });
  }

  async disconnectAllSessions() {
    const topics = Object.keys(this.observedActiveSessions());
    const results = await this.disconnectTopics(topics);
    if (results.some((result) => result.status === "rejected")) {
      throw new Error(
        "One or more WalletConnect sessions could not disconnect",
      );
    }
  }

  async disconnectSession(id: string) {
    if (!TOPIC.test(id) || !this.observedActiveSessions()[id]) {
      throw new Error("WalletConnect session is no longer available");
    }
    const results = await this.disconnectTopics([id]);
    if (
      results.length === 0 ||
      results.some((result) => result.status === "rejected")
    ) {
      throw new Error("WalletConnect session could not disconnect");
    }
  }

  /** Policy-scope liveness, independent of any particular RPC method grant. */
  isActiveSessionScope(scope: {
    readonly topic: string;
    readonly account: string;
    readonly chainId: string;
  }): boolean {
    const account = this.account;
    const chain = canonicalSessionChain(scope.chainId);
    const session = this.observedActiveSessions()[scope.topic];
    if (
      !account ||
      !this.accountConfigured ||
      this.authoritySuspended ||
      this.revokedTopics.has(scope.topic) ||
      !TOPIC.test(scope.topic) ||
      account.address.toLowerCase() !== scope.account.toLowerCase() ||
      !chain ||
      !this.supportedChains.includes(chain)
    )
      return false;
    if (
      !session ||
      session.topic !== scope.topic ||
      !Number.isSafeInteger(session.expiry) ||
      session.expiry <= Math.floor(Date.now() / 1_000)
    )
      return false;
    try {
      const grant = createSessionGrant(
        session.topic,
        session.expiry,
        session.namespaces,
      );
      return grant.chainApprovals.some(
        (approval) =>
          approval.chainId === chain &&
          approval.accounts.some(
            (approved) =>
              approved.toLowerCase() ===
              `${chain}:${account.address}`.toLowerCase(),
          ),
      );
    } catch {
      return false;
    }
  }

  /**
   * Narrow live-authority port for `createWalletConnectSafeMethodsService`.
   * Composition closes over this method; it never exposes a provider or raw
   * RPC capability, and re-evaluates topic/account/chain/method on every use.
   */
  reAdmitSafeMethod(
    context: WalletConnectSafeRequestContext,
    options: { readonly signal: AbortSignal },
  ) {
    if (options.signal.aborted) return Promise.resolve(undefined);
    const account = this.account;
    const session = this.observedActiveSessions()[context.topic];
    const current = Math.floor(Date.now() / 1_000);
    if (
      !account ||
      !session ||
      this.authoritySuspended ||
      this.revokedTopics.has(context.topic) ||
      !this.advertisedSafeMethods().includes(context.method) ||
      !Number.isSafeInteger(session.expiry) ||
      session.expiry <= current ||
      !Number.isSafeInteger(context.expiresAt) ||
      context.expiresAt <= current ||
      context.expiresAt > session.expiry
    ) {
      return Promise.resolve(undefined);
    }
    let grant;
    try {
      grant = createSessionGrant(
        session.topic,
        session.expiry,
        session.namespaces,
      );
    } catch {
      return Promise.resolve(undefined);
    }
    const chain = canonicalSessionChain(context.chainId);
    if (
      !chain ||
      !grant.chains.includes(chain) ||
      !grant.methods.includes(context.method) ||
      !grant.chainApprovals.some(
        (approval) =>
          approval.chainId === chain &&
          approval.methods.includes(context.method) &&
          approval.accounts.some(
            (approved) =>
              approved.toLowerCase() ===
              `${chain}:${account.address}`.toLowerCase(),
          ),
      ) ||
      options.signal.aborted
    ) {
      return Promise.resolve(undefined);
    }
    return Promise.resolve(
      Object.freeze({
        // The safe-method authority port requires canonical lowercase.
        account: account.address.toLowerCase(),
        chains: Object.freeze([...grant.chains]),
        methods: Object.freeze([...grant.methods]),
        sessionExpiresAt: grant.expiresAt,
      }),
    );
  }

  /**
   * Fence and durably withdraw the authority of every session for the selected
   * account.  It is the account/vault-removal boundary; callers may proceed
   * only after its successful result, never after `setAccount`'s best-effort
   * asynchronous cleanup.
   */
  async withdrawAllSessionsForCurrentAccount(
    expectedAccountId?: string,
  ): Promise<WalletConnectAuthorityWithdrawal> {
    const accountId = this.account?.id ?? null;
    if (
      expectedAccountId !== undefined &&
      accountId !== null &&
      accountId !== expectedAccountId
    ) {
      throw new Error("WalletConnect account authority changed");
    }
    const topics = this.activeSessionTopics();

    // This synchronous fence prevents an in-flight or queued request from
    // reaching the signer while AsyncStorage is being updated.
    this.proposalAuthorityEpoch += 1n;
    this.fenceTopics(topics);
    this.account = undefined;
    this.signingHandler = undefined;
    this.walletCallHandler = undefined;

    await this.serializeWithdrawal(() => this.prepareTopicRevocations(topics));
    for (const topic of topics) this.scheduleRemoteDisconnect(topic);

    return Object.freeze({
      localAuthorityDenied: true,
      // A blurred route may already have cleared the in-memory account. The
      // caller's durable selected-account identity is still the exact scope of
      // this proof after every active topic has been fenced and tombstoned.
      accountId: expectedAccountId ?? accountId,
      topics: Object.freeze([...topics]),
      remoteDisconnect: topics.length === 0 ? "not-needed" : "scheduled",
    });
  }

  sessionCount() {
    return Object.keys(this.observedActiveSessions()).filter(
      (topic) => !this.revokedTopics.has(topic),
    ).length;
  }

  sessionViews(): readonly WalletConnectSessionView[] {
    return Object.entries(this.observedActiveSessions())
      .filter(([topic]) => !this.revokedTopics.has(topic))
      .map(([topic, session]) => {
        const metadata = session.peer.metadata;
        const permissions = sessionViewPermissions(session.namespaces);
        return Object.freeze({
          id: topic,
          name: safeMetadataText(metadata.name, 120) || "Unknown app",
          url: safeMetadataText(metadata.url, 512),
          ...permissions,
          expiresAt:
            Number.isSafeInteger(session.expiry) && session.expiry > 0
              ? session.expiry
              : null,
        });
      })
      .sort(
        (left, right) =>
          left.name.localeCompare(right.name) ||
          left.id.localeCompare(right.id),
      );
  }

  private emit(event: WalletConnectTransportEvent) {
    this.listeners.forEach((listener) => listener(event));
  }

  private emitSessionCount() {
    const sessions = this.sessionViews();
    this.emit({ type: "sessions-changed", count: sessions.length, sessions });
  }

  private currentProposalGrant(
    proposal: WalletKitTypes.SessionProposal["params"],
  ): WalletConnectProposalGrant | undefined {
    if (this.authoritySuspended) return;
    return createProposalGrant(
      proposal,
      this.account,
      this.canPersonalSign(),
      this.canEip712V3(),
      this.canEip712V4(),
      this.canWalletCalls(),
      this.canSendTransaction(),
      this.canManageChains(),
      this.supportedChains,
      (chain, method) => this.supportsChainMethod(chain, method),
      this.advertisedSafeMethods(),
    );
  }

  /**
   * The only peer metadata projection allowed to leave the transport for an
   * app-level review. It deliberately has no topic or raw metadata fallback.
   */
  private safeRequester(topic: string): WalletConnectSafeRequester | undefined {
    const session = this.observedActiveSessions()[topic];
    if (!session) return;
    const metadata = session.peer.metadata;
    const label = safeMetadataText(metadata.name, 80) || "Unknown app";
    const url = safeMetadataText(metadata.url, 160) || null;
    return Object.freeze({ label, url });
  }

  private exactReviewAuthority(
    topic: string,
    chainId: string,
  ):
    | Readonly<{
        readonly requester: WalletConnectSafeRequester;
        readonly account: Readonly<{
          readonly id: string;
          readonly address: string;
        }>;
        readonly chainId: string;
      }>
    | undefined {
    const account = this.account;
    const requester = this.safeRequester(topic);
    if (
      !account ||
      !requester ||
      this.authoritySuspended ||
      this.revokedTopics.has(topic)
    )
      return;
    return Object.freeze({
      requester,
      account: Object.freeze({ id: account.id, address: account.address }),
      chainId,
    });
  }

  private advertisedSafeMethods(): readonly WalletConnectSafeMethod[] {
    // Construction is all-or-nothing in the application runtime. Keeping this
    // false without it prevents both proposal advertisement and request use.
    const candidate = this.safetyRuntime?.advertisedSafeMethods;
    if (
      !candidate ||
      candidate.length !== WALLETCONNECT_SAFE_METHODS.length ||
      new Set(candidate).size !== candidate.length ||
      !WALLETCONNECT_SAFE_METHODS.every((method) => candidate.includes(method))
    ) {
      return Object.freeze([]);
    }
    return candidate;
  }

  /** External UI must call the explicit approval method with this exact id/fingerprint. */
  pendingSafeMethodReviews(): readonly WalletConnectSafeInteractiveReview[] {
    return Object.freeze(
      [...this.safeReviews.values()]
        .filter((pending) => !pending.settling)
        .map((pending) => pending.review),
    );
  }

  async approveSafeMethodReview(
    reviewId: string,
    fingerprint: string,
  ): Promise<boolean> {
    const pending = this.safeReviews.get(reviewId);
    const runtime = pending?.runtime;
    if (
      !pending ||
      pending.settling ||
      !runtime ||
      (this.activeSafeSettlementReviewId !== undefined &&
        this.activeSafeSettlementReviewId !== reviewId) ||
      (this.authoritySuspended &&
        this.activeChainRegistryCommit?.reviewId !== reviewId)
    )
      return false;
    pending.settling = true;
    this.activeSafeSettlementReviewId = reviewId;
    if (pending.review.kind === "add-chain") {
      if (this.activeChainRegistryCommit) {
        pending.settling = false;
        this.activeSafeSettlementReviewId = undefined;
        return false;
      }
      this.activeChainRegistryCommit = Object.freeze({
        reviewId,
        origin: Object.freeze({}),
      });
    }
    const approval = Promise.resolve().then(() =>
      runtime.approveSafeMethod({ reviewId, fingerprint }),
    );
    const timeout = Symbol("walletconnect-safe-review-timeout");
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const value = await Promise.race([
        approval,
        new Promise<typeof timeout>((resolve) => {
          timer = setTimeout(() => resolve(timeout), this.approvalTimeoutMs);
        }),
      ]);
      if (value === timeout) {
        // The local safe-method operation must not outlive a dismissed native
        // review. Its runtime owns cancellation; do not await it here because
        // a broken cancellation path must never keep the overlay busy.
        void runtime.cancelAll().catch(() => undefined);
        void approval.catch(() => undefined);
        throw new WalletConnectApprovalFailure("approval-timeout");
      }
      if (
        pending.lifecycleRejected ||
        this.revokedTopics.has(pending.identity.topic) ||
        !this.observedActiveSessions()[pending.identity.topic]
      ) {
        if (pending.lifecycleRejected) {
          const recorded = await this.requestJournal.recordTerminal(
            pending.identity,
            formatJsonRpcError(pending.identity.id, {
              code: 4001,
              message: "User rejected the request.",
            }),
          );
          if (recorded.state === "recorded" || recorded.state === "terminal") {
            pending.responseDelivery = this.deliverJournalResponse(
              pending.identity,
            );
          }
        }
        return false;
      }
      const response = formatJsonRpcResult(pending.identity.id, value);
      const recorded = await this.requestJournal.recordTerminal(
        pending.identity,
        response,
      );
      if (recorded.state === "recorded" || recorded.state === "terminal") {
        pending.responseDelivery = this.deliverJournalResponse(
          pending.identity,
        );
        return true;
      }
      return false;
    } catch (error) {
      if (
        this.revokedTopics.has(pending.identity.topic) ||
        !this.observedActiveSessions()[pending.identity.topic]
      ) {
        return false;
      }
      const code = pending.lifecycleRejected
        ? 4001
        : error !== null &&
            typeof error === "object" &&
            (error as { readonly jsonRpcCode?: unknown }).jsonRpcCode === 4100
          ? 4100
          : -32603;
      const recorded = await this.requestJournal.recordTerminal(
        pending.identity,
        formatJsonRpcError(pending.identity.id, {
          code,
          message:
            code === 4001
              ? "User rejected the request."
              : "Safe WalletConnect review could not be completed.",
        }),
      );
      if (recorded.state === "recorded" || recorded.state === "terminal") {
        pending.responseDelivery = this.deliverJournalResponse(
          pending.identity,
        );
      }
      return false;
    } finally {
      if (timer) clearTimeout(timer);
      if (this.activeSafeSettlementReviewId === reviewId) {
        this.activeSafeSettlementReviewId = undefined;
      }
      if (this.activeChainRegistryCommit?.reviewId === reviewId) {
        this.activeChainRegistryCommit = undefined;
        this.preservedChainRegistryCommitOrigin = undefined;
      }
      this.closeSafeMethodReview(reviewId, pending);
    }
  }

  async rejectSafeMethodReview(reviewId: string): Promise<boolean> {
    const pending = this.safeReviews.get(reviewId);
    const runtime = pending?.runtime;
    if (!pending || pending.settling || !runtime) return false;
    pending.settling = true;
    try {
      await runtime.rejectSafeMethod(reviewId);
      if (
        this.revokedTopics.has(pending.identity.topic) ||
        !this.observedActiveSessions()[pending.identity.topic]
      ) {
        return false;
      }
      const recorded = await this.requestJournal.recordTerminal(
        pending.identity,
        formatJsonRpcError(pending.identity.id, {
          code: 4001,
          message: "User rejected the request.",
        }),
      );
      if (recorded.state === "recorded" || recorded.state === "terminal") {
        pending.responseDelivery = this.deliverJournalResponse(
          pending.identity,
        );
        return true;
      }
      return false;
    } catch {
      if (
        this.revokedTopics.has(pending.identity.topic) ||
        !this.observedActiveSessions()[pending.identity.topic]
      ) {
        return false;
      }
      const recorded = await this.requestJournal.recordTerminal(
        pending.identity,
        formatJsonRpcError(pending.identity.id, {
          code: 4001,
          message: "User rejected the request.",
        }),
      );
      if (recorded.state === "recorded" || recorded.state === "terminal") {
        pending.responseDelivery = this.deliverJournalResponse(
          pending.identity,
        );
      }
      return false;
    } finally {
      this.closeSafeMethodReview(reviewId, pending);
    }
  }

  private closeSafeMethodReview(reviewId: string, pending: PendingSafeReview) {
    clearTimeout(pending.expiry);
    pending.markSettled();
    if (this.safeReviews.get(reviewId) === pending) {
      this.safeReviews.delete(reviewId);
      this.emit({ type: "safe-method-review-closed", reviewId });
    }
  }

  /**
   * Lifecycle shutdown is a rejection, never a deferred approval. Each item
   * keeps the runtime which prepared it so a changing current account cannot
   * strand an unsigned local review.
   */
  async rejectAllSafeMethodReviews(waitForDelivery = false): Promise<void> {
    const pending = [...this.safeReviews.values()];
    pending.forEach((review) => {
      review.lifecycleRejected = true;
    });
    await Promise.all(
      [...new Set(pending.map((review) => review.runtime))].map((runtime) =>
        runtime.cancelAll().catch(() => undefined),
      ),
    );
    for (const reviewId of [...this.safeReviews.keys()]) {
      await this.rejectSafeMethodReview(reviewId).catch(() => undefined);
    }
    await Promise.all(pending.map((review) => review.settled));
    if (waitForDelivery) {
      await Promise.all(pending.map((review) => review.responseDelivery));
    }
  }

  private async rejectSafeMethodReviewsExcept(
    preservedReviewId: string,
  ): Promise<void> {
    for (const reviewId of [...this.safeReviews.keys()]) {
      if (reviewId === preservedReviewId) continue;
      await this.rejectSafeMethodReview(reviewId).catch(() => undefined);
    }
  }

  /** Acknowledgement is one-use evidence; admission rechecks its exact fingerprint. */
  approveGuardrailWarning(reviewId: string, fingerprint: string): boolean {
    const pending = this.guardrailReviews.get(reviewId);
    if (!pending || pending.fingerprint !== fingerprint) return false;
    clearTimeout(pending.timer);
    this.guardrailReviews.delete(reviewId);
    this.guardrailAcknowledgements.set(pending.identity, fingerprint);
    pending.resolve(fingerprint);
    this.emit({ type: "guardrail-warning-closed", reviewId });
    return true;
  }

  rejectGuardrailWarning(reviewId: string): boolean {
    const pending = this.guardrailReviews.get(reviewId);
    if (!pending) return false;
    clearTimeout(pending.timer);
    this.guardrailReviews.delete(reviewId);
    pending.reject();
    this.emit({ type: "guardrail-warning-closed", reviewId });
    return true;
  }

  rejectAllGuardrailWarnings(): void {
    for (const reviewId of [...this.guardrailReviews.keys()]) {
      this.rejectGuardrailWarning(reviewId);
    }
  }

  private async admitGuardrail(
    phase: "request-time" | "queued-change" | "immediate-pre-native",
    identity: string,
    scope: {
      readonly topic: string;
      readonly account: string;
      readonly chainId: string;
    },
    intent: DappGuardrailIntent,
    expiresAt: number,
  ) {
    const runtime = this.safetyRuntime;
    if (!runtime) return;
    let acknowledgement = this.guardrailAcknowledgements.get(identity);
    for (;;) {
      const input = Object.freeze({
        scope: Object.freeze({ ...scope }),
        intent,
        ...(acknowledgement !== undefined && {
          acknowledgedFingerprint: acknowledgement,
        }),
      });
      const admission =
        phase === "request-time"
          ? await runtime.checkGuardrail(input)
          : phase === "queued-change"
            ? await runtime.recheckGuardrailAfterQueuedChange(input)
            : await runtime.recheckGuardrailImmediatelyBeforeNative(input);
      if (admission.state === "admitted") return;
      const reviewId = `wc-guardrail-review:${keccak256(
        toUtf8Bytes(`${identity}:${phase}:${admission.review.fingerprint}`),
      ).slice(2)}`;
      acknowledgement = await new Promise<string>((resolve, reject) => {
        const delay = Math.max(0, expiresAt * 1_000 - Date.now());
        const timer = setTimeout(() => {
          this.guardrailReviews.delete(reviewId);
          this.emit({ type: "guardrail-warning-closed", reviewId });
          reject(new WalletConnectGuardrailReviewCancelled());
        }, delay);
        this.guardrailReviews.set(reviewId, {
          identity,
          fingerprint: admission.review.fingerprint,
          timer,
          resolve,
          reject: () => reject(new WalletConnectGuardrailReviewCancelled()),
        });
        Promise.resolve(
          runtime.presentGuardrailWarning({ phase, review: admission }),
        ).then(
          () => {
            if (!this.guardrailReviews.has(reviewId)) return;
            const authority = this.exactReviewAuthority(
              scope.topic,
              scope.chainId,
            );
            if (!authority) {
              const current = this.guardrailReviews.get(reviewId);
              if (!current) return;
              clearTimeout(current.timer);
              this.guardrailReviews.delete(reviewId);
              this.emit({ type: "guardrail-warning-closed", reviewId });
              current.reject();
              return;
            }
            this.emit({
              type: "guardrail-warning",
              reviewId,
              fingerprint: admission.review.fingerprint,
              phase,
              review: admission.review,
              ...authority,
            });
          },
          () => {
            const current = this.guardrailReviews.get(reviewId);
            if (current) {
              clearTimeout(current.timer);
              this.guardrailReviews.delete(reviewId);
              this.emit({ type: "guardrail-warning-closed", reviewId });
              current.reject();
            }
          },
        );
      });
      this.guardrailAcknowledgements.set(identity, acknowledgement);
      // The loop immediately re-reads live session/policy state in this same
      // phase. A changed policy/intent produces fresh evidence and a new ack.
    }
  }

  private enqueueRequest(event: WalletKitTypes.SessionRequest) {
    const target = requestResponseTarget(event);
    if (!target) return;
    const identity = `${target.topic}:${target.id}`;
    if (!this.accountConfigured || this.authoritySuspended) {
      if (
        this.deferredRequests.has(identity) ||
        this.deferredRequests.size < MAX_PENDING_REQUESTS
      ) {
        this.deferredRequests.set(identity, event);
      }
      return;
    }
    if (
      this.queuedReviewRequests.has(identity) ||
      this.activeRequests.has(identity)
    ) {
      return;
    }
    if (
      this.queuedReviewRequests.size + this.activeRequests.size >=
      MAX_PENDING_REQUESTS
    ) {
      void this.respond(
        target.topic,
        unauthorizedResponse(target.id, "Wren is busy with other requests."),
      );
      return;
    }
    const method = readRequestMethod(event);
    if (method !== undefined && REVIEW_QUEUED_METHODS.has(method)) {
      this.queuedReviewRequests.add(identity);
      this.reviewQueue = this.reviewQueue
        .then(() => {
          this.queuedReviewRequests.delete(identity);
          if (!this.accountConfigured || this.authoritySuspended) {
            this.enqueueRequest(event);
            return;
          }
          return this.handleRequest(event);
        })
        .catch(() => undefined);
    } else {
      void this.handleRequest(event);
    }
  }

  private async handleRequest(event: WalletKitTypes.SessionRequest) {
    this.observeTimedOutApprovalSessions();
    const responseTarget = requestResponseTarget(event);
    if (!responseTarget || this.revokedTopics.has(responseTarget.topic)) return;
    const now = Math.floor(Date.now() / 1000);
    const method = readRequestMethod(event);
    const isWalletCall = WALLET_CALL_SESSION_METHODS.some(
      (candidate) => candidate === method,
    );
    const walletCallSnapshotResult = isWalletCall
      ? this.snapshotWalletCallRequest(event, now)
      : undefined;
    if (walletCallSnapshotResult?.outcome === "error") {
      void this.respond(
        responseTarget.topic,
        formatJsonRpcError(responseTarget.id, {
          code: walletCallSnapshotResult.code,
          message: walletCallSnapshotResult.message,
        }),
      );
      return;
    }
    const walletCallSnapshot = walletCallSnapshotResult?.snapshot;
    const safeSnapshot =
      this.safetyRuntime && isWalletConnectSafeMethod(method)
        ? safeRequestJournalSnapshot(event, now)
        : undefined;
    const legacySnapshot =
      isWalletCall || safeSnapshot
        ? undefined
        : requestJournalSnapshot(event, now);
    const snapshot = walletCallSnapshot
      ? Object.freeze({ kind: "wallet-call" as const, ...walletCallSnapshot })
      : safeSnapshot
        ? Object.freeze({ kind: "safe" as const, ...safeSnapshot })
        : legacySnapshot
          ? Object.freeze({ kind: "legacy" as const, ...legacySnapshot })
          : undefined;
    if (!snapshot) {
      void this.respond(
        responseTarget.topic,
        unauthorizedResponse(
          responseTarget.id,
          "Request payload is too large or malformed.",
        ),
      );
      return;
    }
    const { identity } = snapshot;
    const activeIdentity = `${identity.topic}:${identity.id}`;
    if (this.activeRequests.has(activeIdentity)) return;
    this.activeRequests.add(activeIdentity);
    try {
      const claim = await this.requestJournal.claim(identity);
      if (
        claim.state === "settled" ||
        claim.state === "conflict" ||
        claim.state === "capacity"
      ) {
        return;
      }
      if (claim.state === "terminal") {
        void this.deliverJournalResponse(identity);
        return;
      }
      if (claim.state === "unavailable") {
        void this.respond(
          identity.topic,
          unauthorizedResponse(identity.id, "Request state is unavailable."),
        );
        return;
      }
      if (claim.state === "indeterminate") {
        if (
          snapshot.kind === "safe" &&
          [...this.safeReviews.values()].some(
            (pending) =>
              pending.identity.topic === identity.topic &&
              pending.identity.id === identity.id &&
              pending.identity.fingerprint === identity.fingerprint,
          )
        ) {
          return;
        }
        const recorded = await this.requestJournal.recordTerminal(
          identity,
          unauthorizedResponse(
            identity.id,
            "Request review was interrupted before settlement.",
          ),
        );
        if (recorded.state === "recorded" || recorded.state === "terminal") {
          void this.deliverJournalResponse(identity);
        }
        return;
      }

      let resolution:
        | WalletConnectRequestResolution
        | WalletCallTransportResolution
        | QualifiedChainResolution
        | Readonly<{
            readonly outcome: "error";
            readonly code: WalletConnectSafeMethodFailure["jsonRpcCode"];
            readonly message: string;
          }>
        | Readonly<{ readonly outcome: "result"; readonly value: unknown }>
        | undefined;
      if (snapshot.kind === "wallet-call") {
        resolution = await this.resolveWalletCallRequest(
          identity,
          snapshot.request as WalletCallTransportRequest,
        );
      } else if (snapshot.kind === "safe") {
        const runtime = this.safetyRuntime;
        if (!runtime) {
          resolution = qualifiedUnauthorized();
        } else {
          let safeResolution:
            Awaited<ReturnType<typeof runtime.resolveSafeMethod>> | undefined;
          try {
            safeResolution = await runtime.resolveSafeMethod(
              snapshot.context,
              snapshot.params,
            );
          } catch (error) {
            resolution = Object.freeze({
              outcome: "error" as const,
              code:
                error instanceof WalletConnectSafeMethodFailure
                  ? error.jsonRpcCode
                  : -32603,
              message: "This request could not be completed.",
            });
          }
          if (safeResolution?.state === "review-required") {
            const review = safeResolution.review;
            let markSettled: () => void = () => undefined;
            const settled = new Promise<void>((resolve) => {
              markSettled = resolve;
            });
            const expiry = setTimeout(
              () => {
                if (this.safeReviews.get(review.reviewId) === pending) {
                  void this.rejectSafeMethodReview(review.reviewId).catch(
                    () => undefined,
                  );
                }
              },
              Math.max(0, review.expiresAt * 1000 - Date.now()),
            );
            (expiry as unknown as { unref?: () => void }).unref?.();
            const pending: PendingSafeReview = {
              identity,
              review,
              runtime,
              settled,
              markSettled,
              expiry,
              settling: false,
              lifecycleRejected: false,
              responseDelivery: undefined,
            };
            this.safeReviews.set(review.reviewId, pending);
            try {
              await runtime.presentSafeMethodReview({
                context: snapshot.context,
                review,
              });
              if (this.safeReviews.get(review.reviewId) !== pending) return;
              const authority = this.exactReviewAuthority(
                identity.topic,
                snapshot.context.chainId,
              );
              if (!authority) {
                await runtime
                  .rejectSafeMethod(review.reviewId)
                  .catch(() => undefined);
                this.closeSafeMethodReview(review.reviewId, pending);
                return;
              }
              this.emit({
                type: "safe-method-review",
                review,
                ...authority,
              });
              await pending.settled;
              return;
            } catch {
              if (this.safeReviews.get(review.reviewId) !== pending) return;
              await runtime
                .rejectSafeMethod(review.reviewId)
                .catch(() => undefined);
              this.closeSafeMethodReview(review.reviewId, pending);
              resolution = qualifiedUnauthorized();
            }
          } else if (safeResolution) {
            resolution = Object.freeze({
              outcome: "result" as const,
              value: safeResolution.value,
            });
          }
        }
      } else {
        resolution =
          (await this.resolveQualifiedWalletRequest(
            snapshot.request as IncomingSessionRequest,
          )) ??
          (await resolveWalletConnectRequest(
            snapshot.request as IncomingSessionRequest,
            {
              nowSeconds: () => Math.floor(Date.now() / 1_000),
              readRuntime: (topic) => this.readRequestRuntime(topic),
              personalSign: (account, review) =>
                this.runPersonalSign(account, review),
              eip712V3: (account, review) => this.runEip712V3(account, review),
              eip712V4: (account, review) => this.runEip712V4(account, review),
            },
          ));
      }
      if (!resolution) return;
      const response =
        resolution.outcome === "result"
          ? formatJsonRpcResult(identity.id, resolution.value)
          : formatJsonRpcError(identity.id, {
              code: resolution.code,
              message: resolution.message,
            });
      const recorded = await this.requestJournal.recordTerminal(
        identity,
        response,
      );
      if (recorded.state === "recorded") {
        if (snapshot.kind !== "safe") {
          this.recordActivity(
            snapshot.request as IncomingSessionRequest,
            resolution as
              | WalletConnectRequestResolution
              | WalletCallTransportResolution
              | QualifiedChainResolution,
            this.account,
          );
        }
        void this.deliverJournalResponse(identity);
      } else if (recorded.state === "terminal") {
        void this.deliverJournalResponse(identity);
      }
      this.guardrailAcknowledgements.delete(activeIdentity);
    } finally {
      this.activeRequests.delete(activeIdentity);
    }
  }

  private canPersonalSign() {
    return (
      this.account?.type !== "watch" &&
      this.signingHandler?.personalSign !== undefined
    );
  }

  private recordActivity(
    request: IncomingSessionRequest,
    resolution:
      | WalletConnectRequestResolution
      | WalletCallTransportResolution
      | QualifiedChainResolution,
    admittedAccount: Account | undefined,
  ) {
    const recorder = this.activityRecorder;
    const account = admittedAccount;
    const current = this.account;
    if (
      !recorder ||
      !account ||
      !current ||
      current.id !== account.id ||
      current.address.toLowerCase() !== account.address.toLowerCase()
    )
      return;
    const methodClass = ACTIVITY_METHOD_CLASS.get(request.method) ?? "chain";
    const outcome =
      resolution.outcome === "result"
        ? "approved"
        : resolution.code === 4001
          ? "rejected"
          : resolution.code === -32603
            ? "uncertain"
            : "unavailable";
    void recorder({
      methodClass,
      outcome,
      accountId: account.id,
      accountAddress: account.address,
      chainId: request.chainId,
      occurredAtMs: Date.now(),
    }).catch(() => undefined);
  }

  private canEip712V4() {
    return (
      this.account?.type !== "watch" &&
      this.signingHandler?.eip712V4 !== undefined
    );
  }

  private canEip712V3() {
    return (
      this.qualificationBuild &&
      this.account?.type !== "watch" &&
      this.signingHandler?.eip712V3 !== undefined &&
      this.signingHandler.cancelEip712V3 !== undefined &&
      this.safetyRuntime !== undefined
    );
  }

  private canWalletCalls() {
    return (
      this.account?.type !== "watch" &&
      this.walletCallHandler !== undefined &&
      this.supportedChains.some((chainId) =>
        this.walletCallHandler?.supportsChain(chainId),
      )
    );
  }

  private canSendTransaction() {
    return (
      this.account?.type !== "watch" &&
      this.transactionHandler !== undefined &&
      this.supportedChains.some((chainId) =>
        this.transactionHandler?.supportsChain(chainId),
      )
    );
  }

  private supportsChainMethod(chain: string, method: string): boolean {
    if (method === ETH_SEND_TRANSACTION_METHOD) {
      return this.transactionHandler?.supportsChain(chain) === true;
    }
    if (WALLET_CALL_SESSION_METHODS.some((name) => name === method)) {
      return this.walletCallHandler?.supportsChain(chain) === true;
    }
    return true;
  }

  private canManageChains() {
    return this.account?.type !== "watch" && this.chainHandler !== undefined;
  }

  private snapshotWalletCallRequest(
    event: WalletKitTypes.SessionRequest,
    nowSeconds: number,
  ) {
    const envelope = event as unknown as {
      readonly topic?: unknown;
      readonly id?: unknown;
      readonly params?: unknown;
    };
    if (!isRecord(envelope.params) || !isRecord(envelope.params.request)) {
      return Object.freeze({
        outcome: "error" as const,
        code: -32602 as const,
        message: "Invalid wallet-call envelope.",
      });
    }
    const chainId = envelope.params.chainId;
    const request = envelope.params.request;
    const rawExpiry = request.expiryTimestamp;
    if (
      typeof envelope.topic !== "string" ||
      typeof envelope.id !== "number" ||
      typeof chainId !== "string" ||
      typeof request.method !== "string" ||
      typeof rawExpiry !== "number" ||
      !Number.isSafeInteger(rawExpiry)
    ) {
      return Object.freeze({
        outcome: "error" as const,
        code: -32602 as const,
        message: "Invalid wallet-call envelope.",
      });
    }
    const expiresAt = admittedRequestExpiry(rawExpiry, nowSeconds);
    const runtime = this.readWalletCallRuntime(envelope.topic);
    if (!runtime)
      return Object.freeze({
        outcome: "error" as const,
        code: 4100 as const,
        message: "Request authority is unavailable.",
      });
    const handler = this.walletCallHandler;
    if (!handler?.supportsChain(chainId)) {
      return Object.freeze({
        outcome: "error" as const,
        code: 5710 as const,
        message: "This chain is not supported.",
      });
    }
    const input = {
      topic: envelope.topic,
      id: envelope.id,
      chainId,
      method: request.method,
      params: request.params,
      expiresAt,
    };
    const supportsChain = (id: string) => handler.supportsChain(id);
    const bounded = snapshotWalletCallTransportRequestResult(
      input,
      runtime,
      nowSeconds,
      supportsChain,
    );
    if (bounded.outcome !== "snapshot" || expiresAt === rawExpiry)
      return bounded;
    // Keep replay identity tied to the wire deadline, even when a slightly
    // ahead peer clock requires a shorter local execution deadline. The
    // future validation time is used only to reconstruct that fingerprint.
    const wire = snapshotWalletCallTransportRequestResult(
      { ...input, expiresAt: rawExpiry },
      runtime,
      nowSeconds + rawExpiry - expiresAt,
      supportsChain,
    );
    if (wire.outcome !== "snapshot") return wire;
    return Object.freeze({
      outcome: "snapshot" as const,
      snapshot: Object.freeze({
        ...bounded.snapshot,
        identity: Object.freeze({
          ...bounded.snapshot.identity,
          fingerprint: wire.snapshot.identity.fingerprint,
        }),
      }),
    });
  }

  private readWalletCallRuntime(
    topic: string,
  ): WalletCallExecutionRuntime | undefined {
    const session = this.observedActiveSessions()[topic];
    const account = this.account;
    if (
      !session ||
      !account ||
      this.authoritySuspended ||
      account.type === "watch" ||
      this.revokedTopics.has(topic) ||
      !this.canWalletCalls()
    ) {
      return;
    }
    const metadata = session.peer.metadata;
    const label = safeMetadataText(metadata.name, 120).trim() || "Unknown app";
    const url = safeMetadataText(metadata.url, 512).trim();
    return Object.freeze({
      grant: createSessionGrant(
        session.topic,
        session.expiry,
        session.namespaces,
      ),
      account,
      requester: Object.freeze({ label, url: url || null }),
    });
  }

  private async resolveWalletCallRequest(
    identity: WalletConnectRequestIdentity,
    request: WalletCallTransportRequest,
  ) {
    const handler = this.walletCallHandler;
    const authority = this.readWalletCallRuntime(identity.topic);
    if (!handler || !this.canWalletCalls() || !authority) {
      return Object.freeze({
        outcome: "error" as const,
        code: 4100 as const,
        message: "Wallet-call authority is unavailable.",
      });
    }
    let recheckImmediatelyBeforeNative: (() => Promise<void>) | undefined;
    const dependencies: WalletCallTransportDependencies = {
      executeSendCalls: (execution) =>
        handler.executeSendCalls(
          Object.freeze({
            ...execution,
            ...(recheckImmediatelyBeforeNative !== undefined && {
              recheckImmediatelyBeforeNative,
            }),
          }),
          (topic) => this.readWalletCallRuntime(topic),
        ),
      readStatus: (scope, id) => handler.readStatus(scope, id),
      showStatus: (status) => handler.showStatus(status),
    };
    const operation = () =>
      resolveWalletCallTransportRequest(request, dependencies);
    if (request.kind !== "send") return operation();
    const guardrailScope = Object.freeze({
      topic: identity.topic,
      account: authority.account.address,
      chainId: request.intent.chainId,
    });
    let guardrailIntent: DappGuardrailIntent;
    try {
      guardrailIntent = createWalletConnectWalletCallGuardrailIntent({
        calls: request.intent.calls.map((call) => ({
          to: call.to,
          value: call.value,
          data: call.data,
        })),
      });
      await this.admitGuardrail(
        "request-time",
        `${identity.topic}:${identity.id}`,
        guardrailScope,
        guardrailIntent,
        identity.expiresAt,
      );
    } catch {
      return qualifiedUnauthorized();
    }
    const presentBundle = (
      phase?: WalletConnectTransactionFeedback["phase"],
      message?: string,
    ) => {
      this.emit({
        type: "transaction-feedback",
        feedback: phase
          ? Object.freeze({
              accountId: authority.account.id,
              chainId: request.intent.chainId,
              phase,
              ...(message && { message }),
            })
          : undefined,
      });
    };
    presentBundle("preparing");
    let guardrailFailed = false;
    try {
      const resolution = await this.runSigningReview(
        `${identity.topic}:${identity.id}`,
        identity.expiresAt,
        handler,
        async () => {
          try {
            await this.admitGuardrail(
              "queued-change",
              `${identity.topic}:${identity.id}`,
              guardrailScope,
              guardrailIntent,
              identity.expiresAt,
            );
          } catch {
            guardrailFailed = true;
            throw new Error("Wallet-call guardrail admission changed");
          }
          recheckImmediatelyBeforeNative = async () => {
            try {
              await this.admitGuardrail(
                "immediate-pre-native",
                `${identity.topic}:${identity.id}`,
                guardrailScope,
                guardrailIntent,
                identity.expiresAt,
              );
              this.reAdmitQualifiedRequest(
                request.execution,
                authority.account,
              );
            } catch {
              guardrailFailed = true;
              throw new Error("Wallet-call guardrail admission changed");
            }
          };
          if (this.chainHandler) {
            const selection = await this.selectRequestChain(
              request.execution,
              authority.account,
              request.intent.chainId,
            );
            if (selection !== "approved") {
              return selection === "rejected"
                ? qualifiedRejected()
                : qualifiedUnauthorized();
            }
          }
          return operation();
        },
      );
      const finalResolution = guardrailFailed
        ? qualifiedUnauthorized()
        : resolution;
      if (finalResolution.outcome === "result") {
        presentBundle("submitted");
      } else if (finalResolution.code === 4001) {
        presentBundle();
      } else {
        presentBundle("failed", finalResolution.message);
      }
      return finalResolution;
    } catch {
      const failure = guardrailFailed
        ? qualifiedUnauthorized()
        : Object.freeze({
            outcome: "error" as const,
            code: -32603 as const,
            message: "Wallet-call review could not be completed.",
          });
      presentBundle(
        "failed",
        failure.outcome === "error" ? failure.message : undefined,
      );
      return failure;
    }
  }

  private readRequestRuntime(
    topic: string,
  ): WalletConnectRequestRuntime | undefined {
    const session = this.observedActiveSessions()[topic];
    const account = this.account;
    if (
      !session ||
      !account ||
      this.authoritySuspended ||
      this.revokedTopics.has(topic)
    )
      return;
    const metadata = session.peer.metadata;
    return Object.freeze({
      grant: createSessionGrant(
        session.topic,
        session.expiry,
        session.namespaces,
      ),
      account,
      supportedMethods: supportedSessionMethods(
        account,
        this.canPersonalSign(),
        this.canEip712V4(),
        this.canWalletCalls(),
        this.canSendTransaction(),
        this.canManageChains(),
        this.canEip712V3(),
      ),
      requester: Object.freeze({
        label: typeof metadata.name === "string" ? metadata.name : "",
        ...(typeof metadata.url === "string" && { url: metadata.url }),
      }),
    });
  }

  private async selectRequestChain(
    request: IncomingSessionRequest,
    account: Account,
    chainId: string,
  ) {
    const handler = this.chainHandler;
    const requester = this.safeRequester(request.topic);
    if (!handler || !requester) return "unavailable";
    const epoch = this.proposalAuthorityEpoch;
    const assertCurrent = () => {
      if (
        epoch !== this.proposalAuthorityEpoch ||
        this.chainHandler !== handler
      ) {
        throw new Error("WalletConnect network selection authority changed");
      }
      this.reAdmitQualifiedRequest(request, account);
    };
    try {
      assertCurrent();
      const selection = await handler.switchChain({
        chainId,
        requester,
        assertCurrent,
      });
      if (selection === "unchanged") {
        assertCurrent();
        return "approved";
      }
      if (selection === "approved") {
        assertCurrent();
        this.emit({
          type: "signing-network-selected",
          accountId: account.id,
          chainId,
        });
      }
      return selection;
    } catch {
      return "unavailable";
    }
  }

  private reAdmitQualifiedRequest(
    request: IncomingSessionRequest,
    account: Account,
  ) {
    const current = this.readRequestRuntime(request.topic);
    const active = this.activeSigning;
    if (
      !current ||
      !sameSigningAccount(current.account, account) ||
      !this.supportsChainMethod(request.chainId, request.method) ||
      (active?.topic === request.topic &&
        active.requestId === request.id &&
        active.cancelled)
    ) {
      throw new Error("WalletConnect request authority changed");
    }
    admitSessionRequest(
      current.grant,
      request,
      Math.floor(Date.now() / 1_000),
      {
        account: current.account,
        supportedMethods: current.supportedMethods,
      },
    );
  }

  /**
   * Handles only the explicitly qualification-composed write and configured
   * chain methods. All other legacy requests stay in the signing resolver.
   * Admission is repeated before a native review is opened and when it ends.
   */
  private async resolveQualifiedWalletRequest(
    request: IncomingSessionRequest,
  ): Promise<
    | WalletConnectRequestResolution
    | WalletCallTransportResolution
    | QualifiedChainResolution
    | undefined
  > {
    if (
      request.method !== ETH_SEND_TRANSACTION_METHOD &&
      request.method !== WALLET_SWITCH_ETHEREUM_CHAIN_METHOD
    ) {
      return undefined;
    }
    const runtime = this.readRequestRuntime(request.topic);
    if (!runtime || runtime.account.type === "watch") {
      return qualifiedUnauthorized();
    }
    let admitted;
    try {
      admitted = admitSessionRequest(
        runtime.grant,
        request,
        Math.floor(Date.now() / 1_000),
        {
          account: runtime.account,
          supportedMethods: runtime.supportedMethods,
        },
      );
    } catch {
      return qualifiedUnauthorized();
    }
    if (admitted.method === ETH_SEND_TRANSACTION_METHOD) {
      const secretAccount = runtime.account;
      const handler = this.transactionHandler;
      if (!handler || !handler.supportsChain(admitted.chainId)) {
        return qualifiedUnauthorized();
      }
      let operationId: string | undefined;
      let hasSubmissionFeedback = false;
      const present = (
        phase?: WalletConnectTransactionFeedback["phase"],
        message?: string,
      ) => {
        this.emit({
          type: "transaction-feedback",
          feedback: phase
            ? Object.freeze({
                accountId: secretAccount.id,
                chainId: admitted.chainId,
                phase,
                ...(operationId && { operationId }),
                ...(message && { message }),
              })
            : undefined,
        });
      };
      const presentFailure = (
        response:
          | WalletConnectRequestResolution
          | WalletCallTransportResolution
          | QualifiedChainResolution,
      ) => {
        if (!hasSubmissionFeedback && response.outcome === "error") {
          present("failed", response.message);
        }
        return response;
      };
      present("preparing");
      const transaction = parseWalletConnectTransaction(
        admitted.params,
        secretAccount.address,
        admitted.chainId,
      );
      if (!transaction) return presentFailure(qualifiedInvalidTransaction());
      const guardrailScope = Object.freeze({
        topic: admitted.topic,
        account: secretAccount.address,
        chainId: admitted.chainId,
      });
      const chainId = admitted.chainId as Eip155ChainId;
      const approval =
        handler.supportsApprovalEditor && this.safetyRuntime
          ? editableWalletConnectApproval(chainId, transaction)
          : undefined;
      const editApproval = approval !== undefined && approval.amount > 0n;
      let approvalAuthorization: "pending" | "checking" | "authorized" =
        "pending";
      let guardrailIntent: DappGuardrailIntent;
      try {
        guardrailIntent = createWalletConnectTransactionGuardrailIntent(
          {
            ...(transaction.to === null ? {} : { to: transaction.to }),
            value: `0x${transaction.value.toString(16)}`,
            data: transaction.data,
          },
          chainId,
        );
        if (!editApproval)
          await this.admitGuardrail(
            "request-time",
            admitted.identity,
            guardrailScope,
            guardrailIntent,
            admitted.expiresAt,
          );
      } catch {
        return presentFailure(qualifiedUnauthorized());
      }
      let guardrailFailed = false;
      const result = await this.runSigningReview(
        admitted.identity,
        admitted.expiresAt,
        handler,
        async () => {
          try {
            if (!editApproval)
              await this.admitGuardrail(
                "queued-change",
                admitted.identity,
                guardrailScope,
                guardrailIntent,
                admitted.expiresAt,
              );
          } catch {
            guardrailFailed = true;
            throw new Error("WalletConnect guardrail admission changed");
          }
          return handler.executeSendTransaction({
            topic: admitted.topic,
            id: admitted.id,
            chainId: admitted.chainId,
            account: secretAccount,
            transaction,
            expiresAt: admitted.expiresAt,
            ...(editApproval && {
              authorizeApproval: async (amount: bigint) => {
                try {
                  if (
                    !this.safetyRuntime ||
                    approvalAuthorization !== "pending"
                  )
                    throw new Error(
                      "WalletConnect approval editor unavailable",
                    );
                  approvalAuthorization = "checking";
                  const data = walletConnectApprovalData(
                    chainId,
                    transaction,
                    amount,
                  );
                  const selected =
                    createWalletConnectTransactionGuardrailIntent(
                      {
                        ...(transaction.to === null
                          ? {}
                          : { to: transaction.to }),
                        value: "0x0",
                        data,
                      },
                      chainId,
                    );
                  for (const phase of [
                    "request-time",
                    "queued-change",
                  ] as const)
                    await this.admitGuardrail(
                      phase,
                      admitted.identity,
                      guardrailScope,
                      selected,
                      admitted.expiresAt,
                    );
                  this.reAdmitQualifiedRequest(request, secretAccount);
                  guardrailIntent = selected;
                  approvalAuthorization = "authorized";
                  return data;
                } catch {
                  guardrailFailed = true;
                  throw new Error(
                    "WalletConnect approval authorization changed",
                  );
                }
              },
            }),
            onSubmitting: (id) => {
              operationId = id;
              present("submitting");
            },
            ...(this.chainHandler && {
              selectNetwork: () =>
                this.selectRequestChain(
                  request,
                  secretAccount,
                  admitted.chainId,
                ),
            }),
            recheckImmediatelyBeforeNative: async () => {
              try {
                if (
                  editApproval &&
                  (!this.safetyRuntime ||
                    approvalAuthorization !== "authorized")
                )
                  throw new Error(
                    "WalletConnect approval authorization unavailable",
                  );
                await this.admitGuardrail(
                  "immediate-pre-native",
                  admitted.identity,
                  guardrailScope,
                  guardrailIntent,
                  admitted.expiresAt,
                );
                this.reAdmitQualifiedRequest(request, secretAccount);
              } catch {
                guardrailFailed = true;
                throw new Error("WalletConnect guardrail admission changed");
              }
            },
          });
        },
      ).catch(() =>
        Object.freeze({ outcome: "failed" as const, reason: undefined }),
      );
      const submitted =
        result.outcome === "submitted" &&
        /^0x[0-9a-f]{64}$/i.test(result.transactionHash);
      if (submitted) {
        hasSubmissionFeedback = true;
        present("submitted");
      } else if (operationId || result.outcome === "uncertain") {
        hasSubmissionFeedback = true;
        present(
          "uncertain",
          "Check Activity before retrying this transaction.",
        );
      }
      // Re-read and re-admit after native review/submission so an account,
      // session, or capability withdrawal cannot settle a transaction response.
      try {
        if (this.transactionHandler !== handler) {
          return presentFailure(qualifiedUnauthorized());
        }
        this.reAdmitQualifiedRequest(request, secretAccount);
      } catch {
        return presentFailure(qualifiedUnauthorized());
      }
      if (guardrailFailed || result.outcome === "unavailable") {
        return presentFailure(qualifiedUnauthorized());
      }
      if (result.outcome === "select-network") {
        return presentFailure(
          Object.freeze({
            outcome: "error" as const,
            code: 4901 as const,
            message:
              "Select the connected app’s network in Wren and try again.",
          }),
        );
      }
      if (result.outcome === "invalid-transaction") {
        return presentFailure(qualifiedInvalidTransaction());
      }
      if (
        result.outcome === "uncertain" ||
        (result.outcome === "failed" && operationId)
      ) {
        return qualifiedIndeterminate();
      }
      if (result.outcome === "failed") {
        const message =
          result.reason === "pending-nonce-mismatch"
            ? "The network's pending and confirmed transaction counts differ. Check Activity before retrying."
            : result.reason === "preflight"
              ? "Wren could not prepare this transaction with the network's configured RPC."
              : "Wren could not complete this transaction.";
        return presentFailure(
          Object.freeze({
            outcome: "error" as const,
            code: -32603 as const,
            message,
          }),
        );
      }
      if (result.outcome === "expired") {
        present("expired", "The review expired before signing.");
        return qualifiedRejected();
      }
      if (result.outcome === "interrupted") {
        present();
        return qualifiedRejected();
      }
      if (result.outcome !== "submitted") {
        present();
        return qualifiedRejected();
      }
      if (!submitted) {
        return presentFailure(qualifiedUnauthorized());
      }
      return Object.freeze({
        outcome: "result" as const,
        value: result.transactionHash,
      });
    }

    const params = Array.isArray(admitted.params)
      ? admitted.params[0]
      : undefined;
    const quantity = isRecord(params) ? params.chainId : undefined;
    if (
      typeof quantity !== "string" ||
      !/^0x[1-9a-f][0-9a-f]{0,63}$/.test(quantity)
    ) {
      return qualifiedInvalidParams();
    }
    const chainId = canonicalSessionChain(
      "eip155:" + BigInt(quantity).toString(10),
    );
    if (!chainId) return qualifiedInvalidParams();
    const outcome = await this.selectRequestChain(
      request,
      runtime.account,
      chainId,
    );
    if (outcome === "approved") {
      return Object.freeze({ outcome: "result" as const, value: null });
    }
    if (outcome === "rejected") return qualifiedRejected();
    if (outcome === "unknown-chain") return qualifiedUnknownChain();
    return qualifiedUnauthorized();
  }

  private async runPersonalSign(
    account: SecretAccount,
    review: PersonalSignReview,
  ) {
    const handler = this.signingHandler;
    if (!handler || !sameSigningAccount(this.account, account)) {
      throw new Error("Signing capability is unavailable");
    }

    const result = await this.runSigningReview(
      review.identity,
      review.expiresAt,
      handler,
      () => handler.personalSign(account, review),
    );
    this.emitSigningFeedback(account.id, review.chainId, result.outcome);
    return result;
  }

  private emitSigningFeedback(
    accountId: string,
    chainId: string,
    outcome: string,
  ) {
    if (outcome === "signed") {
      this.emit({
        type: "transaction-feedback",
        feedback: Object.freeze({ accountId, chainId, phase: "signed" }),
      });
    } else if (outcome === "expired") {
      this.emit({
        type: "transaction-feedback",
        feedback: Object.freeze({
          accountId,
          chainId,
          phase: "expired",
          message: "The review expired before signing.",
        }),
      });
    } else {
      this.emit({ type: "transaction-feedback", feedback: undefined });
    }
  }

  private async runEip712V4(account: SecretAccount, review: Eip712Review) {
    const handler = this.signingHandler;
    if (!handler?.eip712V4 || !sameSigningAccount(this.account, account)) {
      throw new Error("EIP-712 signing capability is unavailable");
    }
    const separator = review.identity.lastIndexOf(":");
    const topic = review.identity.slice(0, separator);
    if (!TOPIC.test(topic)) {
      throw new Error("EIP-712 WalletConnect identity is unavailable");
    }
    const guardrailScope = Object.freeze({
      topic,
      account: account.address,
      chainId: review.chainId,
    });
    let guardrailIntent: DappGuardrailIntent;
    try {
      guardrailIntent = createWalletConnectEip712GuardrailIntent(
        review,
        Math.floor(Date.now() / 1_000),
      );
      await this.admitGuardrail(
        "request-time",
        review.identity,
        guardrailScope,
        guardrailIntent,
        review.expiresAt,
      );
    } catch {
      throw new Error("EIP-712 guardrail admission is unavailable");
    }
    const result = await this.runSigningReview(
      review.identity,
      review.expiresAt,
      handler,
      async () => {
        try {
          await this.admitGuardrail(
            "queued-change",
            review.identity,
            guardrailScope,
            guardrailIntent,
            review.expiresAt,
          );
          await this.admitGuardrail(
            "immediate-pre-native",
            review.identity,
            guardrailScope,
            guardrailIntent,
            review.expiresAt,
          );
        } catch {
          throw new Error("EIP-712 guardrail admission changed");
        }
        return handler.eip712V4!(account, review);
      },
    );
    this.emitSigningFeedback(account.id, review.chainId, result.outcome);
    return result;
  }

  private async runEip712V3(
    account: SecretAccount,
    review: Eip712V3CompatibilityReview,
  ) {
    const handler = this.signingHandler;
    const sign = handler?.eip712V3;
    const cancel = handler?.cancelEip712V3;
    if (
      !this.canEip712V3() ||
      !handler ||
      !sign ||
      !cancel ||
      !sameSigningAccount(this.account, account)
    ) {
      throw new Error("EIP-712 V3 signing capability is unavailable");
    }
    const separator = review.identity.lastIndexOf(":");
    const topic = review.identity.slice(0, separator);
    if (!TOPIC.test(topic)) {
      throw new Error("EIP-712 V3 WalletConnect identity is unavailable");
    }
    const guardrailScope = Object.freeze({
      topic,
      account: account.address,
      chainId: review.chainId,
    });
    const guardrailIntent: DappGuardrailIntent = Object.freeze({
      targets: Object.freeze([]),
      nativeValue: "0",
      tokenAmounts: Object.freeze([]),
      spenders: Object.freeze([]),
      unverifiable: Object.freeze([
        "targets",
        "native-value",
        "token-amounts",
        "spenders",
      ] as const),
    });
    try {
      await this.admitGuardrail(
        "request-time",
        review.identity,
        guardrailScope,
        guardrailIntent,
        review.expiresAt,
      );
    } catch {
      throw new Error("EIP-712 V3 guardrail admission is unavailable");
    }
    const result = await this.runSigningReview(
      review.identity,
      review.expiresAt,
      { cancel: () => cancel(review.identity), exactCancellation: true },
      async () => {
        try {
          await this.admitGuardrail(
            "queued-change",
            review.identity,
            guardrailScope,
            guardrailIntent,
            review.expiresAt,
          );
          await this.admitGuardrail(
            "immediate-pre-native",
            review.identity,
            guardrailScope,
            guardrailIntent,
            review.expiresAt,
          );
        } catch {
          throw new Error("EIP-712 V3 guardrail admission changed");
        }
        return sign(account, review);
      },
    );
    this.emitSigningFeedback(account.id, review.chainId, result.outcome);
    return result;
  }

  private async runSigningReview<Result>(
    identity: string,
    expiresAt: number,
    handler: Pick<WalletConnectSigningHandler, "cancel"> & {
      readonly exactCancellation?: boolean;
    },
    operation: () => Promise<Result>,
  ): Promise<Result> {
    const delay = Math.max(0, expiresAt * 1_000 - Date.now());
    const separator = identity.lastIndexOf(":");
    const active = {
      identity,
      requestId: Number(identity.slice(separator + 1)),
      topic: identity.slice(0, separator),
      cancel: () => handler.cancel(),
      timer: setTimeout(() => this.cancelActiveSigning(), delay),
      exactCancellation: handler.exactCancellation === true,
      cancelled: false,
    };
    this.activeSigning = active;
    try {
      const result = await operation();
      if (active.cancelled) {
        throw new Error("Signing review was cancelled");
      }
      return result;
    } finally {
      clearTimeout(active.timer);
      if (this.activeSigning?.identity === active.identity) {
        this.activeSigning = undefined;
      }
    }
  }

  private cancelActiveSigning(topic?: string, requestId?: number) {
    const active = this.activeSigning;
    if (
      !active ||
      active.cancelled ||
      (topic && active.topic !== topic) ||
      (requestId !== undefined && active.requestId !== requestId)
    )
      return;
    active.cancelled = true;
    void active.cancel().catch(() => undefined);
  }

  /** Background interruption is narrow: only V3 exposes an exact cancel port. */
  cancelActiveSigningReview() {
    if (this.activeSigning?.exactCancellation) this.cancelActiveSigning();
  }

  /** Kicks WalletConnect's relay socket if it closed while backgrounded. */
  ensureRelayConnected(): void {
    const relayer = this.client.core?.relayer;
    if (
      !relayer ||
      typeof relayer.transportOpen !== "function" ||
      relayer.connected ||
      relayer.connecting ||
      this.relayReconnectInFlight
    ) {
      return;
    }
    const needsRelay =
      Object.keys(this.observedActiveSessions()).length > 0 ||
      this.activePairingGeneration !== undefined ||
      this.proposals.size > 0;
    if (!needsRelay) return;
    this.relayReconnectInFlight = true;
    void relayer
      .transportOpen()
      .then(
        () => {
          void this.retryPendingSettlements();
        },
        () => undefined,
      )
      .finally(() => {
        this.relayReconnectInFlight = false;
      });
  }

  /** Review completion depends on the durable reply. Delivery can settle separately. */
  private deliverJournalResponse(identity: WalletConnectRequestIdentity) {
    return this.settleJournalEntry(identity).then(
      () => undefined,
      () => this.scheduleSettlementRetry(),
    );
  }

  private async settleJournalEntry(identity: WalletConnectRequestIdentity) {
    const lease = await this.requestJournal.beginSettlement(identity);
    if (!lease) return false;
    if (
      this.revokedTopics.has(identity.topic) ||
      !this.observedActiveSessions()[identity.topic]
    ) {
      await lease.settle(false);
      await this.requestJournal.clearTopic(identity.topic);
      return false;
    }
    const delivered = await this.respond(identity.topic, lease.response);
    const recorded = await lease.settle(delivered);
    if (!delivered || !recorded) this.scheduleSettlementRetry();
    return delivered && recorded;
  }

  private scheduleSettlementRetry() {
    if (this.settlementRetryTimer !== undefined) return;
    this.settlementRetryTimer = setTimeout(() => {
      this.settlementRetryTimer = undefined;
      void this.retryPendingSettlements();
    }, SETTLEMENT_RETRY_DELAY_MS);
    const timer = this.settlementRetryTimer as unknown as {
      unref?: () => void;
    };
    timer.unref?.();
  }

  private async retryPendingSettlements() {
    if (!this.accountConfigured) return;
    if (this.settlementRetryRunning) {
      this.scheduleSettlementRetry();
      return;
    }
    this.settlementRetryRunning = true;
    try {
      const pending = await this.requestJournal.listPendingSettlements();
      if (!pending) return;
      for (const identity of pending) {
        if (this.revokedTopics.has(identity.topic)) continue;
        void this.deliverJournalResponse(identity);
      }
    } finally {
      this.settlementRetryRunning = false;
    }
  }

  private async respond(
    topic: string,
    response: JsonRpcResponse | WalletKitJsonRpcResponse,
  ) {
    try {
      await this.client.respondSessionRequest({
        topic,
        response: response as WalletKitJsonRpcResponse,
      });
      return true;
    } catch {
      // Keep the terminal response cached so an SDK redelivery retries only
      // transport settlement and never repeats native review or signing.
      return false;
    }
  }

  private activeSessionTopics() {
    const topics = Object.keys(this.observedActiveSessions()).sort();
    if (topics.some((topic) => !TOPIC.test(topic))) {
      throw new Error("WalletConnect session state is malformed");
    }
    return Object.freeze(topics);
  }

  /** Builds bounded public-only evidence before a relay can create a session. */
  private createApprovalDenial(
    proposal: WalletKitTypes.SessionProposal["params"],
    namespaceFingerprint: `0x${string}`,
    topicsBefore: ReadonlySet<string>,
  ) {
    const now = Math.floor(Date.now() / 1_000);
    const pairingTopic = proposal.pairingTopic;
    if (typeof pairingTopic !== "string" || !TOPIC.test(pairingTopic)) return;
    return Object.freeze({
      pairingTopic,
      namespaceFingerprint,
      expiresAt: now + APPROVAL_DENIAL_LIFETIME_SECONDS,
      topicsBefore: Object.freeze(
        topicsBefore.size <= MAX_APPROVAL_DENIAL_TOPICS
          ? [...topicsBefore].sort()
          : [],
      ),
    });
  }

  /** Activates a prewritten marker only after the exact approval has failed or timed out. */
  private activateApprovalDenial(
    marker: WalletConnectApprovalDenial,
    runtime: WalletConnectSafeGuardrailRuntime | undefined,
    matchingTopic?: string,
  ) {
    this.approvalDenials.set(this.approvalDenialKey(marker), marker);
    this.observeTimedOutApprovalSessions(runtime);
    if (matchingTopic && TOPIC.test(matchingTopic)) {
      void this.disconnectTopics([matchingTopic], runtime);
    }
  }

  private approvalDenialKey(marker: WalletConnectApprovalDenial) {
    return `${marker.pairingTopic}:${marker.namespaceFingerprint}`;
  }

  private async persistApprovalDenial(marker: WalletConnectApprovalDenial) {
    return this.boundApprovalDenialWrite(() =>
      this.approvalDenialStore.record(marker),
    );
  }

  private async retireApprovalDenial(marker: WalletConnectApprovalDenial) {
    return this.boundApprovalDenialWrite(() =>
      this.approvalDenialStore.retire(marker),
    );
  }

  private async boundApprovalDenialWrite(operation: () => Promise<boolean>) {
    const timeout = Symbol("walletconnect-approval-denial-storage-timeout");
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const recorded = await Promise.race([
        operation(),
        new Promise<typeof timeout>((resolve) => {
          timer = setTimeout(
            () => resolve(timeout),
            APPROVAL_DENIAL_PERSIST_TIMEOUT_MS,
          );
        }),
      ]);
      return recorded === true;
    } catch {
      return false;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** Fail closed if durable late-approval evidence cannot be retained. */
  private failClosedApprovalDenial(
    runtime: WalletConnectSafeGuardrailRuntime | undefined,
  ) {
    if (this.approvalDenialStorageUnavailable) return;
    this.approvalDenialStorageUnavailable = true;
    this.authoritySuspended = true;
    this.proposalAuthorityEpoch += 1n;
    this.accountConfigured = true;
    this.account = undefined;
    this.signingHandler = undefined;
    this.walletCallHandler = undefined;
    this.transactionHandler = undefined;
    this.chainHandler = undefined;
    this.activityRecorder = undefined;
    this.safetyRuntime = undefined;
    this.cancelActiveSigning();
    this.rejectAllGuardrailWarnings();
    const proposals = [...this.proposals.keys()];
    this.proposals.clear();
    this.proposalGrants.clear();
    proposals.forEach((id) => this.emit({ type: "proposal-closed", id }));
    const topics = Object.keys(this.client.getActiveSessions()).filter(
      (topic) => TOPIC.test(topic),
    );
    this.fenceTopics(topics, runtime);
    void this.serializeWithdrawal(() => this.prepareTopicRevocations(topics))
      .then(() =>
        Promise.allSettled(
          topics.map((topic) => this.scheduleRemoteDisconnect(topic)),
        ),
      )
      .catch(() => undefined);
  }

  /** Reads active sessions through the failed-approval fence before exposing any of them. */
  private observedActiveSessions() {
    const sessions = this.client.getActiveSessions();
    this.rememberSessionPairings(sessions);
    this.fenceTimedOutApprovalSessions(sessions);
    return sessions;
  }

  private rememberSessionPairings(
    sessions: ReturnType<Client["getActiveSessions"]>,
  ) {
    for (const [topic, session] of Object.entries(sessions)) {
      if (TOPIC.test(topic) && TOPIC.test(session.pairingTopic)) {
        this.sessionPairingTopics.set(topic, session.pairingTopic);
      }
    }
  }

  private observeTimedOutApprovalSessions(
    runtime: WalletConnectSafeGuardrailRuntime | undefined = this.safetyRuntime,
  ) {
    this.fenceTimedOutApprovalSessions(
      this.client.getActiveSessions(),
      runtime,
    );
  }

  private fenceTimedOutApprovalSessions(
    sessions: ReturnType<Client["getActiveSessions"]>,
    runtime: WalletConnectSafeGuardrailRuntime | undefined = this.safetyRuntime,
  ) {
    const now = Math.floor(Date.now() / 1_000);
    for (const [key, marker] of this.approvalDenials) {
      if (marker.expiresAt <= now) this.approvalDenials.delete(key);
    }
    if (this.approvalDenials.size === 0) return;
    const topics: string[] = [];
    for (const [topic, session] of Object.entries(sessions)) {
      if (!TOPIC.test(topic) || this.revokedTopics.has(topic)) continue;
      const pairingTopic = session.pairingTopic;
      if (!TOPIC.test(pairingTopic)) continue;
      if (
        [...this.approvalDenials.values()].some(
          (marker) =>
            marker.pairingTopic === pairingTopic &&
            !marker.topicsBefore.includes(topic),
        )
      ) {
        topics.push(topic);
      }
    }
    if (topics.length > 0) {
      // disconnectTopics fences synchronously before its first await. The caller therefore never
      // receives this late session as usable authority even when relay teardown hangs forever.
      void this.disconnectTopics(topics, runtime);
    }
  }

  private fenceTopics(
    topics: readonly string[],
    runtime: WalletConnectSafeGuardrailRuntime | undefined = this.safetyRuntime,
  ) {
    const denied = new Set(topics);
    topics.forEach((topic) => this.revokedTopics.add(topic));
    this.cancelActiveSigning();
    // Retain the first runtime that fenced a topic. A concurrent account
    // change must not replace its scope deletion port after cancellation has
    // begun, or an old runtime's persisted policy could be left behind.
    const newlyFencedSafetyTopics = topics.filter(
      (topic) => !this.safetyCancellation.has(topic),
    );
    if (runtime && newlyFencedSafetyTopics.length > 0) {
      const cancelled = runtime.cancelForTopics(newlyFencedSafetyTopics).then(
        () => undefined,
        (error) => Promise.reject(error),
      );
      for (const topic of newlyFencedSafetyTopics) {
        this.safetyCancellation.set(topic, cancelled);
        this.safetyRevocations.set(topic, runtime);
      }
      void cancelled.catch(() => undefined);
    }
    // Local authority is already denied above. Retire every matching UI
    // artifact even if composition is changing and no runtime remains.
    for (const [reviewId, pending] of this.safeReviews) {
      if (denied.has(pending.identity.topic)) {
        this.closeSafeMethodReview(reviewId, pending);
      }
    }
    for (const [reviewId, pending] of this.guardrailReviews) {
      const separator = pending.identity.lastIndexOf(":");
      if (denied.has(pending.identity.slice(0, separator))) {
        clearTimeout(pending.timer);
        this.guardrailReviews.delete(reviewId);
        pending.reject();
        this.emit({ type: "guardrail-warning-closed", reviewId });
      }
    }
    for (const identity of this.guardrailAcknowledgements.keys()) {
      const separator = identity.lastIndexOf(":");
      if (denied.has(identity.slice(0, separator))) {
        this.guardrailAcknowledgements.delete(identity);
      }
    }
    for (const identity of this.deferredRequests.keys()) {
      if (denied.has(identity.slice(0, identity.lastIndexOf(":")))) {
        this.deferredRequests.delete(identity);
      }
    }
    this.emitSessionCount();
  }

  private serializeWithdrawal(operation: () => Promise<void>) {
    const next = this.withdrawalTransition.then(operation, operation);
    this.withdrawalTransition = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  /** Complete every local durable step before making any remote SDK call. */
  private async prepareTopicRevocations(topics: readonly string[]) {
    const cancellation = topics.map((topic) =>
      this.safetyCancellation.get(topic),
    );
    await Promise.all(cancellation);
    const runtimes = new Set(
      topics
        .map((topic) => this.safetyRevocations.get(topic))
        .filter(
          (runtime): runtime is WalletConnectSafeGuardrailRuntime =>
            runtime !== undefined,
        ),
    );
    if (runtimes.size > 1) {
      throw new Error("WalletConnect safety revocation state is unavailable");
    }
    const runtime = runtimes.size === 1 ? [...runtimes][0] : undefined;
    if (runtime && topics.length > 0) {
      // The runtime port is required to use one exclusive transaction for both
      // the safe-permission and guardrail scope tables.
      await runtime.deleteForTopics(topics);
    }
    for (const topic of topics) {
      if (!(await this.revocationStore.revoke(topic))) {
        throw new Error("WalletConnect revocation could not be persisted");
      }
    }
    for (const topic of topics) {
      const cleared = await this.requestJournal.clearTopic(topic);
      if (cleared.state !== "cleared") {
        throw new Error("WalletConnect request state could not be cleared");
      }
    }
    for (const topic of topics) {
      this.safetyCancellation.delete(topic);
      this.safetyRevocations.delete(topic);
    }
  }

  private scheduleRemoteDisconnect(topic: string) {
    const inFlight = this.remoteDisconnects.get(topic);
    if (inFlight) return inFlight;
    if (
      this.attemptedRemoteDisconnects.has(topic) &&
      !this.failedRemoteDisconnects.has(topic)
    ) {
      return Promise.resolve();
    }

    this.attemptedRemoteDisconnects.add(topic);
    const disconnect = this.client
      .disconnectSession({
        topic,
        reason: getSdkError("USER_DISCONNECTED"),
      })
      .then(
        () => {
          this.failedRemoteDisconnects.delete(topic);
        },
        (error: unknown) => {
          this.failedRemoteDisconnects.add(topic);
          throw error;
        },
      );
    const tracked = disconnect.finally(() => {
      if (this.remoteDisconnects.get(topic) === tracked) {
        this.remoteDisconnects.delete(topic);
      }
      this.emitSessionCount();
    });
    this.remoteDisconnects.set(topic, tracked);
    // The caller has already received (or will receive) durable local-denial
    // evidence.  A relay failure is retained for a later explicit retry.
    void tracked.catch(() => undefined);
    return tracked;
  }

  private schedulePairingCleanup(pairingTopic: string) {
    const inFlight = this.remotePairingDisconnects.get(pairingTopic);
    if (inFlight) return inFlight;
    const cleanup = (async () => {
      if (!this.pairingCleanupTopics.has(pairingTopic)) {
        this.pairingCleanupTopics.add(pairingTopic);
        if (!(await this.pairingCleanupStore.record(pairingTopic))) {
          this.pairingCleanupStorageUnavailable = true;
          throw new Error(
            "WalletConnect pairing cleanup could not be persisted",
          );
        }
      }
      const stillPresent = () =>
        this.client.core.pairing
          .getPairings()
          .some((pairing) => pairing.topic === pairingTopic);
      try {
        await this.client.core.pairing.disconnect({ topic: pairingTopic });
      } catch (error) {
        // SDK/session-delete cleanup may remove the same pairing first.
        // A remaining or still-pending pairing keeps its durable retry marker.
        if (stillPresent() || this.hasCancelledPendingPairing(pairingTopic))
          throw error;
      }
      if (!(await this.pairingCleanupStore.retire(pairingTopic))) {
        this.pairingCleanupStorageUnavailable = true;
        throw new Error("WalletConnect pairing cleanup could not be retired");
      }
      this.pairingCleanupTopics.delete(pairingTopic);
      this.fenceCancelledPairingTopic(pairingTopic);
    })();
    const tracked = cleanup.finally(() => {
      if (this.remotePairingDisconnects.get(pairingTopic) === tracked) {
        this.remotePairingDisconnects.delete(pairingTopic);
      }
    });
    this.remotePairingDisconnects.set(pairingTopic, tracked);
    return tracked;
  }

  private retryPairingCleanups() {
    for (const pairingTopic of this.pairingCleanupTopics) {
      void this.schedulePairingCleanup(pairingTopic).catch(() => undefined);
    }
  }

  private pairingTopicsForSessions(topics: readonly string[]) {
    const sessions = this.client.getActiveSessions();
    return Object.freeze(
      [
        ...new Set(
          topics.flatMap((topic) => {
            const pairingTopic = sessions[topic]?.pairingTopic;
            return typeof pairingTopic === "string" && TOPIC.test(pairingTopic)
              ? [pairingTopic]
              : [];
          }),
        ),
      ].sort(),
    );
  }

  private pairingTopicsWithoutLiveSessions(
    pairingTopics: readonly string[],
    disconnectedTopics: ReadonlySet<string>,
  ) {
    const sessions = this.client.getActiveSessions();
    return pairingTopics.filter(
      (pairingTopic) =>
        !Object.entries(sessions).some(
          ([topic, session]) =>
            !disconnectedTopics.has(topic) &&
            (!this.attemptedRemoteDisconnects.has(topic) ||
              this.failedRemoteDisconnects.has(topic)) &&
            session.pairingTopic === pairingTopic,
        ) &&
        !Object.values(this.client.getPendingSessionProposals()).some(
          (proposal) => proposal.pairingTopic === pairingTopic,
        ),
    );
  }

  private pairingHasLiveReference(
    pairingTopic: string,
    excludedTopic?: string,
  ) {
    const sessionReference = Object.entries(
      this.client.getActiveSessions(),
    ).some(
      ([topic, session]) =>
        topic !== excludedTopic && session.pairingTopic === pairingTopic,
    );
    if (sessionReference) return true;
    return Object.values(this.client.getPendingSessionProposals()).some(
      (proposal) => proposal.pairingTopic === pairingTopic,
    );
  }

  private async teardownUnusedSessionPairings(
    pairingTopics: readonly string[],
  ) {
    for (const pairingTopic of pairingTopics) {
      // The relay session is gone, but an in-flight proposal on the same Core
      // pairing can still be delivered. Fence it before requesting deletion.
      this.fenceCancelledPairingTopic(pairingTopic);
    }
    return Promise.allSettled(
      pairingTopics.map((pairingTopic) =>
        this.schedulePairingCleanup(pairingTopic),
      ),
    );
  }

  private async disconnectTopics(
    topics: readonly string[],
    runtime: WalletConnectSafeGuardrailRuntime | undefined = this.safetyRuntime,
  ) {
    const uniqueTopics = Object.freeze([...new Set(topics)].sort());
    if (uniqueTopics.some((topic) => !TOPIC.test(topic))) {
      return [
        {
          status: "rejected" as const,
          reason: new Error("WalletConnect session state is malformed"),
        },
      ];
    }
    const pairingTopics = this.pairingTopicsForSessions(uniqueTopics);
    this.fenceTopics(uniqueTopics, runtime);
    try {
      await this.serializeWithdrawal(() =>
        this.prepareTopicRevocations(uniqueTopics),
      );
    } catch (error) {
      return [{ status: "rejected" as const, reason: error }];
    }
    const results = await Promise.allSettled(
      uniqueTopics.map((topic) => this.scheduleRemoteDisconnect(topic)),
    );
    const disconnectedTopics = new Set(
      uniqueTopics.filter((_, index) => results[index]?.status === "fulfilled"),
    );
    const pairingResults = await this.teardownUnusedSessionPairings(
      this.pairingTopicsWithoutLiveSessions(pairingTopics, disconnectedTopics),
    );
    return [...pairingResults, ...results];
  }
}

function sessionViewPermissions(
  namespaces: ReturnType<Client["getActiveSessions"]>[string]["namespaces"],
): Pick<
  WalletConnectSessionView,
  | "accountAddress"
  | "accountAvailability"
  | "chains"
  | "methods"
  | "permissionsAvailable"
> {
  const unavailable = () =>
    Object.freeze({
      accountAddress: null,
      accountAvailability: "not-reported" as const,
      chains: Object.freeze([] as string[]),
      methods: Object.freeze([] as string[]),
      permissionsAvailable: false,
    });
  let namespaceKeys: string[];
  try {
    namespaceKeys = Object.keys(namespaces);
  } catch {
    return unavailable();
  }
  if (namespaceKeys.length > MAX_SESSION_NAMESPACES) return unavailable();

  const chains = new Set<string>();
  const methods = new Set<string>();
  const addresses = new Set<string>();
  let accountCount = 0;
  let chainCount = 0;

  for (const namespace of namespaceKeys) {
    const scopedChain =
      namespace === "eip155" ? undefined : canonicalSessionChain(namespace);
    if (namespace !== "eip155" && !scopedChain) continue;
    const approval = namespaces[namespace] as unknown;
    if (!approval || typeof approval !== "object" || Array.isArray(approval)) {
      return unavailable();
    }
    const record = approval as Record<string, unknown>;
    if (
      !Array.isArray(record.methods) ||
      record.methods.length > MAX_SESSION_METHODS ||
      !Array.isArray(record.accounts)
    ) {
      return unavailable();
    }
    if (
      namespace === "eip155" &&
      record.chains !== undefined &&
      !Array.isArray(record.chains)
    ) {
      return unavailable();
    }

    const localChains = new Set<string>();
    if (scopedChain) localChains.add(scopedChain);
    if (namespace === "eip155") {
      for (const candidate of (record.chains ?? []) as unknown[]) {
        chainCount += 1;
        if (chainCount > MAX_SESSION_CHAINS) return unavailable();
        const chain = canonicalSessionChain(candidate);
        if (chain) localChains.add(chain);
      }
    }

    const localAccounts: {
      readonly chain: string;
      readonly address: string;
    }[] = [];
    for (const candidate of record.accounts) {
      accountCount += 1;
      if (accountCount > MAX_SESSION_ACCOUNTS) return unavailable();
      if (
        typeof candidate !== "string" ||
        candidate.length === 0 ||
        candidate.length > MAX_SESSION_ACCOUNT_LENGTH
      ) {
        continue;
      }
      const separator = candidate.lastIndexOf(":");
      if (separator < 0) continue;
      const chain = canonicalSessionChain(candidate.slice(0, separator));
      if (!chain) continue;
      try {
        localAccounts.push({
          chain,
          address: getAddress(candidate.slice(separator + 1)),
        });
        if (namespace === "eip155") localChains.add(chain);
      } catch {
        // Invalid persisted accounts do not become display authority.
      }
    }

    if (localChains.size === 0) continue;
    for (const chain of localChains) {
      chains.add(chain);
      if (chains.size > MAX_SESSION_CHAINS) return unavailable();
    }
    for (const account of localAccounts) {
      if (localChains.has(account.chain)) addresses.add(account.address);
    }
    for (const method of record.methods) {
      if (
        typeof method !== "string" ||
        method.length === 0 ||
        method.length > MAX_SESSION_METHOD_LENGTH
      ) {
        return unavailable();
      }
      methods.add(method);
      if (methods.size > MAX_SESSION_METHODS) return unavailable();
    }
  }

  return Object.freeze({
    accountAddress:
      addresses.size === 1 ? (addresses.values().next().value ?? null) : null,
    accountAvailability:
      addresses.size === 1
        ? "single"
        : addresses.size > 1
          ? "multiple"
          : "not-reported",
    chains: Object.freeze([...chains].sort()),
    methods: Object.freeze([...methods].sort()),
    permissionsAvailable: true,
  });
}

function canonicalSessionChain(candidate: unknown): string | null {
  if (typeof candidate !== "string") return null;
  const match = EIP155_CHAIN.exec(candidate);
  if (!match?.[1] || match[1].length > 78) return null;
  try {
    if (BigInt(match[1]) > MAX_EIP155_CHAIN_ID) return null;
  } catch {
    return null;
  }
  return candidate;
}

function unauthorizedResponse(id: number, message: string) {
  return formatJsonRpcError(id, { code: 4100, message });
}

/** Keep the local deadline bounded when peer clocks differ by a few seconds. */
function admittedRequestExpiry(raw: unknown, nowSeconds: number): number {
  if (typeof raw !== "number" || !Number.isSafeInteger(raw)) return 0;
  const maximum = nowSeconds + MAX_REQUEST_TTL_SECONDS;
  return raw > maximum && raw <= maximum + REQUEST_CLOCK_SKEW_SECONDS
    ? maximum
    : raw;
}

function requestJournalSnapshot(
  event: WalletKitTypes.SessionRequest,
  nowSeconds: number,
):
  | {
      readonly identity: WalletConnectRequestIdentity;
      readonly request: IncomingSessionRequest;
    }
  | undefined {
  const envelope = event as unknown as {
    readonly topic?: unknown;
    readonly id?: unknown;
    readonly params?: unknown;
  };
  if (!isRecord(envelope.params)) return;
  const chainId = envelope.params.chainId;
  const request = envelope.params.request;
  if (
    typeof envelope.topic !== "string" ||
    !TOPIC.test(envelope.topic) ||
    typeof envelope.id !== "number" ||
    !Number.isSafeInteger(envelope.id) ||
    envelope.id < 0 ||
    typeof chainId !== "string" ||
    chainId.length > 64 ||
    !isRecord(request) ||
    typeof request.method !== "string"
  ) {
    return;
  }
  const { method, params } = request;
  let normalizedParams: unknown;
  if (method === "eth_accounts" || method === "eth_requestAccounts") {
    if (!Array.isArray(params) || params.length !== 0) return;
    normalizedParams = Object.freeze([]);
  } else if (method === PERSONAL_SIGN_METHOD) {
    if (
      !Array.isArray(params) ||
      params.length !== 2 ||
      typeof params[0] !== "string" ||
      typeof params[1] !== "string"
    ) {
      return;
    }
    const message = EVM_ADDRESS_PARAM.test(params[1])
      ? params[0]
      : EVM_ADDRESS_PARAM.test(params[0])
        ? params[1]
        : undefined;
    if (message === undefined) return;
    const maximumCharacters = message.startsWith("0x")
      ? MAX_PERSONAL_SIGN_MESSAGE_BYTES * 2 + 2
      : MAX_PERSONAL_SIGN_MESSAGE_BYTES;
    if (message.length > maximumCharacters) return;
    normalizedParams = Object.freeze([params[0], params[1]]);
  } else if (method === EIP712_V3_METHOD || method === EIP712_V4_METHOD) {
    if (
      !Array.isArray(params) ||
      params.length !== 2 ||
      typeof params[0] !== "string" ||
      !EVM_ADDRESS_PARAM.test(params[0]) ||
      typeof params[1] !== "string" ||
      params[1].length > MAX_EIP712_PAYLOAD_BYTES
    ) {
      return;
    }
    try {
      if (toUtf8Bytes(params[1]).length > MAX_EIP712_PAYLOAD_BYTES) return;
    } catch {
      return;
    }
    normalizedParams = Object.freeze([params[0], params[1]]);
  } else if (
    method === ETH_SEND_TRANSACTION_METHOD ||
    method === WALLET_SWITCH_ETHEREUM_CHAIN_METHOD
  ) {
    const captured = captureQualifiedMethodParams(method, params);
    if (!captured) return;
    normalizedParams = captured;
  } else {
    return;
  }

  const rawExpiry = request.expiryTimestamp;
  if (
    rawExpiry !== undefined &&
    (typeof rawExpiry !== "number" || !Number.isSafeInteger(rawExpiry))
  )
    return;
  const expiresAt =
    typeof rawExpiry === "number" && rawExpiry > nowSeconds
      ? Math.min(rawExpiry, nowSeconds + 15 * 60)
      : nowSeconds + 5 * 60;
  let source: string;
  try {
    source = JSON.stringify([
      chainId,
      method,
      normalizedParams,
      rawExpiry ?? null,
    ]);
  } catch {
    return;
  }
  const identity = Object.freeze({
    topic: envelope.topic,
    id: envelope.id,
    fingerprint: keccak256(toUtf8Bytes(source)),
    expiresAt,
  });
  const incomingRequest: IncomingSessionRequest = Object.freeze({
    topic: identity.topic,
    id: identity.id,
    chainId,
    method,
    params: normalizedParams,
    expiresAt: admittedRequestExpiry(rawExpiry, nowSeconds),
  });
  return Object.freeze({ identity, request: incomingRequest });
}

function isWalletConnectSafeMethod(
  method: unknown,
): method is WalletConnectSafeMethod {
  return (
    typeof method === "string" &&
    WALLETCONNECT_SAFE_METHODS.some((candidate) => candidate === method)
  );
}

function safeRequestJournalSnapshot(
  event: WalletKitTypes.SessionRequest,
  nowSeconds: number,
):
  | Readonly<{
      readonly identity: WalletConnectRequestIdentity;
      readonly context: WalletConnectSafeRequestContext;
      readonly params: unknown;
    }>
  | undefined {
  const envelope = event as unknown as {
    readonly topic?: unknown;
    readonly id?: unknown;
    readonly params?: unknown;
  };
  if (!isRecord(envelope.params) || !isRecord(envelope.params.request)) return;
  const chainId = envelope.params.chainId;
  const request = envelope.params.request;
  const canonicalChainId = canonicalSessionChain(chainId);
  if (
    typeof envelope.topic !== "string" ||
    !TOPIC.test(envelope.topic) ||
    typeof envelope.id !== "number" ||
    !Number.isSafeInteger(envelope.id) ||
    envelope.id < 0 ||
    !canonicalChainId ||
    !isWalletConnectSafeMethod(request.method)
  ) {
    return;
  }
  const rawExpiry = request.expiryTimestamp;
  if (
    rawExpiry !== undefined &&
    (typeof rawExpiry !== "number" || !Number.isSafeInteger(rawExpiry))
  ) {
    return;
  }
  const expiresAt =
    typeof rawExpiry === "number" && rawExpiry > nowSeconds
      ? Math.min(rawExpiry, nowSeconds + 15 * 60)
      : nowSeconds + 5 * 60;
  let serialized: string;
  try {
    // Parsing before copying rejects accessors/prototypes/unknown shape. The
    // JSON clone then prevents a mutable relay object from drifting after its
    // request fingerprint is journaled.
    parseWalletConnectSafeMethod(request.method, request.params);
    serialized = JSON.stringify(request.params);
    if (serialized.length > MAX_SAFE_JOURNAL_BYTES) return;
  } catch {
    return;
  }
  let params: unknown;
  try {
    params = JSON.parse(serialized);
  } catch {
    return;
  }
  let source: string;
  try {
    source = JSON.stringify([
      canonicalChainId,
      request.method,
      params,
      rawExpiry ?? null,
    ]);
  } catch {
    return;
  }
  const identity = Object.freeze({
    topic: envelope.topic,
    id: envelope.id,
    fingerprint: keccak256(toUtf8Bytes(source)),
    expiresAt,
  });
  return Object.freeze({
    identity,
    context: Object.freeze({
      topic: identity.topic,
      requestId: identity.id,
      chainId: canonicalChainId,
      method: request.method,
      expiresAt: admittedRequestExpiry(rawExpiry, nowSeconds),
    }),
    params,
  });
}

function captureQualifiedMethodParams(
  method: string,
  candidate: unknown,
): readonly unknown[] | undefined {
  if (
    !Array.isArray(candidate) ||
    Object.getPrototypeOf(candidate) !== Array.prototype ||
    candidate.length !== 1 ||
    Reflect.ownKeys(candidate).length !== 2
  ) {
    return;
  }
  const item = Object.getOwnPropertyDescriptor(candidate, "0")?.value;
  if (!item || typeof item !== "object" || Array.isArray(item)) return;
  const allowed =
    method === ETH_SEND_TRANSACTION_METHOD
      ? WALLETCONNECT_TRANSACTION_FIELDS
      : new Set(["chainId"]);
  const prototype = Object.getPrototypeOf(item);
  const keys = Reflect.ownKeys(item);
  if (
    (prototype !== Object.prototype && prototype !== null) ||
    keys.length === 0 ||
    keys.length > allowed.size ||
    keys.some((key) => typeof key !== "string" || !allowed.has(key))
  ) {
    return;
  }
  const snapshot = Object.create(null) as Record<string, unknown>;
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(item, key);
    if (!descriptor?.enumerable || !("value" in descriptor)) return;
    const value = descriptor.value as unknown;
    if (key === "to" && value === null) {
      snapshot[key] = null;
    } else if (key === "accessList") {
      if (
        !Array.isArray(value) ||
        Object.getPrototypeOf(value) !== Array.prototype ||
        value.length !== 0 ||
        Reflect.ownKeys(value).length !== 1
      ) {
        return;
      }
      snapshot[key] = Object.freeze([]);
    } else if (
      typeof value === "string" &&
      value.length <=
        (key === "data" || key === "input"
          ? MAX_CONTRACT_CALL_DATA_BYTES * 2 + 2
          : 66)
    ) {
      snapshot[key as string] = value;
    } else if (
      method === ETH_SEND_TRANSACTION_METHOD &&
      WALLETCONNECT_TRANSACTION_QUANTITIES.has(key as string) &&
      typeof value === "number" &&
      Number.isSafeInteger(value) &&
      value >= 0
    ) {
      snapshot[key as string] = value;
    } else {
      return;
    }
  }
  return Object.freeze([Object.freeze(snapshot)]);
}

function readRequestMethod(
  event: WalletKitTypes.SessionRequest,
): string | undefined {
  const params = (event as unknown as { readonly params?: unknown }).params;
  if (!isRecord(params) || !isRecord(params.request)) return;
  return typeof params.request.method === "string"
    ? params.request.method
    : undefined;
}

function requestResponseTarget(
  event: WalletKitTypes.SessionRequest,
): { readonly topic: string; readonly id: number } | undefined {
  const envelope = event as unknown as {
    readonly topic?: unknown;
    readonly id?: unknown;
  };
  if (
    typeof envelope.topic !== "string" ||
    !TOPIC.test(envelope.topic) ||
    typeof envelope.id !== "number" ||
    !Number.isSafeInteger(envelope.id) ||
    envelope.id < 0
  ) {
    return;
  }
  return { topic: envelope.topic, id: envelope.id };
}

function restoredRequestMetadata(event: WalletKitTypes.SessionRequest):
  | {
      readonly identity: string;
      readonly expiresAt: number;
      readonly id: number;
    }
  | undefined {
  const envelope = event as unknown as {
    readonly topic?: unknown;
    readonly id?: unknown;
    readonly params?: unknown;
  };
  if (
    typeof envelope.topic !== "string" ||
    !TOPIC.test(envelope.topic) ||
    typeof envelope.id !== "number" ||
    !Number.isSafeInteger(envelope.id) ||
    envelope.id < 0 ||
    !isRecord(envelope.params) ||
    !isRecord(envelope.params.request)
  ) {
    return;
  }
  const expiry = envelope.params.request.expiryTimestamp;
  if (
    expiry !== undefined &&
    (typeof expiry !== "number" || !Number.isSafeInteger(expiry))
  ) {
    return;
  }
  return {
    identity: `${envelope.topic}:${envelope.id}`,
    expiresAt: typeof expiry === "number" ? expiry : 0,
    id: envelope.id,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function qualifiedInvalidTransaction(): QualifiedChainResolution {
  return Object.freeze({
    outcome: "error",
    code: -32602,
    message: "The app sent a transaction Wren cannot read or review.",
  });
}

function qualifiedUnauthorized(): WalletConnectRequestResolution {
  return Object.freeze({
    outcome: "error" as const,
    code: 4100 as const,
    message: "Request is not authorized by this Wren session.",
  });
}

function qualifiedRejected(): WalletConnectRequestResolution {
  return Object.freeze({
    outcome: "error" as const,
    code: 4001 as const,
    message: "User rejected the request.",
  });
}

function qualifiedIndeterminate(): WalletCallTransportResolution {
  return Object.freeze({
    outcome: "error" as const,
    code: -32603 as const,
    message:
      "Transaction outcome is not yet known. Check Activity before retrying.",
  });
}

function qualifiedUnknownChain(): QualifiedChainResolution {
  return Object.freeze({
    outcome: "error" as const,
    code: 4902 as const,
    message:
      "This network is not configured in Wren. Add it in Networks first.",
  });
}

function qualifiedInvalidParams(): QualifiedChainResolution {
  return Object.freeze({
    outcome: "error" as const,
    code: -32602 as const,
    message: "Invalid chain request parameters.",
  });
}

function sameStringSet(
  left: readonly string[] | undefined,
  right: readonly string[] | undefined,
) {
  const normalizedLeft = left ?? [];
  const normalizedRight = right ?? [];
  if (normalizedLeft.length !== normalizedRight.length) return false;
  const expected = new Set(normalizedRight);
  return (
    expected.size === normalizedRight.length &&
    new Set(normalizedLeft).size === normalizedLeft.length &&
    normalizedLeft.every((value) => expected.has(value))
  );
}

/** A returned session must be exactly the namespace set Wren approved. */
function sessionMatchesApprovedNamespaces(
  session: Pick<SessionTypes.Struct, "namespaces">,
  approved: ReturnType<typeof buildApprovedNamespaces>,
) {
  const expectedKeys = Object.keys(approved).sort();
  const actualKeys = Object.keys(session.namespaces).sort();
  if (!sameStringSet(actualKeys, expectedKeys)) return false;
  return expectedKeys.every((namespace) => {
    const expected = approved[namespace];
    const actual = session.namespaces[namespace];
    return (
      expected !== undefined &&
      actual !== undefined &&
      sameStringSet(actual.accounts, expected.accounts) &&
      sameStringSet(actual.chains, expected.chains) &&
      sameStringSet(actual.events, expected.events) &&
      sameStringSet(actual.methods, expected.methods)
    );
  });
}

function sessionMatchesCapabilities(
  session: ReturnType<Client["getActiveSessions"]>[string],
  account: Account,
  canPersonalSign: boolean,
  canEip712V3: boolean,
  canEip712V4: boolean,
  canWalletCalls: boolean,
  canSendTransaction: boolean,
  canManageChains: boolean,
  supportedChains: readonly string[],
  supportsMethod: ChainMethodCheck,
  safeMethods: readonly WalletConnectSafeMethod[] = [],
) {
  if (
    !Number.isSafeInteger(session.expiry) ||
    session.expiry <= Date.now() / 1_000 ||
    !sessionViewPermissions(session.namespaces).permissionsAvailable
  ) {
    return false;
  }
  const allowedMethods = new Set<string>([
    ...supportedSessionMethods(
      account,
      canPersonalSign,
      canEip712V4,
      canWalletCalls,
      canSendTransaction,
      canManageChains,
      canEip712V3,
    ),
    ...safeMethods,
  ]);
  const expectedAddress = account.address.toLowerCase();
  let accountCount = 0;

  for (const [namespace, approval] of Object.entries(session.namespaces)) {
    if (namespace !== "eip155" && !EIP155_NAMESPACE.test(namespace)) {
      return false;
    }
    const scopedChain = namespace === "eip155" ? undefined : namespace;
    if (scopedChain && !supportedChains.includes(scopedChain)) return false;
    if (
      approval.chains?.some(
        (chain) =>
          !supportedChains.includes(chain) ||
          (scopedChain !== undefined && scopedChain !== chain),
      ) ||
      approval.methods.some(
        (method) => typeof method !== "string" || !allowedMethods.has(method),
      ) ||
      approval.events.some((event) => !SUPPORTED_EVENTS.includes(event))
    ) {
      return false;
    }
    for (const approvedAccount of approval.accounts) {
      const separator = approvedAccount.lastIndexOf(":");
      const chain = approvedAccount.slice(0, separator);
      const address = approvedAccount.slice(separator + 1).toLowerCase();
      if (
        !supportedChains.includes(chain) ||
        (scopedChain !== undefined && chain !== scopedChain) ||
        address !== expectedAddress
      ) {
        return false;
      }
      accountCount += 1;
    }
  }

  return (
    accountCount > 0 &&
    createSessionGrant(
      session.topic,
      session.expiry,
      session.namespaces,
    ).chainApprovals.every(({ chainId, methods }) =>
      methods.every((method) => supportsMethod(chainId, method)),
    )
  );
}

function sameSigningAccount(
  left: Account | undefined,
  right: Account | undefined,
) {
  if (!left || !right) return left === right;
  if (
    left.id !== right.id ||
    left.type !== right.type ||
    left.address !== right.address
  ) {
    return false;
  }
  if (left.type === "watch" || right.type === "watch") {
    return left.type === right.type;
  }
  return (
    left.vaultId === right.vaultId &&
    left.derivationPath === right.derivationPath
  );
}

const sharedTransports = new Map<string, Promise<WalletConnectTransport>>();

export function getWalletConnectTransport(
  projectId: string,
  qualificationBuild = false,
) {
  const key = `${qualificationBuild ? "qualification" : "distribution"}:${projectId}`;
  let transport = sharedTransports.get(key);
  if (!transport) {
    transport = WalletConnectTransport.create(projectId, qualificationBuild);
    sharedTransports.set(key, transport);
    // Keep successful concurrent initialization single-flight, but never pin a
    // rejected promise: Retry must make a fresh SDK/Core initialization.
    void transport.catch(() => {
      if (sharedTransports.get(key) === transport) {
        sharedTransports.delete(key);
      }
    });
  }
  return transport;
}
