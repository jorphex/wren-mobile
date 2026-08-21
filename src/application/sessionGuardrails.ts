import type { Eip712Review } from "../domain/eip712";
import {
  recognizeEip712Authority,
  type Eip712AuthorityRecognition,
} from "../domain/eip712Authority";
import {
  createDappGuardrailIntent,
  createDappGuardrailScope,
  createDappGuardrailSessionScopeId,
  reviewDappGuardrail,
  type DappGuardrailDecision,
  type DappGuardrailIntent,
  type DappGuardrailPolicy,
  type DappGuardrailScope,
} from "../domain/dappGuardrail";

export interface SessionGuardrailPolicyBody {
  readonly mode: "block" | "warn";
  readonly targets?: readonly string[];
  readonly spenders?: readonly string[];
  readonly nativeValueCeiling?: string;
  readonly tokenCeilings?: readonly {
    readonly token: string;
    readonly amount: string;
  }[];
  readonly expiresAt?: number;
}

export interface SessionGuardrailOperationOptions {
  readonly signal?: AbortSignal;
}

/** Application storage port; its methods receive only canonical hash scopes. */
export interface SessionGuardrailStore {
  read(scope: DappGuardrailScope): Promise<DappGuardrailPolicy | undefined>;
  save(
    input: {
      readonly scope: DappGuardrailScope;
      readonly body: SessionGuardrailPolicyBody;
      readonly nowSeconds: number;
    },
    options?: SessionGuardrailOperationOptions,
  ): Promise<DappGuardrailPolicy>;
  remove(scope: DappGuardrailScope): Promise<boolean>;
  removeForSessionScopes(
    scopes: readonly DappGuardrailScope["sessionScope"][],
  ): Promise<number>;
}

export interface SessionGuardrailActiveScopeInput {
  /** Raw topic is transient transport input and is never returned or persisted. */
  readonly topic: string;
  readonly account: string;
  readonly chainId: string;
}

/**
 * Composition must answer from the live WalletConnect session/grant, not dapp
 * metadata. Returning anything except true prevents admission.
 */
export interface SessionGuardrailLiveSessionReader {
  isActiveScope(
    input: SessionGuardrailActiveScopeInput,
  ): boolean | Promise<boolean>;
}

export interface SessionGuardrailApplicationDependencies {
  readonly store: SessionGuardrailStore;
  readonly sessions: SessionGuardrailLiveSessionReader;
  readonly nowSeconds: () => number;
}

export type SessionGuardrailCheckPhase =
  "request-time" | "queued-change" | "immediate-pre-native";

export interface SessionGuardrailCheckInput {
  readonly scope: SessionGuardrailActiveScopeInput;
  readonly intent: unknown;
  /** Exact current guardrail review fingerprint accepted by the user. */
  readonly acknowledgedFingerprint?: unknown;
}

export type SessionGuardrailAdmission =
  | Readonly<{
      readonly state: "admitted";
      readonly phase: SessionGuardrailCheckPhase;
      readonly review: DappGuardrailDecision;
    }>
  | Readonly<{
      readonly state: "warning-required";
      readonly phase: SessionGuardrailCheckPhase;
      readonly review: DappGuardrailDecision;
    }>;

export type SessionGuardrailFailureCode =
  | "invalid-input"
  | "invalid-clock"
  | "session-unavailable"
  | "storage-unavailable"
  | "blocked"
  | "cancelled";

/** A closed guardrail boundary maps naturally to the WalletConnect 4100 response. */
export class SessionGuardrailAdmissionError extends Error {
  readonly jsonRpcCode = 4100 as const;

  constructor(readonly code: SessionGuardrailFailureCode) {
    super(code);
    this.name = "SessionGuardrailAdmissionError";
  }
}

export type SessionGuardrailChange =
  | Readonly<{
      readonly type: "saved";
      readonly scope: DappGuardrailScope;
      readonly policy: DappGuardrailPolicy;
    }>
  | Readonly<{
      readonly type: "removed";
      readonly scope: DappGuardrailScope;
    }>
  | Readonly<{
      readonly type: "session-removed";
      readonly sessionScopes: readonly `wc-session-v1:${string}`[];
      readonly removed: number;
    }>;

