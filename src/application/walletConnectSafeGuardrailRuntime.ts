import {
  createDappGuardrailIntent,
  createDappGuardrailSessionScopeId,
  type DappGuardrailIntent,
  type DappGuardrailScope,
} from "../domain/dappGuardrail";
import { getAddress } from "ethers";
import type { Eip155ChainId } from "../domain/chain";
import { editableWalletConnectApproval } from "../domain/walletConnectApproval";
import { MAX_CONTRACT_CALL_DATA_BYTES } from "../domain/contractCallPreflight";
import { MAX_WALLET_CALL_INTENT_DATA_BYTES } from "../domain/walletCallIntent";
import {
  WALLETCONNECT_SAFE_METHODS,
  type WalletConnectSafeMethod,
} from "../domain/walletConnectSafeMethods";
import { decodeErc20TransferCalldata } from "../domain/erc20TransferPreflight";
import {
  recognizeEip712Authority,
  type Eip712Authority,
} from "../domain/eip712Authority";
import type { Eip712Review } from "../domain/eip712";
import {
  type SessionGuardrailAdmission,
  type SessionGuardrailApplication,
  type SessionGuardrailCheckInput,
} from "./sessionGuardrails";
import {
  type WalletConnectSafeMethodsService,
  type WalletConnectSafeInteractiveReview,
  type WalletConnectSafeMethodResolution,
  type WalletConnectSafeRequestContext,
} from "./walletConnectSafeMethods";

const TOPIC = /^[0-9a-f]{64}$/u;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/u;
const QUANTITY = /^0x(?:0|[1-9a-f][0-9a-f]*)$/u;
const HEX_DATA = /^0x(?:[0-9a-fA-F]{2})*$/u;
const MAX_UINT256 = (1n << 256n) - 1n;

/**
 * This is intentionally a paired durable operation. Implementations must use
 * one exclusive SQLite transaction and delete both tables together. A caller
 * never receives individual permission/guardrail stores, which prevents a
 * partial local revocation from becoming an authority decision.
 */
export interface WalletConnectSafeGuardrailRevocationStore {
  removeForSessionScopesAtomically(
    sessionScopes: readonly DappGuardrailScope["sessionScope"][],
  ): Promise<void>;
}

/** The composition-provided UI bridge; it never implies user approval. */
export interface WalletConnectSafeGuardrailReviewPresenter {
  presentSafeMethodReview(input: {
    readonly context: WalletConnectSafeRequestContext;
    readonly review: WalletConnectSafeInteractiveReview;
  }): Promise<void> | void;
  presentGuardrailWarning(input: {
    readonly phase: "request-time" | "queued-change" | "immediate-pre-native";
    readonly review: Exclude<SessionGuardrailAdmission, { state: "admitted" }>;
  }): Promise<void> | void;
}

export interface WalletConnectSafeGuardrailRuntimeDependencies {
  readonly safeMethods: WalletConnectSafeMethodsService;
  readonly guardrails: SessionGuardrailApplication;
  readonly revocations: WalletConnectSafeGuardrailRevocationStore;
  /** Required up-front; no safe method is advertised without an explicit UI bridge. */
  readonly presenter: WalletConnectSafeGuardrailReviewPresenter;
}

export interface WalletConnectGuardrailTransactionInput {
  readonly to?: string;
  readonly value?: string;
  readonly data?: string;
}

export interface WalletConnectGuardrailWalletCallInput {
  readonly calls: readonly WalletConnectGuardrailTransactionInput[];
}

function fail(message: string): never {
  throw new Error(`WalletConnect safety runtime is unavailable: ${message}`);
}

function exactRecord(value: unknown): Record<string, unknown> {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    (Object.getPrototypeOf(value) !== Object.prototype &&
      Object.getPrototypeOf(value) !== null) ||
    Object.getOwnPropertySymbols(value).length !== 0 ||
    Object.values(Object.getOwnPropertyDescriptors(value)).some(
      (descriptor) =>
        !descriptor.enumerable || !Object.hasOwn(descriptor, "value"),
    )
  ) {
    return fail("invalid input");
  }
  return value as Record<string, unknown>;
}

