import {
  inspectReadOnlyInput,
  type ReadOnlyInspection,
  type ReadOnlyInspectorRpcEvidenceRequest,
} from "../domain/readOnlyInspector";

const QUANTITY = /^0x(?:0|[1-9a-f][0-9a-f]*)$/u;
const MAX_UINT256 = (1n << 256n) - 1n;
const MAX_REASON_LENGTH = 240;

export type ReadOnlyInspectorConfiguredRpcEvidence = Readonly<
  | {
      readonly status: "succeeded";
      readonly gasUsed?: `0x${string}`;
    }
  | {
      readonly status: "reverted" | "unavailable";
      readonly reason: string;
    }
>;

/**
 * The only optional network seam. Implementations receive normalized bounded
 * read evidence, not the original JSON-RPC request or any signing authority.
 */
export interface ReadOnlyInspectorConfiguredRpcPort {
  readInspectionEvidence(
    request: ReadOnlyInspectorRpcEvidenceRequest,
    options: Readonly<{ readonly signal?: AbortSignal }>,
  ): Promise<unknown>;
}

export type ReadOnlyInspectorConfiguredRpcResult = Readonly<
  | { readonly status: "not-requested"; readonly reason: string }
  | {
      readonly status: "succeeded" | "reverted" | "unavailable";
      readonly gasUsed?: `0x${string}`;
      readonly reason?: string;
    }
>;

export interface ReadOnlyInspectionResult {
  readonly inspection: ReadOnlyInspection;
  readonly configuredRpc: ReadOnlyInspectorConfiguredRpcResult;
}

function boundedReason(value: unknown, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const compact = value.trim().slice(0, MAX_REASON_LENGTH);
  return compact || fallback;
}

function exactRecord(candidate: unknown): Record<string, unknown> | null {
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate))
    return null;
  const prototype = Object.getPrototypeOf(candidate);
  if (prototype !== Object.prototype && prototype !== null) return null;
  const keys = Reflect.ownKeys(candidate);
  if (keys.some((key) => typeof key !== "string")) return null;
  const output = Object.create(null) as Record<string, unknown>;
  try {
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(candidate, key);
      if (!descriptor?.enumerable || !("value" in descriptor)) return null;
      output[key as string] = descriptor.value;
    }
  } catch {
    return null;
  }
  return output;
}

function evidence(
  candidate: unknown,
): ReadOnlyInspectorConfiguredRpcEvidence | null {
  const input = exactRecord(candidate);
  if (!input || typeof input.status !== "string") return null;
  if (input.status === "succeeded") {
    if (
      Object.keys(input).some((key) => key !== "status" && key !== "gasUsed") ||
      (input.gasUsed !== undefined &&
        (typeof input.gasUsed !== "string" ||
          input.gasUsed.length > 66 ||
          !QUANTITY.test(input.gasUsed) ||
          BigInt(input.gasUsed) > MAX_UINT256))
    ) {
      return null;
    }
    return Object.freeze({
      status: "succeeded" as const,
      ...(input.gasUsed ? { gasUsed: input.gasUsed as `0x${string}` } : {}),
    });
  }
  if (input.status === "reverted" || input.status === "unavailable") {
    if (Object.keys(input).length !== 2 || typeof input.reason !== "string")
      return null;
    return Object.freeze({
      status: input.status,
      reason: boundedReason(
        input.reason,
        "Configured RPC evidence is unavailable",
      ),
    });
  }
  return null;
}

/**
 * First produces local evidence, then optionally asks the configured-RPC
 * adapter for a bounded observation. It has no storage, native-vault, signing,
 * queueing, or transaction-submission dependency.
 */
export async function inspectReadOnlyInputWithConfiguredRpc(
  candidate: unknown,
  port?: ReadOnlyInspectorConfiguredRpcPort,
  options: Readonly<{ readonly signal?: AbortSignal }> = {},
): Promise<ReadOnlyInspectionResult> {
  const inspection = inspectReadOnlyInput(candidate);
  const request = inspection.rpcEvidenceRequest;
  if (!request) {
    const requestedBlock =
      inspection.kind === "typed-data" ? undefined : inspection.requestedBlock;
    return Object.freeze({
      inspection,
      configuredRpc: Object.freeze({
        status: "not-requested" as const,
        reason:
          requestedBlock && requestedBlock !== "latest"
            ? "Configured-RPC evidence does not represent a pasted non-latest block"
            : "Configured-RPC evidence requires complete transaction context",
      }),
    });
  }
  if (!port || options.signal?.aborted) {
    return Object.freeze({
      inspection,
      configuredRpc: Object.freeze({
        status: "not-requested" as const,
        reason: port
          ? "Configured-RPC evidence was cancelled"
          : "Configured-RPC evidence was not requested",
      }),
    });
  }
  try {
    const result = evidence(
      await port.readInspectionEvidence(request, options),
    );
    if (!result) throw new Error("invalid configured-RPC evidence");
    return Object.freeze({ inspection, configuredRpc: result });
  } catch {
    return Object.freeze({
      inspection,
      configuredRpc: Object.freeze({
        status: "unavailable" as const,
        reason: "Configured-RPC evidence is unavailable",
      }),
    });
  }
}
