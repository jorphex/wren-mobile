import { getAddress } from "ethers";

export const MAX_RECENT_RECIPIENTS = 50;
export const RECENT_RECIPIENT_RETENTION_MS = 365 * 24 * 60 * 60 * 1_000;

export interface RecentRecipient {
  readonly accountId: `local:${string}:${string}`;
  readonly chainId: `eip155:${string}`;
  readonly address: string;
  readonly confirmedAt: number;
}

function invalid(message: string): never {
  throw new Error(`Invalid recent recipient: ${message}`);
}

export function canonicalRecentRecipient(input: unknown): RecentRecipient {
  if (!input || typeof input !== "object" || Array.isArray(input))
    invalid("shape");
  const record = input as Record<string, unknown>;
  if (
    Object.keys(record).length !== 4 ||
    typeof record.accountId !== "string" ||
    !/^local:[0-9a-f]{32}:0x[0-9a-f]{40}$/.test(record.accountId) ||
    typeof record.chainId !== "string" ||
    !/^eip155:[1-9][0-9]*$/.test(record.chainId) ||
    !Number.isSafeInteger(record.confirmedAt) ||
    (record.confirmedAt as number) <= 0
  ) {
    invalid("shape");
  }
  let address: string;
  try {
    address = getAddress(record.address as string);
  } catch {
    invalid("address");
  }
  return Object.freeze({
    accountId: record.accountId as `local:${string}:${string}`,
    chainId: record.chainId as `eip155:${string}`,
    address,
    confirmedAt: record.confirmedAt as number,
  });
}

export function pruneRecentRecipients(
  candidates: readonly RecentRecipient[],
  now: number,
): readonly RecentRecipient[] {
  if (!Number.isSafeInteger(now) || now <= 0) invalid("clock");
  const cutoff = Math.max(0, now - RECENT_RECIPIENT_RETENTION_MS);
  const keys = new Set<string>();
  return Object.freeze(
    candidates
      .filter(
        (candidate) =>
          candidate.confirmedAt >= cutoff && candidate.confirmedAt <= now,
      )
      .sort(
        (left, right) =>
          right.confirmedAt - left.confirmedAt ||
          left.address.localeCompare(right.address),
      )
      .filter((candidate) => {
        const key = candidate.address.toLowerCase();
        if (keys.has(key)) return false;
        keys.add(key);
        return true;
      })
      .slice(0, MAX_RECENT_RECIPIENTS),
  );
}
