import type { Account } from "./account";

const SESSION_TOPIC = /^[0-9a-f]{64}$/;
const EIP155_CHAIN = /^eip155:([1-9][0-9]*)$/;
const EIP155_ACCOUNT = /^eip155:([1-9][0-9]*):(0x[0-9a-f]{40})$/i;
const MAX_SESSION_REQUEST_TTL_SECONDS = 15 * 60;

export const WATCH_ONLY_MILESTONE_METHODS = Object.freeze([
  "eth_accounts",
  "eth_requestAccounts",
] as const);

export type WatchOnlyMilestoneMethod =
  (typeof WATCH_ONLY_MILESTONE_METHODS)[number];

export const PERSONAL_SIGN_METHOD = "personal_sign" as const;
export const EIP712_V3_METHOD = "eth_signTypedData_v3" as const;
export const EIP712_V4_METHOD = "eth_signTypedData_v4" as const;
/**
 * This is intentionally distinct from wallet_sendCalls. A dapp receives a
 * normal single-transaction response only after the same native review,
 * durable outbox and submission boundary used by Wren's Send route.
 */
export const ETH_SEND_TRANSACTION_METHOD = "eth_sendTransaction" as const;
export const WALLETCONNECT_TRANSACTION_FIELDS: readonly string[] =
  Object.freeze([
    "from",
    "to",
    "value",
    "data",
    "gas",
    "chainId",
    "maxFeePerGas",
    "maxPriorityFeePerGas",
  ]);
export const WALLET_SWITCH_ETHEREUM_CHAIN_METHOD =
  "wallet_switchEthereumChain" as const;
export const WALLET_SEND_CALLS_METHOD = "wallet_sendCalls" as const;
export const WALLET_GET_CALLS_STATUS_METHOD = "wallet_getCallsStatus" as const;
export const WALLET_SHOW_CALLS_STATUS_METHOD =
  "wallet_showCallsStatus" as const;
export const WALLET_GET_CAPABILITIES_METHOD = "wallet_getCapabilities" as const;
export const WALLET_CALL_SESSION_METHODS = Object.freeze([
  WALLET_SEND_CALLS_METHOD,
  WALLET_GET_CALLS_STATUS_METHOD,
  WALLET_SHOW_CALLS_STATUS_METHOD,
  WALLET_GET_CAPABILITIES_METHOD,
] as const);
export type WalletCallSessionMethod =
  (typeof WALLET_CALL_SESSION_METHODS)[number];
export type SupportedSessionMethod =
  | WatchOnlyMilestoneMethod
  | typeof PERSONAL_SIGN_METHOD
  | typeof EIP712_V3_METHOD
  | typeof EIP712_V4_METHOD
  | typeof ETH_SEND_TRANSACTION_METHOD
  | typeof WALLET_SWITCH_ETHEREUM_CHAIN_METHOD
  | WalletCallSessionMethod;

export interface SessionAdmissionContext {
  readonly account: Account;
  readonly supportedMethods: readonly SupportedSessionMethod[];
}

export interface SessionGrant {
  readonly topic: string;
  readonly expiresAt: number;
  readonly chains: readonly string[];
  readonly accounts: readonly string[];
  readonly methods: readonly string[];
  readonly chainApprovals: readonly SessionChainApproval[];
}

export interface SessionChainApproval {
  readonly chainId: string;
  readonly accounts: readonly string[];
  readonly methods: readonly string[];
}

export interface GrantedNamespace {
  readonly chains?: readonly string[];
  readonly accounts: readonly string[];
  readonly methods: readonly string[];
}

export interface IncomingSessionRequest {
  readonly topic: string;
  readonly id: number;
  readonly chainId: string;
  readonly method: string;
  readonly params: unknown;
  readonly expiresAt: number;
}

export interface AdmittedSessionRequest {
  readonly identity: string;
  readonly topic: string;
  readonly id: number;
  readonly chainId: string;
  readonly account: string;
  readonly method: SupportedSessionMethod;
  readonly params: unknown;
  readonly expiresAt: number;
}

export type AdmissionFailureCode =
  | "invalid-session"
  | "session-expired"
  | "invalid-request"
  | "request-expired"
  | "chain-not-approved"
  | "method-not-approved"
  | "method-unsupported"
  | "account-not-approved";

export class SessionAdmissionError extends Error {
  constructor(readonly code: AdmissionFailureCode) {
    super(code);
    this.name = "SessionAdmissionError";
  }
}

function fail(code: AdmissionFailureCode): never {
  throw new SessionAdmissionError(code);
}

function parseChainId(value: string) {
  const match = value.match(EIP155_CHAIN);
  if (!match?.[1]) return;

  const decimal = BigInt(match[1]);
  if (decimal > (1n << 256n) - 1n) return;
  return decimal.toString(10);
}

function approvedAccount(
  grant: SessionGrant,
  chainId: string,
  selectedAddress: string,
) {
  const expectedChain = parseChainId(chainId);
  if (!expectedChain) return;
  if (!/^0x[0-9a-f]{40}$/i.test(selectedAddress)) return;
  const expectedAddress = selectedAddress.toLowerCase();

  for (const account of grant.accounts) {
    const match = account.match(EIP155_ACCOUNT);
    if (
      match?.[1] === expectedChain &&
      match[2]?.toLowerCase() === expectedAddress
    ) {
      return expectedAddress;
    }
  }

  return undefined;
}

