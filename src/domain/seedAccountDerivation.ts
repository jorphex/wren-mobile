export const MIN_SEED_ACCOUNT_NUMBER = 1;
export const MAX_SEED_ACCOUNT_NUMBER = 100;

const EVM_BIP44_PREFIX = "m/44'/60'/0'/0/";

export interface SeedAccountDerivation {
  /** Human-facing account number. */
  readonly accountNumber: number;
  /** Native BIP-32 child index. */
  readonly index: number;
  readonly derivationPath: string;
}

/**
 * The sole supported EVM derivation family for a seed vault. Account number
 * one is BIP-32 child index zero; callers never choose an arbitrary path.
 */
export function deriveSeedAccount(
  accountNumber: number,
): SeedAccountDerivation {
  assertSeedAccountNumber(accountNumber);
  const index = accountNumber - MIN_SEED_ACCOUNT_NUMBER;
  return Object.freeze({
    accountNumber,
    index,
    derivationPath: `${EVM_BIP44_PREFIX}${index}`,
  });
}

export function seedAccountDerivationFromIndex(
  index: number,
): SeedAccountDerivation {
  if (
    !Number.isSafeInteger(index) ||
    index < 0 ||
    index >= MAX_SEED_ACCOUNT_NUMBER
  ) {
    throw new Error("Unsupported seed account index");
  }
  return deriveSeedAccount(index + MIN_SEED_ACCOUNT_NUMBER);
}

export function seedAccountDerivationFromPath(
  derivationPath: string,
): SeedAccountDerivation {
  if (typeof derivationPath !== "string") {
    throw new Error("Invalid seed account derivation path");
  }
  const match = new RegExp(
    `^${EVM_BIP44_PREFIX.replace(/[/'^$.*+?()[\]{}|]/g, "\\$&")}(0|[1-9][0-9]*)$`,
  ).exec(derivationPath);
  if (!match) throw new Error("Invalid seed account derivation path");
  return seedAccountDerivationFromIndex(Number(match[1]));
}

/** Returns the lowest unused supported account number, including gaps. */
export function defaultSeedAccountNumber(
  usedAccountNumbers: readonly number[],
): number {
  const used = new Set<number>();
  for (const accountNumber of usedAccountNumbers) {
    assertSeedAccountNumber(accountNumber);
    if (used.has(accountNumber)) {
      throw new Error("Duplicate seed account number");
    }
    used.add(accountNumber);
  }
  for (
    let accountNumber = MIN_SEED_ACCOUNT_NUMBER;
    accountNumber <= MAX_SEED_ACCOUNT_NUMBER;
    accountNumber += 1
  ) {
    if (!used.has(accountNumber)) return accountNumber;
  }
  throw new Error("All supported seed account numbers are in use");
}

export function assertSeedAccountNumber(accountNumber: number): void {
  if (
    !Number.isSafeInteger(accountNumber) ||
    accountNumber < MIN_SEED_ACCOUNT_NUMBER ||
    accountNumber > MAX_SEED_ACCOUNT_NUMBER
  ) {
    throw new Error("Unsupported seed account number");
  }
}