function canonicalAddress(value: unknown): string {
  if (typeof value !== "string" || !ADDRESS.test(value)) {
    return fail("invalid address");
  }
  try {
    return getAddress(value).toLowerCase();
  } catch {
    return fail("invalid address");
  }
}

function canonicalQuantity(value: unknown): string {
  if (typeof value !== "string" || !QUANTITY.test(value) || value.length > 66) {
    return fail("invalid quantity");
  }
  try {
    const amount = BigInt(value);
    if (amount > MAX_UINT256) return fail("invalid quantity");
    return amount.toString(10);
  } catch {
    return fail("invalid quantity");
  }
}

function intent(input: {
  readonly targets: readonly string[];
  readonly nativeValue: string;
  readonly tokenAmounts: readonly {
    readonly token: string;
    readonly amount: string;
  }[];
  readonly spenders: readonly string[];
  readonly unverifiable: readonly (
    "targets" | "native-value" | "token-amounts" | "spenders"
  )[];
}): DappGuardrailIntent {
  try {
    return createDappGuardrailIntent(input);
  } catch {
    return fail("invalid guardrail intent");
  }
}

/**
 * Bounded semantic projection for the qualified `eth_sendTransaction` shape.
 * Opaque calldata is never decoded as a contract action: only exact ERC-20
 * transfer calldata receives token semantics. Every dependent unknown field
 * is marked unverifiable so a configured policy warns or blocks closed.
 */
export function createWalletConnectTransactionGuardrailIntent(
  input: WalletConnectGuardrailTransactionInput,
  chainId?: Eip155ChainId,
): DappGuardrailIntent {
  return projectTransaction(input, MAX_CONTRACT_CALL_DATA_BYTES, chainId);
}

function projectTransaction(
  input: WalletConnectGuardrailTransactionInput,
  maximumDataBytes: number,
  approvalChainId?: Eip155ChainId,
): DappGuardrailIntent {
  const candidate = exactRecord(input);
  if (
    Object.keys(candidate).some(
      (key) => key !== "to" && key !== "value" && key !== "data",
    )
  ) {
    return fail("invalid transaction");
  }
  const to =
    candidate.to === undefined ? undefined : canonicalAddress(candidate.to);
  const nativeValue =
    candidate.value === undefined ? "0" : canonicalQuantity(candidate.value);
  const data = candidate.data;
  if (data !== undefined) {
    if (
      typeof data !== "string" ||
      data.length > maximumDataBytes * 2 + 2 ||
      !HEX_DATA.test(data)
    ) {
      return fail("invalid transaction data");
    }
  }

  if (data === undefined || data === "0x") {
    return intent({
      targets: to === undefined ? [] : [to],
      nativeValue,
      tokenAmounts: [],
      spenders: [],
      unverifiable: to === undefined ? ["targets"] : [],
    });
  }
  if (to !== undefined) {
    const approval =
      approvalChainId &&
      editableWalletConnectApproval(approvalChainId, {
        to,
        value: BigInt(nativeValue),
        data: data as `0x${string}`,
      });
    if (approval) {
      return intent({
        targets: [to],
        nativeValue,
        tokenAmounts: [{ token: to, amount: approval.amount.toString() }],
        spenders: [approval.spender],
        unverifiable: [],
      });
    }
    try {
      const transfer = decodeErc20TransferCalldata(data.toLowerCase());
      return intent({
        targets: [to],
        nativeValue,
        tokenAmounts: [{ token: to, amount: transfer.amount.toString(10) }],
        spenders: [],
        unverifiable: [],
      });
    } catch {
      // All other contract calldata remains opaque.
    }
  }
  return intent({
    targets: to === undefined ? [] : [to],
    nativeValue,
    tokenAmounts: [],
    spenders: [],
    unverifiable: [
      ...(to === undefined ? (["targets"] as const) : []),
      "token-amounts",
      "spenders",
    ],
  });
}

