import type { SQLiteDatabase } from "expo-sqlite";

import { computeRpcConfigFingerprint } from "../adapters/rpc/router";
import { readAccountRegistry } from "../adapters/sqlite/accountRegistry";
import { readEvmChainRegistry } from "../adapters/sqlite/chains";
import { getEarnVariant } from "../domain/earn";
import {
  deriveEarnWorkflowStep,
  type EarnWorkflowProfile,
  type EarnWorkflowRequest,
} from "../domain/earnWorkflow";
import type { RpcPort, RpcReadSession } from "../ports/rpc";
import {
  createEarnWorkflowPreflight,
  type EarnWorkflowPreflight,
} from "./earnWorkflowPreflight";

const METHODS = Object.freeze([
  "eth_getBlockByNumber",
  "eth_call",
  "eth_chainId",
]);
const HASH = /^0x[0-9a-f]{64}$/;
const QUANTITY = /^0x(?:0|[1-9a-f][0-9a-f]*)$/;
const WORD = /^0x[0-9a-f]{64}$/;
const THREE_WORDS = /^0x[0-9a-f]{192}$/;
const ALLOWANCE = "dd62ed3e";
const BALANCE_OF = "70a08231";
const MAX_DEPOSIT = "402d267d";
const MAX_WITHDRAW = "ce96cb77";
const MAX_REDEEM = "d905777e";
const GET_COOLDOWN_STATUS = "c4c53a42";

export type EarnWorkflowCoordinatorErrorCode =
  | "invalid-request"
  | "authority-changed"
  | "network-changed"
  | "rpc-failed"
  | "anchor-changed";

export class EarnWorkflowCoordinatorError extends Error {
  constructor(readonly code: EarnWorkflowCoordinatorErrorCode) {
    super(`Earn workflow coordinator failed: ${code}`);
    this.name = "EarnWorkflowCoordinatorError";
  }
}

interface Authority {
  readonly accountId: string;
  readonly accountAddress: `0x${string}`;
  readonly chainId: "eip155:1";
  readonly rpcConfigFingerprint: `0x${string}`;
}

interface Anchor {
  readonly number: `0x${string}`;
  readonly hash: `0x${string}`;
}

/**
 * A full contract-call review may be built first. Its canonical block becomes
 * the only admissible Earn observation anchor; a second "latest" sample is
 * never treated as equivalent evidence.
 */
export interface EarnWorkflowRequiredAnchor {
  readonly number: `0x${string}`;
  readonly hash: `0x${string}`;
}

export interface EarnWorkflowCoordinatorOptions {
  /** Cancellation is advisory to SQLite but actively closes pinned RPC work. */
  readonly signal?: AbortSignal;
}

function fail(code: EarnWorkflowCoordinatorErrorCode): never {
  throw new EarnWorkflowCoordinatorError(code);
}

function assertActive(signal: AbortSignal | undefined): void {
  if (signal?.aborted) fail("rpc-failed");
}

function exactObject(candidate: unknown): Record<string, unknown> {
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
    throw new Error("rpc object");
  }
  const prototype = Object.getPrototypeOf(candidate);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new Error("rpc object");
  }
  const result = Object.create(null) as Record<string, unknown>;
  for (const key of Reflect.ownKeys(candidate)) {
    if (typeof key !== "string") throw new Error("rpc object");
    const descriptor = Object.getOwnPropertyDescriptor(candidate, key);
    if (!descriptor?.enumerable || !("value" in descriptor)) {
      throw new Error("rpc object");
    }
    result[key] = descriptor.value;
  }
  return result;
}

function word(value: unknown): string {
  if (typeof value !== "string" || !WORD.test(value)) throw new Error("word");
  return BigInt(value).toString();
}

function addressWord(address: string): string {
  return address.slice(2).toLowerCase().padStart(64, "0");
}

function call1(selector: string, address: string): `0x${string}` {
  return `0x${selector}${addressWord(address)}`;
}

function call2(selector: string, first: string, second: string): `0x${string}` {
  return `0x${selector}${addressWord(first)}${addressWord(second)}`;
}

