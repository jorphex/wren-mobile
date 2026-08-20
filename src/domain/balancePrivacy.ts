import { canonicalizeEip155ChainId, type Eip155ChainId } from "./chain";

export const GLOBAL_BALANCE_PRIVACY_DEFAULT = "visible" as const;
export const BALANCE_PRIVACY_PREFERENCES_MAX = 500;

export type BalancePrivacyPreference = "visible" | "hidden";

export interface BalancePrivacyScope {
  readonly accountId: string;
  readonly chainId: Eip155ChainId;
  /** An exact ERC-20 asset ID. Native assets deliberately have no hide row. */
  readonly assetId: `${Eip155ChainId}/erc20:0x${string}`;
}

const ACCOUNT_ID =
  /^(?:watch:0x[0-9a-f]{40}|local:[0-9a-f]{32}:0x[0-9a-f]{40})$/u;
const ERC20_ASSET_ID = /^(eip155:[1-9][0-9]*)\/erc20:(0x[0-9a-f]{40})$/u;
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

export class BalancePrivacyValidationError extends Error {
  constructor() {
    super("Invalid balance privacy preference");
    this.name = "BalancePrivacyValidationError";
  }
}

function fail(): never {
  throw new BalancePrivacyValidationError();
}

function exactRecord(candidate: unknown): Record<string, unknown> {
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
    return fail();
  }
  try {
    const prototype = Object.getPrototypeOf(candidate);
    const keys = Reflect.ownKeys(candidate);
    if (
      (prototype !== Object.prototype && prototype !== null) ||
      keys.length !== 3 ||
      keys.some(
        (key) => key !== "accountId" && key !== "chainId" && key !== "assetId",
      )
    )
      return fail();
    const result = Object.create(null) as Record<string, unknown>;
    for (const key of ["accountId", "chainId", "assetId"] as const) {
      const descriptor = Object.getOwnPropertyDescriptor(candidate, key);
      if (!descriptor?.enumerable || !("value" in descriptor)) return fail();
      result[key] = descriptor.value;
    }
    return result;
  } catch {
    return fail();
  }
}

export function revalidateBalancePrivacyPreference(
  candidate: unknown,
): BalancePrivacyPreference {
  if (candidate !== "visible" && candidate !== "hidden") return fail();
  return candidate;
}

export function revalidateBalancePrivacyAccountId(candidate: unknown): string {
  if (typeof candidate !== "string" || !ACCOUNT_ID.test(candidate))
    return fail();
  return candidate;
}

/** Rebuilds a strict ERC-20-only preference scope from an untrusted boundary. */
export function revalidateBalancePrivacyScope(
  candidate: unknown,
): BalancePrivacyScope {
  const record = exactRecord(candidate);
  const accountId = revalidateBalancePrivacyAccountId(record.accountId);
  let chainId: Eip155ChainId;
  try {
    chainId = canonicalizeEip155ChainId(record.chainId);
  } catch {
    return fail();
  }
  if (typeof record.assetId !== "string" || record.assetId.length > 160) {
    return fail();
  }
  const match = ERC20_ASSET_ID.exec(record.assetId);
  if (!match || match[1] !== chainId || match[2] === ZERO_ADDRESS)
    return fail();
  return Object.freeze({
    accountId,
    chainId,
    assetId: record.assetId as BalancePrivacyScope["assetId"],
  });
}
