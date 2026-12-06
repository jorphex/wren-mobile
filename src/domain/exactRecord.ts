/**
 * Shared immutable-boundary primitives for domain value validation.
 *
 * Captures plain-object own enumerable data properties into a null-prototype
 * record while mapping hostile Proxy traps and accessors through `onError`.
 */
export function captureExactRecord(
  candidate: unknown,
  allowedKeys: readonly string[] | ReadonlySet<string>,
  onError: () => never,
  options?: { readonly requiredKeys?: readonly string[] },
): Record<string, unknown> {
  if (!candidate || typeof candidate !== "object") {
    onError();
  }
  const allowed =
    allowedKeys instanceof Set ? allowedKeys : new Set<string>(allowedKeys);
  let isArray: boolean;
  let prototype: unknown;
  let ownKeys: (string | symbol)[];
  try {
    isArray = Array.isArray(candidate);
    prototype = Object.getPrototypeOf(candidate);
    ownKeys = Reflect.ownKeys(candidate);
  } catch {
    onError();
  }
  if (isArray || (prototype !== Object.prototype && prototype !== null)) {
    onError();
  }
  const required = options?.requiredKeys;
  if (!required && ownKeys.length !== allowed.size) {
    onError();
  }
  if (ownKeys.some((key) => typeof key !== "string" || !allowed.has(key))) {
    onError();
  }
  const output = Object.create(null) as Record<string, unknown>;
  for (const key of ownKeys) {
    let descriptor: PropertyDescriptor | undefined;
    try {
      descriptor = Object.getOwnPropertyDescriptor(candidate, key);
    } catch {
      onError();
    }
    if (!descriptor?.enumerable || !("value" in descriptor)) {
      onError();
    }
    output[key as string] = descriptor.value;
  }
  if (required) {
    for (const key of required) {
      if (!(key in output)) {
        onError();
      }
    }
  }
  return output;
}

/** Recursively freezes an owned object or array graph in place. */
export function deepFreeze<T>(value: T): T {
  if (typeof value !== "object" || value === null || Object.isFrozen(value)) {
    return value;
  }
  Object.freeze(value);
  if (Array.isArray(value)) {
    for (const item of value) {
      deepFreeze(item);
    }
  } else {
    for (const key of Reflect.ownKeys(value)) {
      deepFreeze((value as Record<PropertyKey, unknown>)[key]);
    }
  }
  return value;
}

/** Deterministic sorted-key JSON encoding for domain fingerprints and commitments. */
export function canonicalJson(value: unknown): string {
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "number" ||
    typeof value === "string"
  ) {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort((left, right) =>
      left < right ? -1 : left > right ? 1 : 0,
    );
    return `{${keys
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
      .join(",")}}`;
  }
  throw new TypeError("Unsupported canonical JSON value");
}
