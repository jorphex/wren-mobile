import { getAddress } from "ethers";
import { cancelResponseBody, readJsonBody } from "../readJsonBody";

import {
  ACTIVE_EARN_CATALOG,
  EARN_CATALOG_VERSION,
  getEarnVariants,
  type EarnCatalogDefinition,
  type EarnCompanionPolicy,
  type EarnVariantId,
} from "../../domain/earn";
import type {
  EarnCatalogMetadataEvidence,
  EarnCatalogMetadataPort,
  EarnCatalogMetadataReason,
  EarnCatalogMetadataTransport,
  EarnProductMetadataEvidence,
  EarnVariantMetadataEvidence,
  UntrustedEarnApyObservation,
  UntrustedEarnVaultObservation,
} from "../../ports/earnCatalogMetadata";

export const YEARN_KONG_VAULT_LIST_URL =
  "https://kong.yearn.fi/api/rest/list/vaults" as const;
export const YEARN_KONG_TIMEOUT_MS = 15_000;
export const YEARN_KONG_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
export const YEARN_KONG_MAX_ROWS = 20_000;

const MAX_JSON_DEPTH = 32;
const MAX_JSON_NODES = 100_000;
const MAX_OBJECT_KEYS = 256;
const MAX_NESTED_ARRAY_LENGTH = 1_024;
const MAX_STRING_LENGTH = 16_384;
const MAX_DATE_MILLISECONDS = 8_640_000_000_000_000;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const UNSAFE_TEXT = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;

const REQUEST_HEADERS = Object.freeze({ accept: "application/json" });
const defaultTransport: EarnCatalogMetadataTransport = Object.freeze({
  fetch: (url: string, init: RequestInit) => fetch(url, init),
});

export type KongCatalogFailureCode =
  | "configuration"
  | "timeout"
  | "cancelled"
  | "transport"
  | "http"
  | "body-too-large"
  | "malformed";

/** Deliberately coarse: HTTP status, endpoint details, and remote text stay local. */
export class KongCatalogAdapterError extends Error {
  constructor(readonly code: KongCatalogFailureCode) {
    super("Yearn catalog metadata is unavailable");
    this.name = "KongCatalogAdapterError";
  }
}

export interface KongCatalogAdapterOptions {
  readonly transport?: EarnCatalogMetadataTransport;
  readonly now?: () => number;
  /** Testable deadline that may only tighten the production maximum. */
  readonly timeoutMs?: number;
}

interface KongAssetRow {
  readonly address: string;
  readonly name: string;
  readonly symbol: string;
  readonly decimals: number;
}

interface KongRow {
  readonly chainId: number;
  readonly address: string;
  readonly name: string;
  readonly symbol: string;
  readonly kind: string | null;
  readonly origin: string | undefined;
  readonly inclusionIsYearn: boolean | undefined;
  readonly isHidden: boolean | undefined;
  readonly isRetired: boolean | undefined;
  readonly isHighlighted: boolean | undefined;
  readonly asset: KongAssetRow;
  readonly decimals: number;
  readonly tvl: number;
  readonly riskLevel: number | null;
  readonly performanceFeeBps: number;
  readonly managementFeeBps: number;
  readonly inceptionTime: number | null;
  readonly apy: UntrustedEarnApyObservation;
}

interface SelectedRow {
  readonly count: number;
  readonly row: KongRow | null;
}

function adapterFail(code: KongCatalogFailureCode): never {
  throw new KongCatalogAdapterError(code);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function requireString(
  value: unknown,
  maximum: number,
  allowEmpty = false,
): string {
  if (
    typeof value !== "string" ||
    (!allowEmpty && value.length === 0) ||
    value.length > maximum * 4 + 32 ||
    Array.from(value).length > maximum ||
    UNSAFE_TEXT.test(value) ||
    Array.from(value).some((character) => {
      const codePoint = character.codePointAt(0) ?? 0;
      return (
        (codePoint >= 0xfdd0 && codePoint <= 0xfdef) ||
        (codePoint & 0xffff) === 0xfffe ||
        (codePoint & 0xffff) === 0xffff
      );
    })
  ) {
    throw new Error("invalid string");
  }
  return value;
}

function requireInteger(
  value: unknown,
  minimum: number,
  maximum: number,
): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < minimum ||
    value > maximum
  ) {
    throw new Error("invalid integer");
  }
  return value;
}

