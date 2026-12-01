/** The public, read-only health view of a configured RPC endpoint. */
export type RpcEndpointStatus =
  "disabled" | "unknown" | "failed" | "wrong-network" | "active" | "standby";

export interface RpcEndpointHealth {
  readonly id: string;
  readonly status: RpcEndpointStatus;
  /** Elapsed time for the last attempt, or null when the endpoint is untested. */
  readonly latencyMs: number | null;
}

export interface RpcEndpoint {
  readonly id: string;
  readonly url: string;
  readonly enabled?: boolean;
}

export interface RpcTransport {
  fetch(url: string, init: RequestInit): Promise<Response>;
}

export type RpcFetch = (url: string, init: RequestInit) => Promise<Response>;

export interface RpcRouterOptions {
  /** Canonical CAIP-2 EVM chain ID, for example `eip155:1`. */
  readonly chainId: string;
  readonly endpoints: readonly RpcEndpoint[];
  readonly transport?: RpcTransport | RpcFetch;
  /** Defaults to five seconds. */
  readonly timeoutMs?: number;
  /** Overall lifetime of a pinned read session. Defaults to thirty seconds. */
  readonly readSessionTimeoutMs?: number;
}

export interface RpcReadSession {
  /** Identity of the endpoint pinned for these reads. */
  readonly endpointId?: string;
  /**
   * Execute a bounded call against the one endpoint pinned when this session
   * opened. The opening allowlist is enforced before any transport work.
   */
  request(method: string, params?: unknown): Promise<unknown>;
  /** Idempotently abort in-flight calls and reject future calls. */
  close(): void;
}

export interface RpcReferenceBlock {
  readonly number: string;
  readonly hash: string;
}

export interface RpcReadSessionOptions {
  readonly referenceBlock?: RpcReferenceBlock;
  readonly maxCalls?: number;
  /** Preserve the pinned session after an explicit eth_simulateV1 method-not-found. */
  readonly allowSimulationFallback?: true;
}

export interface RpcPort {
  /** Canonical configured CAIP-2 chain identity for provenance binding. */
  getChainId(): string;
  /** Opaque, deterministic identity of the exact canonical RPC configuration. */
  getConfigFingerprint(): string;
  /** Probe every enabled endpoint in configuration order. */
  probe(): Promise<readonly RpcEndpointHealth[]>;
  /** Current in-memory endpoint health, without endpoint URLs or failure text. */
  getHealth(): readonly RpcEndpointHealth[];
  /** The first currently verified endpoint, if any. */
  getActiveEndpointId(): string | null;
  /** Abort in-flight transport work without exposing endpoint details. */
  cancelPending(): void;
  /**
   * Open a bounded read-only session pinned to one chain-verified endpoint.
   * The adapter intersects its read-only policy with the consumer's exact,
   * non-empty method allowlist.
   */
  openReadSession(
    allowedMethods: readonly string[],
    options?: RpcReadSessionOptions,
  ): Promise<RpcReadSession>;
  /** Runs a complete read-only proof again when a verified endpoint lacks a method. */
  runReadSession?<Result>(
    allowedMethods: readonly string[],
    options: RpcReadSessionOptions,
    read: (session: RpcReadSession) => Promise<Result>,
  ): Promise<Result>;
  /** A best-effort read on the endpoint that completed the signing proof. */
  requestSimulationPreview?(
    endpointId: string,
    params: readonly unknown[],
    timeoutMs: number,
  ): Promise<unknown>;
  /**
   * Execute a method from the adapter's explicit read-only allowlist through
   * the active/fallback endpoint. Signing, account mutation, and broadcast
   * methods are rejected before transport.
   */
  request(method: string, params?: unknown): Promise<unknown>;
}

export type RpcEndpointConfig = RpcEndpoint;
export type RpcHealth = RpcEndpointHealth;
