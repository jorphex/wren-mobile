const SESSION_TOPIC = /^[0-9a-f]{64}$/;
const EIP155_CHAIN = /^eip155:([1-9][0-9]*)$/;
const EIP155_ACCOUNT = /^eip155:([1-9][0-9]*):(0x[0-9a-f]{40})$/i;

export const WATCH_ONLY_MILESTONE_METHODS = Object.freeze([
  "personal_sign",
  "eth_signTypedData_v4",
  "eth_sendTransaction",
] as const);

export type WatchOnlyMilestoneMethod =
  (typeof WATCH_ONLY_MILESTONE_METHODS)[number];

export interface SessionGrant {
  readonly topic: string;
  readonly expiresAt: number;
  readonly chains: readonly string[];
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
  readonly method: WatchOnlyMilestoneMethod;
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

function approvedAccount(grant: SessionGrant, chainId: string) {
  const expectedChain = parseChainId(chainId);
  if (!expectedChain) return;

  for (const account of grant.accounts) {
    const match = account.match(EIP155_ACCOUNT);
    if (match?.[1] === expectedChain && match[2]) return match[2].toLowerCase();
  }

  return undefined;
}

function isSupportedMethod(method: string): method is WatchOnlyMilestoneMethod {
  return WATCH_ONLY_MILESTONE_METHODS.some((candidate) => candidate === method);
}

export function admitSessionRequest(
  grant: SessionGrant,
  request: IncomingSessionRequest,
  nowSeconds: number,
): AdmittedSessionRequest {
  if (!SESSION_TOPIC.test(grant.topic) || request.topic !== grant.topic)
    fail("invalid-session");
  if (!Number.isSafeInteger(grant.expiresAt) || grant.expiresAt <= nowSeconds)
    fail("session-expired");
  if (!Number.isSafeInteger(request.id) || request.id < 0)
    fail("invalid-request");
  if (!Number.isSafeInteger(request.expiresAt)) fail("invalid-request");
  if (request.expiresAt <= nowSeconds || request.expiresAt > grant.expiresAt)
    fail("request-expired");
  if (
    !parseChainId(request.chainId) ||
    !grant.chains.includes(request.chainId)
  ) {
    fail("chain-not-approved");
  }
  if (!grant.methods.includes(request.method)) fail("method-not-approved");
  if (!isSupportedMethod(request.method)) fail("method-unsupported");

  const account = approvedAccount(grant, request.chainId);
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