function requireFiniteNonnegative(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new Error("invalid number");
  }
  return value;
}

function optionalBoolean(value: unknown): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "boolean") throw new Error("invalid boolean");
  return value;
}

function optionalRate(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  const rate = requireFiniteNonnegative(value);
  if (rate > 1_000_000) throw new Error("invalid rate");
  return rate;
}

function optionalPerformance(
  value: unknown,
): Record<string, unknown> | undefined {
  if (value === undefined || value === null) return undefined;
  if (!isRecord(value)) throw new Error("invalid performance");
  return value;
}

function resolveApy(
  row: Record<string, unknown>,
  variantId: EarnVariantId,
): UntrustedEarnApyObservation {
  const performance = optionalPerformance(row.performance);
  if (variantId === "staked") {
    // Yearn's staked yBOLD estimate picks the higher of weekly net and net oracle APY.
    const weeklyNet = optionalRate(
      optionalPerformance(performance?.historical)?.weeklyNet,
    );
    const oracleNet = optionalRate(
      optionalPerformance(performance?.oracle)?.netAPY,
    );
    if (weeklyNet !== null || oracleNet !== null) {
      return Object.freeze({
        value: Math.max(weeklyNet ?? 0, oracleNet ?? 0),
        label: "Est. APY" as const,
        source: "yearn-ybold-estimate",
      });
    }
  }

  const estimated = optionalPerformance(performance?.estimated);
  if (estimated) {
    const value = optionalRate(estimated.apy);
    if (value !== null) {
      const components = estimated.components;
      if (
        components !== undefined &&
        components !== null &&
        !isRecord(components)
      ) {
        throw new Error("invalid performance components");
      }
      const baseValue = isRecord(components)
        ? optionalRate(components.katanaNativeYield)
        : null;
      const appRewardsValue = isRecord(components)
        ? optionalRate(components.katanaAppRewardsAPR)
        : null;
      return Object.freeze({
        value,
        label: "Est. APY" as const,
        source:
          estimated.type === undefined
            ? "estimated"
            : requireString(estimated.type, 64),
        ...(baseValue === null ? {} : { baseValue }),
        ...(appRewardsValue === null ? {} : { appRewardsValue }),
      });
    }
  }

  const oracle = optionalPerformance(performance?.oracle);
  if (oracle) {
    const value = optionalRate(oracle.netAPY) ?? optionalRate(oracle.apy);
    if (value !== null) {
      return Object.freeze({
        value,
        label: "Est. APY" as const,
        source: "oracle",
      });
    }
  }

  const historical = optionalPerformance(performance?.historical);
  if (historical) {
    const value =
      optionalRate(historical.monthlyNet) ?? optionalRate(historical.weeklyNet);
    if (value !== null) {
      return Object.freeze({
        value,
        label: "Historical APY" as const,
        source: "historical",
      });
    }
  }
  return Object.freeze({
    value: null,
    label: "Unavailable" as const,
    source: "unavailable",
  });
}

function parseKongRow(value: unknown, variantId: EarnVariantId): KongRow {
  if (!isRecord(value)) throw new Error("invalid row");
  const asset = value.asset;
  if (!isRecord(asset)) throw new Error("invalid asset");
  const inclusion = value.inclusion;
  if (inclusion !== undefined && inclusion !== null && !isRecord(inclusion)) {
    throw new Error("invalid inclusion");
  }
  const fees = value.fees;
  if (fees !== undefined && fees !== null && !isRecord(fees)) {
    throw new Error("invalid fees");
  }

  const address = requireString(value.address, 42);
  const assetAddress = requireString(asset.address, 42);
  if (!ADDRESS.test(address) || !ADDRESS.test(assetAddress)) {
    throw new Error("invalid address");
  }
  const riskLevel =
    value.riskLevel === undefined || value.riskLevel === null
      ? null
      : requireInteger(value.riskLevel, 1, 5);
  const inceptionTime =
    value.inceptTime === undefined || value.inceptTime === null
      ? null
      : requireInteger(value.inceptTime, 0, Number.MAX_SAFE_INTEGER);

  return Object.freeze({
    chainId: requireInteger(value.chainId, 1, Number.MAX_SAFE_INTEGER),
    address,
    name: requireString(value.name, 128),
    symbol: requireString(value.symbol, 32),
    kind: value.kind === null ? null : requireString(value.kind, 64, true),
    origin:
      value.origin === undefined ? undefined : requireString(value.origin, 64),
    inclusionIsYearn: isRecord(inclusion)
      ? optionalBoolean(inclusion.isYearn)
      : undefined,
    isHidden: optionalBoolean(value.isHidden),
    isRetired: optionalBoolean(value.isRetired),
    isHighlighted: optionalBoolean(value.isHighlighted),
    asset: Object.freeze({
      address: assetAddress,
      name: requireString(asset.name, 128),
      symbol: requireString(asset.symbol, 32),
      decimals: requireInteger(asset.decimals, 0, 255),
    }),
    decimals: requireInteger(value.decimals, 0, 255),
    tvl: requireFiniteNonnegative(value.tvl),
    riskLevel,
    performanceFeeBps: isRecord(fees)
      ? requireInteger(fees.performanceFee ?? 0, 0, 10_000)
      : 0,
    managementFeeBps: isRecord(fees)
      ? requireInteger(fees.managementFee ?? 0, 0, 10_000)
      : 0,
    inceptionTime,
    apy: resolveApy(value, variantId),
  });
}

