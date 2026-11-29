import type { RpcReferenceBlock } from "../ports/rpc";
import { MAX_CONTRACT_RUNTIME_CODE_BYTES } from "./contractCallLimits";

const QUANTITY = /^0x(?:0|[1-9a-f][0-9a-f]{0,63})$/;
const HASH = /^0x[0-9a-f]{64}$/;
const DATA = /^0x(?:[0-9a-f]{2})*$/;
const MAX_RETURN_DATA_BYTES = 8 * 1_024;
const MAX_SIMULATION_LOGS = 256;
const MAX_PREVIEW_TOKENS = 8;
const TRANSFER_TOPIC =
  "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const TOPIC_ADDRESS = /^0x0{24}[0-9a-f]{40}$/;
const TOKEN_ADDRESS = /^0x[0-9a-f]{40}$/;
const NATIVE_TRACE_ADDRESS = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
const NATIVE_PROTOCOL_ADDRESS = "0xfffffffffffffffffffffffffffffffffffffffe";
const MAX_UINT256 = (1n << 256n) - 1n;

export interface SimulatedTokenChange {
  readonly token: string;
  readonly delta: string;
}

export interface SimulatedBalanceChanges {
  readonly tokens: readonly SimulatedTokenChange[];
  readonly omittedTokenChanges?: number;
  /** Net native transfers observed in the trace, excluding the network fee. */
  readonly nativeDelta?: string;
}

export function parseRpcReferenceBlock(
  number: unknown,
  hash: unknown,
): RpcReferenceBlock {
  if (
    typeof number !== "string" ||
    !/^0x(?:0|[1-9a-f][0-9a-f]{0,15})$/.test(number) ||
    typeof hash !== "string" ||
    !HASH.test(hash)
  ) {
    throw new Error("Invalid RPC reference block");
  }
  return Object.freeze({ number, hash });
}

export function matchesRpcReferenceBlock(
  block: unknown,
  reference: RpcReferenceBlock,
): boolean {
  try {
    const { numberText, hash } = parseRpcBlockAnchor(block);
    return numberText === reference.number && hash === reference.hash;
  } catch {
    return false;
  }
}

export function anchoredStateSelector(blockHash: string) {
  return Object.freeze({ blockHash, requireCanonical: true as const });
}

function isQuantity(value: unknown): value is `0x${string}` {
  return typeof value === "string" && QUANTITY.test(value);
}

export function parseRpcQuantity(candidate: unknown): bigint {
  if (!isQuantity(candidate)) throw new Error("Invalid RPC quantity");
  return BigInt(candidate);
}

export function captureRpcRecord(candidate: unknown): Record<string, unknown> {
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
    throw new Error("Invalid RPC block");
  }
  const prototype = Object.getPrototypeOf(candidate);
  const keys = Reflect.ownKeys(candidate);
  if (
    (prototype !== Object.prototype && prototype !== null) ||
    keys.length > 128 ||
    keys.some((key) => typeof key !== "string")
  ) {
    throw new Error("Invalid RPC block");
  }
  const record: Record<string, unknown> = Object.create(null);
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(candidate, key);
    if (!descriptor?.enumerable || !("value" in descriptor)) {
      throw new Error("Invalid RPC block");
    }
    record[key as string] = descriptor.value;
  }
  return record;
}

export function parseRpcBlockAnchor(candidate: unknown) {
  const { number: numberText, hash } = captureRpcRecord(candidate);
  if (!isQuantity(numberText) || typeof hash !== "string" || !HASH.test(hash)) {
    throw new Error("Invalid RPC block");
  }
  return Object.freeze({
    number: BigInt(numberText),
    numberText,
    hash: hash as `0x${string}`,
  });
}

function captureRpcArray(
  candidate: unknown,
  expectedLength: number | undefined,
  maximumLength: number,
): readonly unknown[] {
  try {
    if (
      !Array.isArray(candidate) ||
      Object.getPrototypeOf(candidate) !== Array.prototype
    ) {
      throw new Error("array");
    }
    const lengthDescriptor = Object.getOwnPropertyDescriptor(
      candidate,
      "length",
    );
    if (
      !lengthDescriptor ||
      lengthDescriptor.enumerable ||
      !("value" in lengthDescriptor) ||
      !Number.isSafeInteger(lengthDescriptor.value) ||
      lengthDescriptor.value < 0 ||
      lengthDescriptor.value > maximumLength ||
      (expectedLength !== undefined &&
        lengthDescriptor.value !== expectedLength)
    ) {
      throw new Error("array");
    }
    const length = lengthDescriptor.value as number;
    const keys = Reflect.ownKeys(candidate);
    if (
      keys.length !== length + 1 ||
      keys.some(
        (key) =>
          key !== "length" &&
          (typeof key !== "string" ||
            !/^(?:0|[1-9][0-9]*)$/.test(key) ||
            Number(key) >= length),
      )
    ) {
      throw new Error("array");
    }
    const captured: unknown[] = [];
    for (let index = 0; index < length; index += 1) {
      const descriptor = Object.getOwnPropertyDescriptor(
        candidate,
        String(index),
      );
      if (!descriptor?.enumerable || !("value" in descriptor)) {
        throw new Error("array");
      }
      captured.push(descriptor.value);
    }
    return Object.freeze(captured);
  } catch {
    throw new Error("Invalid RPC result");
  }
}