type Listener = (event: SessionGuardrailChange) => void;

/**
 * A revocation integration must fence local transport authority before it can
 * delete policies, then defer remote disconnect settlement until afterwards.
 * This prevents a relay failure from leaving an active session with a deleted
 * restriction. `WalletConnectTransport` composition supplies the local
 * tombstone/revocation-store proof; direct remote disconnect is not suitable.
 */
export interface SessionGuardrailLocalAuthorityWithdrawal {
  readonly localAuthorityDenied: true;
}

export interface SessionGuardrailRevocationBoundary<Result> {
  fenceLocalAuthority(
    topics: readonly string[],
  ): Promise<SessionGuardrailLocalAuthorityWithdrawal>;
  settleRemoteRevocation(): Promise<Result>;
}

function fail(code: SessionGuardrailFailureCode): never {
  throw new SessionGuardrailAdmissionError(code);
}

function assertActive(signal: AbortSignal | undefined) {
  if (signal?.aborted) fail("cancelled");
}

function exactScopeInput(value: unknown): SessionGuardrailActiveScopeInput {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    (Object.getPrototypeOf(value) !== Object.prototype &&
      Object.getPrototypeOf(value) !== null) ||
    Object.getOwnPropertySymbols(value).length !== 0
  ) {
    return fail("invalid-input");
  }
  const keys = Object.keys(value);
  if (
    keys.length !== 3 ||
    !keys.includes("topic") ||
    !keys.includes("account") ||
    !keys.includes("chainId")
  ) {
    return fail("invalid-input");
  }
  const record = value as Record<string, unknown>;
  for (const descriptor of Object.values(
    Object.getOwnPropertyDescriptors(record),
  )) {
    if (!descriptor.enumerable || !Object.hasOwn(descriptor, "value")) {
      return fail("invalid-input");
    }
  }
  if (
    typeof record.topic !== "string" ||
    typeof record.account !== "string" ||
    typeof record.chainId !== "string"
  ) {
    return fail("invalid-input");
  }
  return Object.freeze({
    topic: record.topic,
    account: record.account,
    chainId: record.chainId,
  });
}

function clock(read: () => number): number {
  let now: unknown;
  try {
    now = read();
  } catch {
    return fail("invalid-clock");
  }
  if (!Number.isSafeInteger(now) || (now as number) < 0) {
    return fail("invalid-clock");
  }
  return now as number;
}

function acknowledgementMatches(
  candidate: unknown,
  review: DappGuardrailDecision,
): boolean {
  return typeof candidate === "string" && candidate === review.fingerprint;
}

function localAuthorityDenied(
  value: unknown,
): value is SessionGuardrailLocalAuthorityWithdrawal {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype &&
    Object.getOwnPropertySymbols(value).length === 0 &&
    Object.hasOwn(value, "localAuthorityDenied") &&
    (value as { readonly localAuthorityDenied?: unknown })
      .localAuthorityDenied === true
  );
}

function freezeAdmission(
  state: SessionGuardrailAdmission["state"],
  phase: SessionGuardrailCheckPhase,
  review: DappGuardrailDecision,
): SessionGuardrailAdmission {
  return Object.freeze({ state, phase, review }) as SessionGuardrailAdmission;
}

/**
 * Isolated application state machine for exact WalletConnect session policy.
 * Its only durable input is the domain's hash-based scope; topic strings exist
 * only long enough to derive that scope and ask the live-session reader.
 */