function assertBoundedJson(value: unknown): void {
  const stack: { value: unknown; depth: number; top: boolean }[] = [
    { value, depth: 0, top: true },
  ];
  let nodes = 0;
  while (stack.length > 0) {
    const current = stack.pop();
    if (current === undefined) break;
    nodes += 1;
    if (nodes > MAX_JSON_NODES || current.depth > MAX_JSON_DEPTH) {
      adapterFail("malformed");
    }
    if (typeof current.value === "string") {
      if (current.value.length > MAX_STRING_LENGTH) adapterFail("malformed");
      continue;
    }
    if (
      current.value === null ||
      typeof current.value === "boolean" ||
      (typeof current.value === "number" && Number.isFinite(current.value))
    ) {
      continue;
    }
    if (Array.isArray(current.value)) {
      const maximum = current.top
        ? YEARN_KONG_MAX_ROWS
        : MAX_NESTED_ARRAY_LENGTH;
      if (current.value.length > maximum) adapterFail("malformed");
      for (const entry of current.value) {
        stack.push({ value: entry, depth: current.depth + 1, top: false });
      }
      continue;
    }
    if (!isRecord(current.value)) adapterFail("malformed");
    const entries = Object.entries(current.value);
    if (entries.length > MAX_OBJECT_KEYS) adapterFail("malformed");
    for (const [key, entry] of entries) {
      if (key.length > 256) adapterFail("malformed");
      stack.push({ value: entry, depth: current.depth + 1, top: false });
    }
  }
}

async function readBoundedJson(
  response: Response,
  controller: AbortController,
): Promise<readonly unknown[]> {
  const contentType = response.headers.get("content-type");
  if (
    contentType === null ||
    !/^application\/json(?:\s*;|$)/i.test(contentType)
  ) {
    adapterFail("malformed");
  }
  const contentLength = response.headers.get("content-length");
  if (contentLength !== null) {
    if (!/^(0|[1-9][0-9]*)$/.test(contentLength)) adapterFail("malformed");
    if (Number(contentLength) > YEARN_KONG_MAX_RESPONSE_BYTES) {
      adapterFail("body-too-large");
    }
  }
  const parsed = await readJsonBody(
    response,
    controller,
    YEARN_KONG_MAX_RESPONSE_BYTES,
    adapterFail,
  );
  assertBoundedJson(parsed);
  if (!Array.isArray(parsed)) adapterFail("malformed");
  return parsed;
}

function identityKey(chainId: number, address: string): string {
  return `eip155:${chainId}:${address.toLowerCase()}`;
}

const ACTIVE_CHAIN_IDS = [
  ...new Set(ACTIVE_EARN_CATALOG.map(({ chainId }) => chainId)),
];

const SELECTED_VARIANTS = new Map<string, EarnVariantId>(
  ACTIVE_EARN_CATALOG.flatMap((definition) =>
    (getEarnVariants(definition.id) ?? []).map(
      ({ address, id }) =>
        [`${definition.chainId}:${address.toLowerCase()}`, id] as const,
    ),
  ),
);

