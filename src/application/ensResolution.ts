import type { SQLiteDatabase } from "expo-sqlite";
import { ensNormalize, getAddress, id, namehash } from "ethers";

import { RpcRouter } from "../adapters/rpc/router";
import { readEvmChainRegistry } from "../adapters/sqlite/chains";
import type { RpcPort } from "../ports/rpc";

const ENS_REGISTRY = "0x00000000000C2E074eC69A0dFb2997BA6C7d2e1e";
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
const RESOLVER_SELECTOR = id("resolver(bytes32)").slice(0, 10);
const ADDRESS_SELECTOR = id("addr(bytes32)").slice(0, 10);
const BLOCK_HASH = /^0x[0-9a-f]{64}$/;
const BLOCK_QUANTITY = /^0x(?:0|[1-9a-f][0-9a-f]*)$/;

export interface EnsResolutionObservation {
  readonly name: string;
  readonly address: string;
  readonly chainId: "eip155:1";
  readonly configFingerprint: string;
  readonly observedAt: number;
  readonly trust: "onchain-forward-resolution";
}

export class EnsNameHasNoAddressError extends Error {
  constructor() {
    super("ENS name has no address");
    this.name = "EnsNameHasNoAddressError";
  }
}

/** Keep ENS work deliberately less eager than typing, matching desktop behavior. */
export const ENS_RESOLUTION_DEBOUNCE_MS = 320;

export type EnsResolutionComparison =
  | Readonly<{
      readonly kind: "unchanged";
      readonly snapshot: EnsResolutionObservation;
      readonly fresh: EnsResolutionObservation;
    }>
  | Readonly<{
      readonly kind: "changed";
      readonly snapshot: EnsResolutionObservation;
      readonly fresh: EnsResolutionObservation;
      readonly changed: readonly ("address" | "chain" | "rpc-configuration")[];
    }>;

export type EnsResolutionRequest<T> = Readonly<{
  readonly candidate: string;
  readonly resolve: (candidate: string, signal: AbortSignal) => Promise<T>;
  readonly onResolved: (value: T) => void;
  readonly onRejected?: ((error: unknown) => void) | undefined;
}>;

export type EnsResolutionController = Readonly<{
  schedule<T>(request: EnsResolutionRequest<T>): number;
  /** Withdraw scheduled/in-flight work on blur, background, or replacement. */
  withdraw(): void;
  dispose(): void;
}>;

/**
 * Fences superseded ENS results and exposes cancellation to UI lifecycle code.
 * The controller never treats a late success or abort as current UI authority.
 */
export function createEnsResolutionController(
  debounceMs = ENS_RESOLUTION_DEBOUNCE_MS,
): EnsResolutionController {
  if (
    !Number.isSafeInteger(debounceMs) ||
    debounceMs < 0 ||
    debounceMs > 5_000
  ) {
    throw new Error("Invalid ENS debounce");
  }
  let generation = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let controller: AbortController | undefined;

  const withdraw = () => {
    generation += 1;
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    controller?.abort();
    controller = undefined;
  };

  return Object.freeze({
    schedule<T>(request: EnsResolutionRequest<T>): number {
      withdraw();
      const current = generation;
      timer = setTimeout(() => {
        timer = undefined;
        const abort = new AbortController();
        controller = abort;
        void request.resolve(request.candidate, abort.signal).then(
          (value) => {
            if (
              generation === current &&
              controller === abort &&
              !abort.signal.aborted
            ) {
              controller = undefined;
              request.onResolved(value);
            }
          },
          (error: unknown) => {
            if (
              generation === current &&
              controller === abort &&
              !abort.signal.aborted
            ) {
              controller = undefined;
              request.onRejected?.(error);
            }
          },
        );
      }, debounceMs);
      return current;
    },
    withdraw,
    dispose: withdraw,
  });
}

export async function resolveEnsName(
  database: SQLiteDatabase,
  candidate: string,
  signal?: AbortSignal,
): Promise<EnsResolutionObservation> {
  const registry = await abortable(signal, () =>
    readEvmChainRegistry(database),
  );
  throwIfAborted(signal);
  const mainnet = registry.chains.find(({ id }) => id === "eip155:1");
  if (!mainnet || !mainnet.enabled) {
    throw new Error("Ethereum mainnet is unavailable");
  }
  const router = new RpcRouter({
    chainId: mainnet.id,
    endpoints: mainnet.rpcEndpoints,
    timeoutMs: 5_000,
    readSessionTimeoutMs: 8_000,
  });
  const cancel = () => router.cancelPending();
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    const observation = await resolveEnsNameThroughRpc(
      candidate,
      router,
      router.getConfigFingerprint(),
      Date.now(),
    );
    throwIfAborted(signal);
    return observation;
  } finally {
    signal?.removeEventListener("abort", cancel);
    router.cancelPending();
  }
}

