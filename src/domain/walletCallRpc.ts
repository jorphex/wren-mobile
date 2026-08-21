import { getAddress, ZeroAddress } from "ethers";

import { MAX_WALLET_CALL_STATUS_ID_BYTES } from "./walletCallStatus";

export const MAX_WALLET_CALL_CAPABILITY_CHAINS = 32;

const QUANTITY = /^0x(?:0|[1-9a-f][0-9a-f]*)$/;
const MAX_CHAIN_ID = (1n << 256n) - 1n;

export class WalletCallRpcError extends Error {
  constructor(readonly code: "invalid-params" | "unauthorized") {
    super(code);
    this.name = "WalletCallRpcError";
  }
}

function fail(code: WalletCallRpcError["code"]): never {
  throw new WalletCallRpcError(code);
}

function exactArray(
  candidate: unknown,
  minimum: number,
  maximum: number,
): readonly unknown[] {
  try {
    if (
      !Array.isArray(candidate) ||
      Object.getPrototypeOf(candidate) !== Array.prototype ||
      candidate.length < minimum ||
      candidate.length > maximum ||
      Reflect.ownKeys(candidate).length !== candidate.length + 1
    ) {
      fail("invalid-params");
    }
    for (let index = 0; index < candidate.length; index += 1) {
      const descriptor = Object.getOwnPropertyDescriptor(
        candidate,
        String(index),
      );
      if (!descriptor?.enumerable || !("value" in descriptor)) {
        fail("invalid-params");
      }
    }
    return candidate;
  } catch (error) {
    if (error instanceof WalletCallRpcError) throw error;
    fail("invalid-params");
  }
}

function validUnicode(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const unit = value.charCodeAt(index);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (next < 0xdc00 || next > 0xdfff) return false;
      index += 1;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      return false;
    }
  }
  return true;
}

export function parseWalletCallStatusParams(candidate: unknown): string {
  const params = exactArray(candidate, 1, 1);
  const id = params[0];
  if (typeof id !== "string" || id.length === 0 || !validUnicode(id)) {
    fail("invalid-params");
  }
  try {
    if (new TextEncoder().encode(id).length > MAX_WALLET_CALL_STATUS_ID_BYTES) {
      fail("invalid-params");
    }
  } catch (error) {
    if (error instanceof WalletCallRpcError) throw error;
    fail("invalid-params");
  }
  return id;
}

export interface WalletCallCapabilitiesQuery {
  readonly address: string;
  readonly chainIds: readonly `0x${string}`[] | undefined;
}

function chainQuantity(candidate: unknown): `0x${string}` {
  if (
    typeof candidate !== "string" ||
    candidate.length > 66 ||
    !QUANTITY.test(candidate)
  ) {
    fail("invalid-params");
  }
  try {
    if (BigInt(candidate) === 0n || BigInt(candidate) > MAX_CHAIN_ID) {
      fail("invalid-params");
    }
  } catch (error) {
    if (error instanceof WalletCallRpcError) throw error;
    fail("invalid-params");
  }
  return candidate as `0x${string}`;
}

export function parseWalletCallCapabilitiesParams(
  candidate: unknown,
  approvedAddress: string,
): WalletCallCapabilitiesQuery {
  const params = exactArray(candidate, 1, 2);
  let address: string;
  try {
    if (typeof params[0] !== "string") fail("invalid-params");
    address = getAddress(params[0]);
  } catch (error) {
    if (error instanceof WalletCallRpcError) throw error;
    fail("invalid-params");
  }
  if (address === ZeroAddress) fail("invalid-params");
  let selectedAddress: string;
  try {
    selectedAddress = getAddress(approvedAddress);
  } catch {
    fail("unauthorized");
  }
  if (address.toLowerCase() !== selectedAddress.toLowerCase()) {
    fail("unauthorized");
  }
  if (params.length === 1) {
    return Object.freeze({ address, chainIds: undefined });
  }
  const rawChainIds = exactArray(
    params[1],
    0,
    MAX_WALLET_CALL_CAPABILITY_CHAINS,
  );
  const chainIds = rawChainIds.map(chainQuantity);
  if (new Set(chainIds).size !== chainIds.length) fail("invalid-params");
  return Object.freeze({ address, chainIds: Object.freeze(chainIds) });
}

export function walletCallCapabilitiesResult(
  approvedEip155Chains: readonly string[],
  query: WalletCallCapabilitiesQuery,
): Readonly<
  Record<
    `0x${string}`,
    Readonly<{ atomic: Readonly<{ status: "unsupported" }> }>
  >
> {
  const requested = query.chainIds ? new Set(query.chainIds) : undefined;
  const entries: [
    `0x${string}`,
    Readonly<{ atomic: Readonly<{ status: "unsupported" }> }>,
  ][] = [];
  for (const chain of approvedEip155Chains) {
    const match = /^eip155:([1-9][0-9]*)$/.exec(chain);
    if (!match?.[1]) continue;
    const quantity = `0x${BigInt(match[1]).toString(16)}` as const;
    if (requested && !requested.has(quantity)) continue;
    entries.push([
      quantity,
      Object.freeze({
        atomic: Object.freeze({ status: "unsupported" as const }),
      }),
    ]);
  }
  entries.sort(([left], [right]) =>
    BigInt(left) < BigInt(right) ? -1 : BigInt(left) > BigInt(right) ? 1 : 0,
  );
  return Object.freeze(Object.fromEntries(entries)) as Readonly<
    Record<
      `0x${string}`,
      Readonly<{ atomic: Readonly<{ status: "unsupported" }> }>
    >
  >;
}