function selectedRows(
  payload: readonly unknown[],
): ReadonlyMap<string, SelectedRow> {
  const rows = new Map<string, { count: number; row: KongRow | null }>();
  for (const candidate of payload) {
    if (!isRecord(candidate)) continue;
    if (
      typeof candidate.chainId !== "number" ||
      !Number.isSafeInteger(candidate.chainId) ||
      typeof candidate.address !== "string" ||
      !ADDRESS.test(candidate.address)
    ) {
      continue;
    }
    const key = identityKey(candidate.chainId, candidate.address);
    const variantId = SELECTED_VARIANTS.get(key);
    if (variantId === undefined) continue;
    const prior = rows.get(key);
    let row: KongRow | null = null;
    try {
      row = parseKongRow(candidate, variantId);
    } catch {
      row = null;
    }
    rows.set(key, {
      count: (prior?.count ?? 0) + 1,
      row: prior?.row ?? row,
    });
  }
  return rows;
}

function rowFor(
  rows: ReadonlyMap<string, SelectedRow>,
  chainId: EarnCatalogDefinition["chainId"],
  address: string,
): SelectedRow | undefined {
  return rows.get(`${chainId}:${address.toLowerCase()}`);
}

function sameAddress(left: string, right: string): boolean {
  try {
    return getAddress(left).toLowerCase() === getAddress(right).toLowerCase();
  } catch {
    return false;
  }
}

function rootMatchesPolicy(
  definition: EarnCatalogDefinition,
  row: KongRow,
): boolean {
  return (
    sameAddress(row.asset.address, definition.asset.address) &&
    row.asset.decimals === definition.asset.decimals &&
    row.decimals === definition.decimals
  );
}

function companionMatchesPolicy(
  definition: EarnCatalogDefinition,
  companion: EarnCompanionPolicy,
  row: KongRow,
): boolean {
  return (
    sameAddress(row.asset.address, definition.address) &&
    row.asset.decimals === definition.decimals &&
    row.decimals === companion.decimals
  );
}

function isEligibleRoot(row: KongRow): boolean {
  return (
    row.origin === "yearn" &&
    row.inclusionIsYearn !== false &&
    row.kind === "Multi Strategy" &&
    row.isHighlighted === true &&
    row.isHidden !== true &&
    row.isRetired !== true
  );
}

function isEligibleCompanion(row: KongRow): boolean {
  return (
    row.origin === "yearn" &&
    row.inclusionIsYearn !== false &&
    row.isHidden !== true &&
    row.isRetired !== true
  );
}

function observation(row: KongRow): UntrustedEarnVaultObservation {
  return Object.freeze({
    name: row.name,
    symbol: row.symbol,
    assetName: row.asset.name,
    tvlUsd: row.tvl,
    apy: row.apy,
    riskLevel: row.riskLevel,
    performanceFeeBps: row.performanceFeeBps,
    managementFeeBps: row.managementFeeBps,
    inceptionTime: row.inceptionTime,
  });
}

function productEvidence(
  definition: EarnCatalogDefinition,
  rows: ReadonlyMap<string, SelectedRow>,
): EarnProductMetadataEvidence {
  const variants = getEarnVariants(definition.id);
  if (variants === undefined) adapterFail("configuration");
  const variantObservations = new Map<
    EarnVariantId,
    UntrustedEarnVaultObservation
  >();
  const root = rowFor(rows, definition.chainId, definition.address);
  let reason: EarnCatalogMetadataReason = "eligible";

  if (root === undefined) reason = "missing-metadata";
  else if (root.count !== 1) reason = "duplicate-metadata";
  else if (root.row === null) reason = "invalid-metadata";
  else if (!rootMatchesPolicy(definition, root.row)) reason = "policy-mismatch";
  else {
    const rootVariant = definition.kind === "yvUSD" ? "unlocked" : "direct";
    variantObservations.set(rootVariant, observation(root.row));
    if (!isEligibleRoot(root.row)) reason = "remote-ineligible";
  }

  for (const companion of definition.companions ?? []) {
    const selected = rowFor(rows, definition.chainId, companion.address);
    if (reason !== "eligible") continue;
    if (selected === undefined) reason = "incomplete-product";
    else if (selected.count !== 1) reason = "duplicate-metadata";
    else if (selected.row === null) reason = "invalid-metadata";
    else if (!companionMatchesPolicy(definition, companion, selected.row)) {
      reason = "policy-mismatch";
    } else {
      variantObservations.set(companion.id, observation(selected.row));
      if (!isEligibleCompanion(selected.row)) reason = "remote-ineligible";
    }
  }

  const variantEvidence: readonly EarnVariantMetadataEvidence[] = Object.freeze(
    variants.map((variant) =>
      Object.freeze({
        id: variant.id,
        address: variant.address,
        observation: variantObservations.get(variant.id) ?? null,
      }),
    ),
  );
  const eligibility =
    reason === "eligible"
      ? ("eligible" as const)
      : reason === "remote-ineligible" || reason === "policy-mismatch"
        ? ("ineligible" as const)
        : ("unavailable" as const);
  return Object.freeze({
    vaultId: definition.id,
    chainId: definition.chainId,
    address: definition.address,
    eligibility,
    reason,
    observation: variantObservations.values().next().value ?? null,
    variants: variantEvidence,
  });
}