function parseAnchor(value: unknown): Anchor {
  const record = exactObject(value);
  if (
    typeof record.number !== "string" ||
    !QUANTITY.test(record.number) ||
    typeof record.hash !== "string" ||
    !HASH.test(record.hash)
  ) {
    throw new Error("anchor");
  }
  return Object.freeze({
    number: record.number as `0x${string}`,
    hash: record.hash as `0x${string}`,
  });
}

async function readAuthority(
  database: SQLiteDatabase,
  rpc: RpcPort,
): Promise<Authority> {
  // expo-sqlite serializes exclusive transactions; do not race two authority
  // reads on the same handle. The final reread below fences this small gap.
  const accounts = await readAccountRegistry(database);
  const chains = await readEvmChainRegistry(database);
  const account = accounts.selected;
  const chain = chains.selected;
  if (!account || account.type === "watch" || chain.id !== "eip155:1") {
    fail("authority-changed");
  }
  const fingerprint = computeRpcConfigFingerprint({
    chainId: chain.id,
    endpoints: chain.rpcEndpoints,
  });
  if (
    rpc.getChainId() !== chain.id ||
    rpc.getConfigFingerprint() !== fingerprint
  ) {
    fail("network-changed");
  }
  return Object.freeze({
    accountId: account.id,
    accountAddress: account.address as `0x${string}`,
    chainId: "eip155:1",
    rpcConfigFingerprint: fingerprint as `0x${string}`,
  });
}

async function atAnchor(
  session: RpcReadSession,
  to: string,
  data: `0x${string}`,
  anchor: Anchor,
): Promise<unknown> {
  return session.request("eth_call", [
    { to, data },
    { blockHash: anchor.hash, requireCanonical: true },
  ]);
}

function cooldown(
  value: unknown,
  observedAtMs: number,
): Readonly<{
  readonly sharesBaseUnits: string;
  readonly status: "none" | "cooling-down" | "withdrawal-window" | "expired";
}> {
  if (typeof value !== "string" || !THREE_WORDS.test(value))
    throw new Error("status");
  const cooldownEnd = BigInt(`0x${value.slice(2, 66)}`);
  const windowEnd = BigInt(`0x${value.slice(66, 130)}`);
  const shares = BigInt(`0x${value.slice(130, 194)}`);
  if (windowEnd < cooldownEnd || !Number.isSafeInteger(observedAtMs)) {
    throw new Error("status");
  }
  const nowSeconds = BigInt(Math.floor(observedAtMs / 1_000));
  return Object.freeze({
    sharesBaseUnits: shares.toString(),
    status:
      shares === 0n
        ? "none"
        : nowSeconds < cooldownEnd
          ? "cooling-down"
          : nowSeconds <= windowEnd
            ? "withdrawal-window"
            : "expired",
  });
}

/**
 * Builds one fixed-catalog, anchored, non-confirmable Earn preflight.  It is
 * intentionally a post-gate test/qualification seam: production execution
 * remains rejected by the independent literal-false entrypoint.
 */
