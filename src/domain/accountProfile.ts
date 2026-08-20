import type { Account } from "./account";

const UNSAFE_TEXT = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;
const WHITESPACE = /\p{White_Space}+/gu;

export const MAX_ACCOUNT_LABEL_LENGTH = 80;

export interface AccountProfile {
  readonly accountId: Account["id"];
  readonly label: string;
  readonly updatedAt: number;
}

export function canonicalizeAccountLabel(candidate: unknown): string {
  if (
    typeof candidate !== "string" ||
    candidate.length > MAX_ACCOUNT_LABEL_LENGTH * 4 + 32 ||
    UNSAFE_TEXT.test(candidate)
  ) {
    throw new Error("Invalid account label");
  }
  const label = candidate.normalize("NFC").trim().replace(WHITESPACE, " ");
  if (
    Array.from(label).length < 1 ||
    Array.from(label).length > MAX_ACCOUNT_LABEL_LENGTH
  ) {
    throw new Error("Invalid account label");
  }
  return label;
}