export function createSessionGuardrailApplication(
  dependencies: SessionGuardrailApplicationDependencies,
) {
  const listeners = new Set<Listener>();
  const activeSaves = new Map<
    DappGuardrailScope["sessionScope"],
    Set<AbortController>
  >();

  const emit = (event: SessionGuardrailChange) => {
    for (const listener of listeners) {
      try {
        listener(event);
      } catch {
        // A UI refresh cannot stop the durable policy boundary.
      }
    }
  };

  const activeScope = async (
    candidate: unknown,
    signal?: AbortSignal,
  ): Promise<DappGuardrailScope> => {
    assertActive(signal);
    const input = exactScopeInput(candidate);
    let derived: DappGuardrailScope;
    try {
      derived = createDappGuardrailScope({
        sessionScope: createDappGuardrailSessionScopeId(input.topic),
        account: input.account,
        chainId: input.chainId,
      });
    } catch {
      return fail("invalid-input");
    }
    try {
      if ((await dependencies.sessions.isActiveScope(input)) !== true) {
        return fail("session-unavailable");
      }
    } catch {
      if (signal?.aborted) return fail("cancelled");
      return fail("session-unavailable");
    }
    assertActive(signal);
    return derived;
  };

  const beginSave = (
    sessionScope: DappGuardrailScope["sessionScope"],
    options: SessionGuardrailOperationOptions | undefined,
  ) => {
    if (options?.signal?.aborted) fail("cancelled");
    const controller = new AbortController();
    const abort = () => controller.abort();
    options?.signal?.addEventListener("abort", abort, { once: true });
    const active = activeSaves.get(sessionScope) ?? new Set<AbortController>();
    active.add(controller);
    activeSaves.set(sessionScope, active);
    return Object.freeze({
      signal: controller.signal,
      close() {
        options?.signal?.removeEventListener("abort", abort);
        active.delete(controller);
        if (active.size === 0) activeSaves.delete(sessionScope);
        controller.abort();
      },
    });
  };

  const cancelSessionScopes = (
    sessionScopes: readonly DappGuardrailScope["sessionScope"][],
  ) => {
    let cancelled = 0;
    for (const sessionScope of sessionScopes) {
      for (const controller of activeSaves.get(sessionScope) ?? []) {
        if (!controller.signal.aborted) {
          controller.abort();
          cancelled += 1;
        }
      }
    }
    return cancelled;
  };

  const review = async (
    input: SessionGuardrailCheckInput,
  ): Promise<DappGuardrailDecision> => {
    const principal = await activeScope(input.scope);
    const now = clock(dependencies.nowSeconds);
    let intent: DappGuardrailIntent;
    try {
      intent = createDappGuardrailIntent(input.intent);
    } catch {
      return fail("invalid-input");
    }
    let policy: DappGuardrailPolicy | undefined;
    try {
      policy = await dependencies.store.read(principal);
      return reviewDappGuardrail(
        policy === undefined ? [] : [policy],
        principal,
        intent,
        now,
      );
    } catch {
      return fail("storage-unavailable");
    }
  };

  const check = async (
    phase: SessionGuardrailCheckPhase,
    input: SessionGuardrailCheckInput,
  ): Promise<SessionGuardrailAdmission> => {
    const evidence = await review(input);
    if (evidence.mode === "block") return fail("blocked");
    if (
      evidence.mode === "warn" &&
      !acknowledgementMatches(input.acknowledgedFingerprint, evidence)
    ) {
      return freezeAdmission("warning-required", phase, evidence);
    }
    return freezeAdmission("admitted", phase, evidence);
  };

  return Object.freeze({
    /** CRUD is restricted to one exact live session/account/chain triple. */
    async read(scopeInput: SessionGuardrailActiveScopeInput) {
      const principal = await activeScope(scopeInput);
      try {
        return await dependencies.store.read(principal);
      } catch {
        return fail("storage-unavailable");
      }
    },

    async save(
      scopeInput: SessionGuardrailActiveScopeInput,
      body: SessionGuardrailPolicyBody,
      options?: SessionGuardrailOperationOptions,
    ) {
      const input = exactScopeInput(scopeInput);
      let scope: DappGuardrailScope;
      try {
        scope = createDappGuardrailScope({
          sessionScope: createDappGuardrailSessionScopeId(input.topic),
          account: input.account,
          chainId: input.chainId,
        });
      } catch {
        return fail("invalid-input");
      }
      const operation = beginSave(scope.sessionScope, options);
      let policy: DappGuardrailPolicy;
      try {
        const principal = await activeScope(input, operation.signal);
        assertActive(operation.signal);
        policy = await dependencies.store.save(
          {
            scope: principal,
            body,
            nowSeconds: clock(dependencies.nowSeconds),
          },
          { signal: operation.signal },
        );
        assertActive(operation.signal);
      } catch (error) {
        if (error instanceof SessionGuardrailAdmissionError) throw error;
        if (operation.signal.aborted) return fail("cancelled");
        return fail("storage-unavailable");
      } finally {
        operation.close();
      }
      emit(Object.freeze({ type: "saved", scope, policy }));
      return policy;
    },

    async remove(scopeInput: SessionGuardrailActiveScopeInput) {
      const principal = await activeScope(scopeInput);
      let removed: boolean;
      try {
        removed = await dependencies.store.remove(principal);
      } catch {
        return fail("storage-unavailable");
      }
      if (removed) emit(Object.freeze({ type: "removed", scope: principal }));
      return removed;
    },

    /** Initial request boundary: warnings return review evidence but cannot proceed. */
    checkAtRequestTime(input: SessionGuardrailCheckInput) {
      return check("request-time", input);
    },

    /** Queued work must re-read the live session and exact current policy. */
    recheckAfterQueuedChange(input: SessionGuardrailCheckInput) {
      return check("queued-change", input);
    },

    /** Native signing/execution receives work only after this final re-admission. */
    recheckImmediatelyBeforeNative(input: SessionGuardrailCheckInput) {
      return check("immediate-pre-native", input);
    },

    /**
     * First fence local WalletConnect authority, then delete every derived
     * scope durably, and only then allow remote settlement. A deletion or
     * remote failure therefore leaves the topic locally denied; a reconnect
     * derives a distinct scope.
     */
    async removeBeforeSessionRevocation<T>(
      topics: readonly unknown[],
      boundary: SessionGuardrailRevocationBoundary<T>,
    ): Promise<T> {
      let sessionScopes: readonly `wc-session-v1:${string}`[];
      try {
        if (!Array.isArray(topics) || topics.length > 64)
          return fail("invalid-input");
        const derived = topics.map(createDappGuardrailSessionScopeId);
        if (new Set(derived).size !== derived.length)
          return fail("invalid-input");
        sessionScopes = Object.freeze(derived);
      } catch {
        return fail("invalid-input");
      }
      let localWithdrawal: SessionGuardrailLocalAuthorityWithdrawal;
      try {
        localWithdrawal = await boundary.fenceLocalAuthority(
          topics as readonly string[],
        );
      } catch {
        return fail("session-unavailable");
      }
      if (!localAuthorityDenied(localWithdrawal))
        return fail("session-unavailable");
      cancelSessionScopes(sessionScopes);
      let removed: number;
      try {
        removed =
          await dependencies.store.removeForSessionScopes(sessionScopes);
      } catch {
        return fail("storage-unavailable");
      }
      emit(Object.freeze({ type: "session-removed", sessionScopes, removed }));
      return boundary.settleRemoteRevocation();
    },

    /** Called by the transport fence before paired durable scope deletion. */
    cancelForSessionScopes(
      sessionScopes: readonly DappGuardrailScope["sessionScope"][],
    ) {
      return cancelSessionScopes(sessionScopes);
    },

    subscribe(listener: Listener): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  });
}

export type SessionGuardrailApplication = ReturnType<
  typeof createSessionGuardrailApplication
>;

export interface Eip712V4AuthorityPresentation {
  readonly version: "V4";
  readonly displayOnly: true;
  readonly authorizesSigning: false;
  readonly recognition: Eip712AuthorityRecognition;
}

/**
 * Adds exact recognizer facts to an already-admitted V4 review. It neither
 * changes signed bytes nor advertises/creates a signing capability. V3 is
 * intentionally absent from this V4-only presentation combiner.
 */
export function presentEip712V4AuthorityRecognition(
  review: Eip712Review,
  nowSeconds: number,
): Eip712V4AuthorityPresentation {
  return Object.freeze({
    version: "V4",
    displayOnly: true,
    authorizesSigning: false,
    recognition: recognizeEip712Authority(review, nowSeconds),
  });
}