export async function buildAdmittedEarnWorkflowPreflight(
  database: SQLiteDatabase,
  rpc: RpcPort,
  request: EarnWorkflowRequest,
  profile: EarnWorkflowProfile,
  nowMs: () => number = Date.now,
  requiredAnchor?: EarnWorkflowRequiredAnchor,
  options: EarnWorkflowCoordinatorOptions = {},
): Promise<EarnWorkflowPreflight> {
  assertActive(options.signal);
  const initial = await readAuthority(database, rpc);
  assertActive(options.signal);
  const observedAtMs = nowMs();
  const step = deriveEarnWorkflowStep(request, initial.accountAddress, profile);
  const variant = getEarnVariant(step.vaultId, step.variantId);
  if (!variant) fail("invalid-request");
  // Position, cooldown, and ERC-4626 capacity are properties of the fixed
  // vault variant, never of a zap/periphery target used for one action.
  const observationTarget = variant.address;
  let session: RpcReadSession | undefined;
  const cancel = () => {
    try {
      session?.close();
    } catch {
      /* best effort */
    }
    try {
      rpc.cancelPending();
    } catch {
      /* best effort */
    }
  };
  options.signal?.addEventListener("abort", cancel, { once: true });
  try {
    session = await rpc.openReadSession(METHODS);
    assertActive(options.signal);
    const anchor = requiredAnchor
      ? parseAnchor(
          await session.request("eth_getBlockByNumber", [
            requiredAnchor.number,
            false,
          ]),
        )
      : parseAnchor(
          await session.request("eth_getBlockByNumber", ["latest", false]),
        );
    if (
      requiredAnchor &&
      (anchor.number !== requiredAnchor.number ||
        anchor.hash !== requiredAnchor.hash)
    ) {
      fail("anchor-changed");
    }
    assertActive(options.signal);
    const approval = step.approval;
    const [
      allowanceValue,
      sharesValue,
      maxDepositValue,
      maxWithdrawValue,
      maxRedeemValue,
      simulation,
    ] = await Promise.all([
      approval
        ? atAnchor(
            session,
            approval.token,
            call2(ALLOWANCE, initial.accountAddress, approval.spender),
            anchor,
          )
        : Promise.resolve(null),
      atAnchor(
        session,
        observationTarget,
        call1(BALANCE_OF, initial.accountAddress),
        anchor,
      ),
      atAnchor(
        session,
        observationTarget,
        call1(MAX_DEPOSIT, initial.accountAddress),
        anchor,
      ),
      atAnchor(
        session,
        observationTarget,
        call1(MAX_WITHDRAW, initial.accountAddress),
        anchor,
      ),
      atAnchor(
        session,
        observationTarget,
        call1(MAX_REDEEM, initial.accountAddress),
        anchor,
      ),
      atAnchor(session, step.target, step.data, anchor),
    ]);
    assertActive(options.signal);
    if (
      typeof simulation !== "string" ||
      !/^0x(?:[0-9a-f]{2})*$/u.test(simulation)
    ) {
      throw new Error("simulation");
    }
    const cooldownEvidence =
      step.variantId === "locked"
        ? await atAnchor(
            session,
            observationTarget,
            call1(GET_COOLDOWN_STATUS, initial.accountAddress),
            anchor,
          )
        : undefined;
    assertActive(options.signal);
    const canonical = parseAnchor(
      await session.request("eth_getBlockByNumber", [anchor.number, false]),
    );
    assertActive(options.signal);
    if (canonical.hash !== anchor.hash) fail("anchor-changed");
    const chainId = await session.request("eth_chainId", []);
    assertActive(options.signal);
    if (chainId !== "0x1") fail("network-changed");
    const final = await readAuthority(database, rpc);
    if (JSON.stringify(initial) !== JSON.stringify(final))
      fail("authority-changed");
    const parsedCooldown =
      cooldownEvidence === undefined
        ? undefined
        : cooldown(cooldownEvidence, observedAtMs);
    return createEarnWorkflowPreflight(
      request,
      profile,
      {
        phase: "earn-workflow-fresh-evidence",
        observedAtMs,
        expiresAtMs: observedAtMs + 60_000,
        authority: initial,
        finalAuthority: final,
        anchor,
        allowance:
          approval && allowanceValue !== null
            ? {
                token: approval.token,
                spender: approval.spender,
                owner: initial.accountAddress,
                valueBaseUnits: word(allowanceValue),
              }
            : null,
        position: {
          variantSharesBaseUnits: word(sharesValue),
          cooldownSharesBaseUnits: parsedCooldown?.sharesBaseUnits ?? "0",
          cooldownStatus: parsedCooldown?.status ?? "none",
        },
        capacity: {
          maxDepositBaseUnits: word(maxDepositValue),
          maxWithdrawBaseUnits: word(maxWithdrawValue),
          maxRedeemBaseUnits: word(maxRedeemValue),
        },
        simulation: {
          from: initial.accountAddress,
          target: step.target,
          data: step.data,
          blockHash: anchor.hash,
          succeeded: true,
        },
      },
      nowMs,
    );
  } catch (error) {
    if (error instanceof EarnWorkflowCoordinatorError) throw error;
    return fail("rpc-failed");
  } finally {
    options.signal?.removeEventListener("abort", cancel);
    try {
      session?.close();
    } catch {
      // The evidence is never returned on an RPC failure.
    }
  }
}
