import {
  createSecretAccount,
  createWatchOnlyAccount,
  type Account,
} from "../domain/account";
import { createEvmChain, type EvmChainConfig } from "../domain/chain";

const WATCH_ACCOUNT_KEYS = Object.freeze(["id", "type", "address"]);
const SECRET_ACCOUNT_KEYS = Object.freeze([
  "id",
  "type",
  "address",
  "vaultId",
  "derivationPath",
]);
const CHAIN_KEYS = Object.freeze([
  "id",
  "name",
  "nativeCurrency",
  "rpcEndpoints",
  "source",
  "enabled",
  "testnet",
]);
const CURRENCY_KEYS = Object.freeze(["name", "symbol", "decimals"]);
const ENDPOINT_KEYS = Object.freeze(["id", "url", "enabled"]);
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

type ExactRecord = Record<string, unknown>;

function captureRecord(input: unknown, maximumKeys = 16): ExactRecord {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("invalid public read authority");
  }
  const prototype = Object.getPrototypeOf(input);
  const keys = Reflect.ownKeys(input);
  if (
    (prototype !== Object.prototype && prototype !== null) ||
    keys.length > maximumKeys ||
    keys.some((key) => typeof key !== "string")
  ) {
    throw new Error("invalid public read authority");
  }
  const captured = Object.create(null) as ExactRecord;
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(input, key);
    if (!descriptor?.enumerable || !("value" in descriptor)) {
      throw new Error("invalid public read authority");
    }
    captured[key as string] = descriptor.value;
  }
  return captured;
}

function requireExactKeys(
  record: ExactRecord,
  expected: readonly string[],
): void {
  const keys = Object.keys(record);
  if (
    keys.length !== expected.length ||
    keys.some((key) => !expected.includes(key))
  ) {
    throw new Error("invalid public read authority");
  }
}

function captureEndpointArray(input: unknown): readonly unknown[] {
  if (!Array.isArray(input)) throw new Error("invalid public read authority");
  if (Object.getPrototypeOf(input) !== Array.prototype) {
    throw new Error("invalid public read authority");
  }
  const lengthDescriptor = Object.getOwnPropertyDescriptor(input, "length");
  if (
    !lengthDescriptor ||
    lengthDescriptor.enumerable ||
    !("value" in lengthDescriptor) ||
    !Number.isSafeInteger(lengthDescriptor.value) ||
    lengthDescriptor.value < 1 ||
    lengthDescriptor.value > 5
  ) {
    throw new Error("invalid public read authority");
  }
  const length = lengthDescriptor.value as number;
  const keys = Reflect.ownKeys(input);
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
    throw new Error("invalid public read authority");
  }
  const captured: unknown[] = [];
  for (let index = 0; index < length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(input, String(index));
    if (!descriptor?.enumerable || !("value" in descriptor)) {
      throw new Error("invalid public read authority");
    }
    captured.push(descriptor.value);
  }
  return Object.freeze(captured);
}

/** Rebuilds one exact nonzero public account authority without ordinary reads. */
export function revalidatePublicReadAccount(candidate: unknown): Account {
  const captured = captureRecord(candidate);
  if (captured.type === "watch") {
    requireExactKeys(captured, WATCH_ACCOUNT_KEYS);
    if (typeof captured.address !== "string") {
      throw new Error("invalid public read authority");
    }
    const canonical = createWatchOnlyAccount(captured.address);
    if (
      captured.id !== canonical.id ||
      captured.address !== canonical.address ||
      canonical.address === ZERO_ADDRESS
    ) {
      throw new Error("invalid public read authority");
    }
    return canonical;
  }
  requireExactKeys(captured, SECRET_ACCOUNT_KEYS);
  if (
    (captured.type !== "seed" && captured.type !== "private-key") ||
    typeof captured.address !== "string" ||
    typeof captured.vaultId !== "string" ||
    (captured.derivationPath !== null &&
      typeof captured.derivationPath !== "string")
  ) {
    throw new Error("invalid public read authority");
  }
  const canonical = createSecretAccount({
    type: captured.type,
    address: captured.address,
    vaultId: captured.vaultId,
    derivationPath: captured.derivationPath,
  });
  if (
    captured.id !== canonical.id ||
    captured.address !== canonical.address ||
    canonical.address === ZERO_ADDRESS ||
    captured.vaultId !== canonical.vaultId ||
    captured.derivationPath !== canonical.derivationPath
  ) {
    throw new Error("invalid public read authority");
  }
  return canonical;
}

/** Rebuilds the complete exact chain and endpoint authority for a public read. */
export function revalidatePublicReadChain(candidate: unknown): EvmChainConfig {
  const captured = captureRecord(candidate);
  const hasExplorer = Object.hasOwn(captured, "explorer");
  requireExactKeys(
    captured,
    hasExplorer ? [...CHAIN_KEYS, "explorer"] : CHAIN_KEYS,
  );
  const currency = captureRecord(captured.nativeCurrency);
  requireExactKeys(currency, CURRENCY_KEYS);
  const endpoints = captureEndpointArray(captured.rpcEndpoints).map(
    (candidateEndpoint) => {
      const endpoint = captureRecord(candidateEndpoint);
      requireExactKeys(endpoint, ENDPOINT_KEYS);
      return endpoint;
    },
  );
  const canonical = createEvmChain({
    id: captured.id as string,
    name: captured.name as string,
    nativeCurrency: currency as unknown as EvmChainConfig["nativeCurrency"],
    rpcEndpoints: endpoints as unknown as EvmChainConfig["rpcEndpoints"],
    source: captured.source as EvmChainConfig["source"],
    enabled: captured.enabled as boolean,
    testnet: captured.testnet as boolean,
    ...(hasExplorer ? { explorer: captured.explorer as string } : {}),
  });
  if (
    canonical.id !== captured.id ||
    canonical.name !== captured.name ||
    canonical.source !== captured.source ||
    canonical.enabled !== captured.enabled ||
    canonical.enabled !== true ||
    canonical.testnet !== captured.testnet ||
    canonical.nativeCurrency.name !== currency.name ||
    canonical.nativeCurrency.symbol !== currency.symbol ||
    canonical.nativeCurrency.decimals !== currency.decimals ||
    (hasExplorer
      ? canonical.explorer !== captured.explorer
      : canonical.explorer !== undefined) ||
    canonical.rpcEndpoints.length !== endpoints.length ||
    canonical.rpcEndpoints.some((endpoint, index) => {
      const capturedEndpoint = endpoints[index];
      return (
        endpoint.id !== capturedEndpoint?.id ||
        endpoint.url !== capturedEndpoint.url ||
        endpoint.enabled !== capturedEndpoint.enabled
      );
    })
  ) {
    throw new Error("invalid public read authority");
  }
  return canonical;
}
