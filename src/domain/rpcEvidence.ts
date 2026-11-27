import type { RpcReferenceBlock } from "../ports/rpc";
import { MAX_CONTRACT_RUNTIME_CODE_BYTES } from "./contractCallLimits";

const QUANTITY = /^0x(?:0|[1-9a-f][0-9a-f]{0,63})$/;
const HASH = /^0x[0-9a-f]{64}$/;
const DATA = /^0x(?:[0-9a-f]{2})*$/;
const MAX_RETURN_DATA_BYTES = 8 * 1_024;
const MAX_SIMULATION_LOGS = 256;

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

/** Validate and discard simulation logs and returned bytes before using the proof. */
export function parseRpcTransactionSimulation(
  candidate: unknown,
  creation = false,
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
  captureRpcArray(call.logs, undefined, MAX_SIMULATION_LOGS);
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
  });
}