function isSupportedMethod(
  method: string,
  supportedMethods: readonly SupportedSessionMethod[],
): method is SupportedSessionMethod {
  return supportedMethods.some((candidate) => candidate === method);
}

export function supportedSessionMethods(
  account: Account,
  canPersonalSign: boolean,
  canEip712V4 = false,
  canWalletCalls = false,
  canSendTransaction = false,
  canManageChains = false,
  canEip712V3 = false,
): readonly SupportedSessionMethod[] {
  return Object.freeze([
    ...WATCH_ONLY_MILESTONE_METHODS,
    ...(canPersonalSign && account.type !== "watch"
      ? [PERSONAL_SIGN_METHOD]
      : []),
    ...(canEip712V3 && account.type !== "watch" ? [EIP712_V3_METHOD] : []),
    ...(canEip712V4 && account.type !== "watch" ? [EIP712_V4_METHOD] : []),
    ...(canSendTransaction && account.type !== "watch"
      ? [ETH_SEND_TRANSACTION_METHOD]
      : []),
    ...(canManageChains && account.type !== "watch"
      ? [WALLET_SWITCH_ETHEREUM_CHAIN_METHOD]
      : []),
    ...(canWalletCalls && account.type !== "watch"
      ? WALLET_CALL_SESSION_METHODS
      : []),
  ]);
}

export function createSessionGrant(
  topic: string,
  expiresAt: number,
  namespaces: Readonly<Record<string, GrantedNamespace>>,
): SessionGrant {
  const approvals = new Map<
    string,
    { accounts: Set<string>; methods: Set<string> }
  >();

  for (const [namespace, value] of Object.entries(namespaces)) {
    const scopedChain = namespace === "eip155" ? undefined : namespace;
    if (scopedChain !== undefined && !parseChainId(scopedChain)) continue;

    const chains = new Set<string>();
    if (scopedChain) chains.add(scopedChain);
    if (namespace === "eip155") {
      value.chains?.forEach((chain) => {
        if (parseChainId(chain)) chains.add(chain);
      });
      value.accounts.forEach((account) => {
        const match = account.match(EIP155_ACCOUNT);
        if (match?.[1]) chains.add(`eip155:${BigInt(match[1]).toString(10)}`);
      });
    }

    for (const chainId of chains) {
      const approval = approvals.get(chainId) ?? {
        accounts: new Set<string>(),
        methods: new Set<string>(),
      };
      value.methods.forEach((method) => approval.methods.add(method));
      value.accounts.forEach((account) => {
        const match = account.match(EIP155_ACCOUNT);
        if (
          match?.[1] &&
          `eip155:${BigInt(match[1]).toString(10)}` === chainId
        ) {
          approval.accounts.add(account);
        }
      });
      approvals.set(chainId, approval);
    }
  }

  const chainApprovals = [...approvals]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([chainId, approval]) =>
      Object.freeze({
        chainId,
        accounts: Object.freeze([...approval.accounts].sort()),
        methods: Object.freeze([...approval.methods].sort()),
      }),
    );
  const accounts = [
    ...new Set(chainApprovals.flatMap((entry) => entry.accounts)),
  ];
  const methods = [
    ...new Set(chainApprovals.flatMap((entry) => entry.methods)),
  ];

  return Object.freeze({
    topic,
    expiresAt,
    chains: Object.freeze(chainApprovals.map((entry) => entry.chainId)),
    accounts: Object.freeze(accounts),
    methods: Object.freeze(methods),
    chainApprovals: Object.freeze(chainApprovals),
  });
}

export function admitSessionRequest(
  grant: SessionGrant,
  request: IncomingSessionRequest,
  nowSeconds: number,
  context: SessionAdmissionContext,
): AdmittedSessionRequest {
  if (!SESSION_TOPIC.test(grant.topic) || request.topic !== grant.topic)
    fail("invalid-session");
  if (!Number.isSafeInteger(grant.expiresAt) || grant.expiresAt <= nowSeconds)
    fail("session-expired");
  if (!Number.isSafeInteger(request.id) || request.id < 0)
    fail("invalid-request");
  if (!Number.isSafeInteger(request.expiresAt)) fail("invalid-request");
  if (
    request.expiresAt <= nowSeconds ||
    request.expiresAt > grant.expiresAt ||
    request.expiresAt - nowSeconds > MAX_SESSION_REQUEST_TTL_SECONDS
  )
    fail("request-expired");
  if (
    !parseChainId(request.chainId) ||
    !grant.chains.includes(request.chainId)
  ) {
    fail("chain-not-approved");
  }
  const chainApproval = grant.chainApprovals.find(
    (approval) => approval.chainId === request.chainId,
  );
  if (!chainApproval?.methods.includes(request.method))
    fail("method-not-approved");
  if (!isSupportedMethod(request.method, context.supportedMethods))
    fail("method-unsupported");

  const account = approvedAccount(
    { ...grant, accounts: chainApproval.accounts },
    request.chainId,
    context.account.address,
  );
  if (!account) fail("account-not-approved");

  return Object.freeze({
    identity: `${request.topic}:${request.id}`,
    topic: request.topic,
    id: request.id,
    chainId: request.chainId,
    account,
    method: request.method,
    params: request.params,
    expiresAt: request.expiresAt,
  });
}