function normalizeEvidence(
  payload: readonly unknown[],
  fetchedAtMs: number,
): EarnCatalogMetadataEvidence {
  const rows = selectedRows(payload);
  return Object.freeze({
    phase: "untrusted-earn-catalog-metadata",
    trust: "third-party-unverified",
    source: "yearn-kong",
    catalogVersion: EARN_CATALOG_VERSION,
    fetchedAtMs,
    products: Object.freeze(
      ACTIVE_EARN_CATALOG.map((definition) =>
        productEvidence(definition, rows),
      ),
    ),
  });
}

async function fetchChainRows(
  chainId: EarnCatalogDefinition["chainId"],
  transport: EarnCatalogMetadataTransport,
  controller: AbortController,
): Promise<readonly unknown[]> {
  const numericChainId = Number(chainId.slice("eip155:".length));
  const url = `${YEARN_KONG_VAULT_LIST_URL}/${numericChainId}?origin=yearn`;
  let response: Response;
  try {
    response = await transport.fetch(url, {
      method: "GET",
      headers: REQUEST_HEADERS,
      credentials: "omit",
      redirect: "error",
      referrerPolicy: "no-referrer",
      signal: controller.signal,
    });
  } catch {
    return adapterFail("transport");
  }
  let bodyConsumed = false;
  try {
    if (controller.signal.aborted) adapterFail("transport");
    if (!response.ok || response.redirected) adapterFail("http");
    const payload = await readBoundedJson(response, controller);
    bodyConsumed = true;
    return payload.filter(
      (row) => isRecord(row) && row.chainId === numericChainId,
    );
  } finally {
    if (!bodyConsumed) cancelResponseBody(response);
  }
}

export function createKongEarnCatalogMetadataAdapter(
  options: KongCatalogAdapterOptions = {},
): EarnCatalogMetadataPort {
  const transport = options.transport ?? defaultTransport;
  const now = options.now ?? Date.now;
  const timeoutMs = options.timeoutMs ?? YEARN_KONG_TIMEOUT_MS;
  if (
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs <= 0 ||
    timeoutMs > YEARN_KONG_TIMEOUT_MS
  ) {
    adapterFail("configuration");
  }

  let generation = 0n;
  const controllers = new Set<AbortController>();

  return Object.freeze({
    async fetch(): Promise<EarnCatalogMetadataEvidence> {
      const requestGeneration = generation;
      const controller = new AbortController();
      controllers.add(controller);
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs);
      try {
        const payload: unknown[] = [];
        for (const chainId of ACTIVE_CHAIN_IDS) {
          payload.push(
            ...(await fetchChainRows(chainId, transport, controller)),
          );
          if (timedOut) adapterFail("timeout");
          if (requestGeneration !== generation) adapterFail("cancelled");
        }
        const fetchedAtMs = now();
        if (
          !Number.isSafeInteger(fetchedAtMs) ||
          fetchedAtMs < 0 ||
          fetchedAtMs > MAX_DATE_MILLISECONDS
        ) {
          adapterFail("configuration");
        }
        return normalizeEvidence(payload, fetchedAtMs);
      } catch (error) {
        if (timedOut) adapterFail("timeout");
        if (requestGeneration !== generation) adapterFail("cancelled");
        if (error instanceof KongCatalogAdapterError) throw error;
        adapterFail("malformed");
      } finally {
        clearTimeout(timer);
        controllers.delete(controller);
        controller.abort();
      }
    },
    cancelPending(): void {
      generation += 1n;
      for (const controller of controllers) controller.abort();
      controllers.clear();
    },
  });
}