export async function resolveEnsNameThroughRpc(
  candidate: string,
  rpc: Pick<RpcPort, "openReadSession">,
  configFingerprint: string,
  observedAt: number,
): Promise<EnsResolutionObservation> {
  if (typeof candidate !== "string" || candidate.length > 255) {
    throw new Error("Invalid ENS name");
  }
  const name = ensNormalize(candidate.trim());
  if (!name.includes(".") || Array.from(name).length > 255) {
    throw new Error("Invalid ENS name");
  }
  if (!Number.isSafeInteger(observedAt) || observedAt <= 0) {
    throw new Error("Invalid ENS observation time");
  }
  const node = namehash(name);
  const session = await rpc.openReadSession([
    "eth_getBlockByNumber",
    "eth_call",
  ]);
  try {
    const anchor = decodeBlockAnchor(
      await session.request("eth_getBlockByNumber", ["latest", false]),
    );
    const blockReference = Object.freeze({
      blockHash: anchor.hash,
      requireCanonical: true,
    });
    const resolverWord = await session.request("eth_call", [
      { to: ENS_REGISTRY, data: `${RESOLVER_SELECTOR}${node.slice(2)}` },
      blockReference,
    ]);
    const resolver = decodeAddressWord(resolverWord);
    const addressWord = await session.request("eth_call", [
      { to: resolver, data: `${ADDRESS_SELECTOR}${node.slice(2)}` },
      blockReference,
    ]);
    const address = decodeAddressWord(addressWord);
    const reread = decodeBlockAnchor(
      await session.request("eth_getBlockByNumber", [anchor.number, false]),
    );
    if (reread.number !== anchor.number || reread.hash !== anchor.hash) {
      throw new Error("ENS block changed during resolution");
    }
    return Object.freeze({
      name,
      address,
      chainId: "eip155:1",
      configFingerprint,
      observedAt,
      trust: "onchain-forward-resolution",
    });
  } finally {
    session.close();
  }
}

function decodeBlockAnchor(candidate: unknown): Readonly<{
  number: `0x${string}`;
  hash: `0x${string}`;
}> {
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
    throw new Error("ENS block response is invalid");
  }
  const record = candidate as Record<string, unknown>;
  if (
    Reflect.ownKeys(record).length > 128 ||
    typeof record.number !== "string" ||
    record.number.length > 66 ||
    !BLOCK_QUANTITY.test(record.number) ||
    typeof record.hash !== "string" ||
    record.hash.length !== 66 ||
    !BLOCK_HASH.test(record.hash)
  ) {
    throw new Error("ENS block response is invalid");
  }
  return Object.freeze({
    number: record.number as `0x${string}`,
    hash: record.hash as `0x${string}`,
  });
}

/**
 * Review/final flows must call this instead of trusting an earlier snapshot.
 * A changed address, target chain, or configured RPC identity invalidates it.
 */
export async function reResolveEnsObservation(
  snapshot: EnsResolutionObservation,
  resolve: (
    name: string,
    signal?: AbortSignal,
  ) => Promise<EnsResolutionObservation>,
  signal?: AbortSignal,
): Promise<EnsResolutionComparison> {
  throwIfAborted(signal);
  const fresh = await resolve(snapshot.name, signal);
  const changed: ("address" | "chain" | "rpc-configuration")[] = [];
  if (fresh.address !== snapshot.address) changed.push("address");
  if (fresh.chainId !== snapshot.chainId) changed.push("chain");
  if (fresh.configFingerprint !== snapshot.configFingerprint) {
    changed.push("rpc-configuration");
  }
  if (changed.length === 0) {
    return Object.freeze({ kind: "unchanged", snapshot, fresh });
  }
  return Object.freeze({
    kind: "changed",
    snapshot,
    fresh,
    changed: Object.freeze(changed),
  });
}

function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  throw new Error("ENS resolution was aborted");
}

/** SQLite reads cannot be cancelled, but their late result must not start RPC work. */
function abortable<T>(
  signal: AbortSignal | undefined,
  operation: () => Promise<T>,
): Promise<T> {
  throwIfAborted(signal);
  const pending = operation();
  if (!signal) return pending;
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(new Error("ENS resolution was aborted"));
    signal.addEventListener("abort", abort, { once: true });
    void pending.then(
      (value) => {
        signal.removeEventListener("abort", abort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", abort);
        reject(error);
      },
    );
  });
}

function decodeAddressWord(candidate: unknown): string {
  if (typeof candidate !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(candidate)) {
    throw new Error("ENS address response is invalid");
  }
  const address = getAddress(`0x${candidate.slice(-40)}`);
  if (address === ZERO_ADDRESS) throw new EnsNameHasNoAddressError();
  return address;
}
