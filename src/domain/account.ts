import { getAddress } from "ethers";

export interface WatchOnlyAccount {
  readonly id: `watch:${string}`;
  readonly type: "watch";
  readonly address: string;
}

export type SecretAccountType = "seed" | "private-key";

export interface SecretAccount {
  readonly id: `local:${string}:${string}`;
  readonly type: SecretAccountType;
  readonly address: string;
  readonly vaultId: string;
  readonly derivationPath: string | null;
}

export type Account = WatchOnlyAccount | SecretAccount;

interface SecretAccountInput {
  readonly type: SecretAccountType;
  readonly address: string;
  readonly vaultId: string;
  readonly derivationPath: string | null;
}

export function createWatchOnlyAccount(candidate: string): WatchOnlyAccount {
  const address = getAddress(candidate.trim());

  return Object.freeze({
    id: `watch:${address.toLowerCase()}`,
    type: "watch",
    address,
  });
}

export function createSecretAccount(input: SecretAccountInput): SecretAccount {
  if (!/^[0-9a-f]{32}$/.test(input.vaultId)) {
    throw new Error("Invalid vault identifier");
  }
  if (input.type !== "seed" && input.type !== "private-key") {
    throw new Error("Invalid secret account type");
  }
  if (input.type === "seed") {
    if (
      !input.derivationPath ||
      !isCanonicalDerivationPath(input.derivationPath)
    ) {
      throw new Error("Invalid seed derivation path");
    }
  } else if (input.derivationPath !== null) {
    throw new Error("Private-key accounts cannot have a derivation path");
  }

  const address = getAddress(input.address.trim());
  return Object.freeze({
    id: `local:${input.vaultId}:${address.toLowerCase()}`,
    type: input.type,
    address,
    vaultId: input.vaultId,
    derivationPath: input.derivationPath,
  });
}

/** Structural signer ownership only; runtime vault admission remains a separate capability gate. */
export function canAccountSign(account: Account): boolean {
  return account.type !== "watch";
}

export function isCanonicalDerivationPath(path: string): boolean {
  if (path.length > 128 || !path.startsWith("m/")) return false;
  const segments = path.slice(2).split("/");
  if (segments.length === 0) return false;
  return segments.every((segment) => {
    const match = /^(0|[1-9][0-9]*)(')?$/.exec(segment);
    if (!match) return false;
    const index = Number(match[1]);
    return Number.isSafeInteger(index) && index <= 0x7fffffff;
  });
}