/** Aggregates the already-admitted bounded EIP-5792 call list without ABI guesses. */
export function createWalletConnectWalletCallGuardrailIntent(
  input: WalletConnectGuardrailWalletCallInput,
): DappGuardrailIntent {
  if (
    !Array.isArray(input.calls) ||
    input.calls.length === 0 ||
    input.calls.length > 4
  ) {
    return fail("invalid wallet-call intent");
  }
  const calls = input.calls.map((call) =>
    projectTransaction(call, MAX_WALLET_CALL_INTENT_DATA_BYTES),
  );
  let nativeValue = 0n;
  const targets = new Set<string>();
  const tokenAmounts = new Map<string, bigint>();
  const spenders = new Set<string>();
  const unverifiable = new Set<
    "targets" | "native-value" | "token-amounts" | "spenders"
  >();
  for (const call of calls) {
    nativeValue += BigInt(call.nativeValue);
    if (nativeValue > MAX_UINT256) return fail("invalid wallet-call intent");
    call.targets.forEach((target) => targets.add(target));
    call.spenders.forEach((spender) => spenders.add(spender));
    call.unverifiable.forEach((field) => unverifiable.add(field));
    for (const token of call.tokenAmounts) {
      const next = (tokenAmounts.get(token.token) ?? 0n) + BigInt(token.amount);
      if (next > MAX_UINT256) return fail("invalid wallet-call intent");
      tokenAmounts.set(token.token, next);
    }
  }
  return intent({
    targets: [...targets],
    nativeValue: nativeValue.toString(10),
    tokenAmounts: [...tokenAmounts].map(([token, amount]) => ({
      token,
      amount: amount.toString(10),
    })),
    spenders: [...spenders],
    unverifiable: [...unverifiable],
  });
}

function authorityIntent(authority: Eip712Authority): DappGuardrailIntent {
  const target = authority.verifyingContract;
  if (authority.kind === "eip2612-permit") {
    return intent({
      targets: [target],
      nativeValue: "0",
      tokenAmounts: [{ token: target, amount: authority.value }],
      spenders: [authority.spender],
      unverifiable: [],
    });
  }
  if (authority.kind === "dai-permit") {
    return intent({
      targets: [target],
      nativeValue: "0",
      tokenAmounts: [],
      spenders: [authority.spender],
      // DAI's boolean allowance has no bounded token amount.
      unverifiable: ["token-amounts"],
    });
  }
  if ("permissions" in authority) {
    return intent({
      targets: [target],
      nativeValue: "0",
      tokenAmounts: authority.permissions.map((entry) => ({
        token: entry.token,
        amount: entry.amount,
      })),
      spenders: [authority.spender],
      unverifiable: [],
    });
  }
  const authorization = authority;
  return intent({
    targets: [target],
    nativeValue: "0",
    tokenAmounts:
      authorization.value === undefined
        ? []
        : [{ token: target, amount: authorization.value }],
    spenders: [],
    unverifiable: authorization.value === undefined ? ["token-amounts"] : [],
  });
}

/**
 * Exact recognized V4 permit/authorization projections are guardrail data,
 * not signing authority. Unknown typed data is intentionally all-dependent
 * unverifiable rather than parsed heuristically.
 */
export function createWalletConnectEip712GuardrailIntent(
  review: Eip712Review,
  nowSeconds: number,
): DappGuardrailIntent {
  const recognition = recognizeEip712Authority(review, nowSeconds);
  if (recognition.recognized) return authorityIntent(recognition.authority);
  return intent({
    targets: [],
    nativeValue: "0",
    tokenAmounts: [],
    spenders: [],
    unverifiable: ["targets", "native-value", "token-amounts", "spenders"],
  });
}

