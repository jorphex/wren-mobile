const QUANTITY = /^0x(?:0|[1-9a-f][0-9a-f]{0,63})$/;
const HASH = /^0x[0-9a-f]{64}$/;

function isQuantity(value: unknown): value is `0x${string}` {
  return typeof value === "string" && QUANTITY.test(value);
}

export function parseRpcQuantity(candidate: unknown): bigint {
  if (!isQuantity(candidate)) throw new Error("Invalid RPC quantity");
  return BigInt(candidate);
}

export function parseRpcBlockAnchor(candidate: unknown) {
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
  const { number: numberText, hash } = record;
  if (!isQuantity(numberText) || typeof hash !== "string" || !HASH.test(hash)) {
    throw new Error("Invalid RPC block");
  }
  return Object.freeze({
    number: BigInt(numberText),
    numberText,
    hash: hash as `0x${string}`,
  });
}