/** Net transfers involving the signer. Event and trace data are advisory. */
function simulatedBalanceChanges(
  logs: readonly unknown[],
  account: string,
): SimulatedBalanceChanges {
  const accountTopic = "0x" + account.slice(2).toLowerCase().padStart(64, "0");
  const balances = new Map<string, bigint>();
  for (const log of logs) {
    try {
      const { address, topics, data, removed } = captureRpcRecord(log);
      if (
        removed === true ||
        typeof address !== "string" ||
        !TOKEN_ADDRESS.test(address) ||
        typeof data !== "string" ||
        data.length !== 66 ||
        !HASH.test(data)
      )
        continue;
      const [signature, from, to] = captureRpcArray(topics, 3, 3);
      if (
        signature !== TRANSFER_TOPIC ||
        typeof from !== "string" ||
        !TOPIC_ADDRESS.test(from) ||
        typeof to !== "string" ||
        !TOPIC_ADDRESS.test(to) ||
        (from === accountTopic) === (to === accountTopic)
      )
        continue;
      const delta = BigInt(data) * (from === accountTopic ? -1n : 1n);
      balances.set(address, (balances.get(address) ?? 0n) + delta);
    } catch {
      // An unrelated or malformed event does not invalidate the signing proof.
    }
  }
  // Some clients return both EIP-7708 logs and their legacy synthetic traces.
  const nativeDelta =
    balances.get(NATIVE_PROTOCOL_ADDRESS) ?? balances.get(NATIVE_TRACE_ADDRESS);
  balances.delete(NATIVE_PROTOCOL_ADDRESS);
  balances.delete(NATIVE_TRACE_ADDRESS);
  const tokens = [...balances].filter(
    ([, delta]) =>
      delta !== 0n && delta >= -MAX_UINT256 && delta <= MAX_UINT256,
  );
  const omittedTokenChanges = tokens.length - MAX_PREVIEW_TOKENS;
  return Object.freeze({
    tokens: Object.freeze(
      tokens
        .sort((left, right) => Number(left[1] > 0n) - Number(right[1] > 0n))
        .slice(0, MAX_PREVIEW_TOKENS)
        .map(([token, delta]) =>
          Object.freeze({ token, delta: delta.toString() }),
        ),
    ),
    ...(omittedTokenChanges > 0 && { omittedTokenChanges }),
    ...(nativeDelta !== undefined &&
      nativeDelta >= -MAX_UINT256 &&
      nativeDelta <= MAX_UINT256 && {
        nativeDelta: nativeDelta.toString(),
      }),
  });
}

/** Keep execution evidence separate from any preview derived from the same call. */
export function parseRpcTransactionSimulation(
  candidate: unknown,
  creation = false,
  previewAccount?: string,
) {
  const returnLimit = creation
    ? MAX_CONTRACT_RUNTIME_CODE_BYTES
    : MAX_RETURN_DATA_BYTES;
  const blocks = captureRpcArray(candidate, 1, 1);
  const block = captureRpcRecord(blocks[0]);
  const { hash, parentHash, number } = block;
  if (
    typeof hash !== "string" ||
    hash.length !== 66 ||
    !HASH.test(hash) ||
    typeof parentHash !== "string" ||
    parentHash.length !== 66 ||
    !HASH.test(parentHash)
  ) {
    throw new Error("Invalid simulation block");
  }
  const calls = captureRpcArray(block.calls, 1, 1);
  const call = captureRpcRecord(calls[0]);
  const logs = captureRpcArray(call.logs, undefined, MAX_SIMULATION_LOGS);
  if (
    call.status !== "0x1" ||
    typeof call.returnData !== "string" ||
    call.returnData.length > returnLimit * 2 + 2 ||
    !DATA.test(call.returnData)
  ) {
    throw new Error("Invalid simulation result");
  }
  return Object.freeze({
    blockNumber: `0x${parseRpcQuantity(number).toString(16)}`,
    blockHash: hash,
    parentHash,
    gasUsed: `0x${parseRpcQuantity(call.gasUsed).toString(16)}`,
    callCount: 1 as const,
    succeeded: true as const,
    balanceChanges: previewAccount
      ? simulatedBalanceChanges(logs, previewAccount)
      : undefined,
  });
}