/**
 * Pure/application composition point used by transport. It is deliberately
 * inert until every dependency, including a UI presentation bridge and paired
 * deletion transaction, has been supplied. No provider/RPC forwarding exists.
 */
export function createWalletConnectSafeGuardrailRuntime(
  dependencies: WalletConnectSafeGuardrailRuntimeDependencies,
) {
  const safeMethods = Object.freeze([...WALLETCONNECT_SAFE_METHODS]);

  const sessionScopesForTopics = (topics: readonly string[]) => {
    if (
      topics.length > 64 ||
      topics.some((topic) => typeof topic !== "string" || !TOPIC.test(topic))
    ) {
      return fail("invalid session topic");
    }
    const scopes = topics.map(createDappGuardrailSessionScopeId);
    if (new Set(scopes).size !== scopes.length)
      return fail("duplicate session topic");
    return Object.freeze(scopes);
  };

  return Object.freeze({
    /** The transport may advertise only this all-or-nothing exact method set. */
    advertisedSafeMethods: safeMethods as readonly WalletConnectSafeMethod[],

    resolveSafeMethod(
      context: WalletConnectSafeRequestContext,
      params: unknown,
    ): Promise<WalletConnectSafeMethodResolution> {
      return dependencies.safeMethods.resolve({ context, params });
    },

    approveSafeMethod(input: {
      readonly reviewId: string;
      readonly fingerprint: string;
    }) {
      return dependencies.safeMethods.approve(input);
    },

    rejectSafeMethod(reviewId: string) {
      return dependencies.safeMethods.reject(reviewId);
    },

    presentSafeMethodReview(input: {
      readonly context: WalletConnectSafeRequestContext;
      readonly review: WalletConnectSafeInteractiveReview;
    }) {
      return dependencies.presenter.presentSafeMethodReview(input);
    },

    checkGuardrail(input: SessionGuardrailCheckInput) {
      return dependencies.guardrails.checkAtRequestTime(input);
    },

    recheckGuardrailAfterQueuedChange(input: SessionGuardrailCheckInput) {
      return dependencies.guardrails.recheckAfterQueuedChange(input);
    },

    recheckGuardrailImmediatelyBeforeNative(input: SessionGuardrailCheckInput) {
      return dependencies.guardrails.recheckImmediatelyBeforeNative(input);
    },

    presentGuardrailWarning(input: {
      readonly phase: "request-time" | "queued-change" | "immediate-pre-native";
      readonly review: Exclude<
        SessionGuardrailAdmission,
        { state: "admitted" }
      >;
    }) {
      return dependencies.presenter.presentGuardrailWarning(input);
    },

    /** Must run after the client has synchronously fenced every raw topic. */
    async cancelForTopics(topics: readonly string[]) {
      const scopes = sessionScopesForTopics(topics);
      // Abort guardrail saves before awaiting token-review retirement. Otherwise
      // an in-flight guardrail write could slip in while safe cleanup awaits.
      const guardrailCancelled =
        dependencies.guardrails.cancelForSessionScopes(scopes);
      const safeCancelled = await Promise.all(
        scopes.map((scope) =>
          dependencies.safeMethods.cancelForSessionScope(scope),
        ),
      );
      return Object.freeze({
        sessionScopes: scopes,
        safeCancelled: safeCancelled.reduce((total, count) => total + count, 0),
        guardrailCancelled,
      });
    },

    /** The paired SQLite adapter must make this one exclusive transaction. */
    async deleteForTopics(topics: readonly string[]) {
      const scopes = sessionScopesForTopics(topics);
      await dependencies.revocations.removeForSessionScopesAtomically(scopes);
      return scopes;
    },

    async cancelAll() {
      const safeCancelled = await dependencies.safeMethods.cancelAll();
      return Object.freeze({ safeCancelled });
    },
  });
}

export type WalletConnectSafeGuardrailRuntime = ReturnType<
  typeof createWalletConnectSafeGuardrailRuntime
>;
