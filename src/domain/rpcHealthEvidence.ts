export type RpcNetworkHealthState =
  "active" | "standby" | "degraded" | "checking" | "unavailable";

export interface RpcHealthEvidenceInput {
  readonly chainId: string;
  readonly configFingerprint: string;
  readonly endpointIds: readonly string[];
  readonly health: readonly Readonly<{
    id: string;
    status:
      | "disabled"
      | "unknown"
      | "failed"
      | "wrong-network"
      | "active"
      | "standby";
  }>[];
  readonly nowMs?: number;
}

export interface RpcNetworkHealthEvidence {
  readonly chainId: string;
  readonly configFingerprint: string;
  readonly state: RpcNetworkHealthState;
  readonly activeEndpointId?: string;
  readonly endpointHealth: readonly Readonly<{
    id: string;
    status: RpcHealthEvidenceInput["health"][number]["status"];
  }>[];
  readonly evaluatedAtMs: number;
  readonly expiresAtMs: number;
}

export const RPC_HEALTH_EVIDENCE_TTL_MS = 5 * 60_000;
export const RPC_HEALTH_EVIDENCE_MAX_ENTRIES = 128;
const evidence = new Map<string, RpcNetworkHealthEvidence>();
const listeners = new Set<() => void>();

function key(chainId: string, configFingerprint: string): string {
  return `${chainId}\u0000${configFingerprint}`;
}

function validNow(nowMs: number): boolean {
  return Number.isSafeInteger(nowMs) && nowMs >= 0;
}

/** Process-local verified router outcomes only; no transport details are retained. */
export function recordRpcHealthEvidence(input: RpcHealthEvidenceInput): void {
  const nowMs = input.nowMs ?? Date.now();
  if (!validNow(nowMs) || input.endpointIds.length === 0) return;
  for (const [candidateKey, candidate] of evidence) {
    if (candidate.expiresAtMs <= nowMs) evidence.delete(candidateKey);
  }
  const allowed = new Set(input.endpointIds);
  const healthById = new Map(
    input.health
      .filter(({ id }) => allowed.has(id))
      .map(({ id, status }) => [id, status] as const),
  );
  const relevant = input.endpointIds.map((id) => ({
    id,
    status: healthById.get(id) ?? ("unknown" as const),
  }));
  const active = relevant.find(({ status }) => status === "active");
  const standby = relevant.some(({ status }) => status === "standby");
  const failed = relevant.some(
    ({ status }) => status === "failed" || status === "wrong-network",
  );
  const state: RpcNetworkHealthState = active
    ? failed
      ? "degraded"
      : "active"
    : standby
      ? "standby"
      : failed
        ? "unavailable"
        : "checking";
  const value = Object.freeze({
    chainId: input.chainId,
    configFingerprint: input.configFingerprint,
    state,
    ...(active ? { activeEndpointId: active.id } : {}),
    endpointHealth: Object.freeze(
      relevant.map(({ id, status }) => Object.freeze({ id, status })),
    ),
    evaluatedAtMs: nowMs,
    expiresAtMs: nowMs + RPC_HEALTH_EVIDENCE_TTL_MS,
  });
  const evidenceKey = key(input.chainId, input.configFingerprint);
  evidence.delete(evidenceKey);
  while (evidence.size >= RPC_HEALTH_EVIDENCE_MAX_ENTRIES) {
    const oldest = evidence.keys().next().value as string | undefined;
    if (oldest === undefined) break;
    evidence.delete(oldest);
  }
  evidence.set(evidenceKey, value);
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // UI refresh failures cannot change verified RPC request behavior.
    }
  }
}

export function readRpcHealthEvidence(
  chainId: string,
  configFingerprint: string,
  endpointIds: readonly string[],
  nowMs = Date.now(),
): RpcNetworkHealthEvidence | undefined {
  const value = evidence.get(key(chainId, configFingerprint));
  if (
    !value ||
    !validNow(nowMs) ||
    value.expiresAtMs <= nowMs ||
    value.endpointHealth.some(({ id }) => !endpointIds.includes(id)) ||
    (value.activeEndpointId !== undefined &&
      !endpointIds.includes(value.activeEndpointId))
  ) {
    return undefined;
  }
  return value;
}

export function subscribeToRpcHealthEvidence(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
