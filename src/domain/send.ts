import { getAddress } from "ethers";

import { createSecretAccount } from "./account";
import type {
  EthereumBlockTag,
  EthereumBlockReference,
  NativeBalanceSnapshot,
} from "./balance";
import {
  canonicalizeEip155ChainId,
  MAX_CHAIN_NAME_LENGTH,
  MAX_NATIVE_CURRENCY_SYMBOL_LENGTH,
  type Eip155ChainId,
} from "./chain";
import {
  createContact,
  MAX_CONTACT_LABEL_LENGTH,
  type ContactId,
} from "./contact";

const MAX_UINT256 = (1n << 256n) - 1n;
const MAX_DATE_MILLISECONDS = 8_640_000_000_000_000;
const MAX_AMOUNT_INPUT_LENGTH = 512;
const DECIMAL_AMOUNT = /^(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)$/;
const UNSAFE_TEXT = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
const BLOCK_TAGS = new Set([
  "latest",
  "safe",
  "finalized",
  "pending",
  "earliest",
]);

const INPUT_KEYS = new Set([
  "signerId",
  "signerType",
  "signerAddress",
  "signerVaultId",
  "signerDerivationPath",
  "chainId",
  "chainName",
  "currencySymbol",
  "currencyDecimals",
  "testnet",
  "networkAvailable",
  "balance",
  "recipientAddress",
  "amountDecimal",
  "recipientContact",
]);
const REQUIRED_INPUT_KEYS = [...INPUT_KEYS].filter(
  (key) => key !== "recipientContact",
);
const BALANCE_KEYS = new Set([
  "address",
  "chainId",
  "baseUnits",
  "currencySymbol",
  "currencyDecimals",
  "block",
  "retrievedAtMs",
]);
const BLOCK_KEYS = new Set(["kind", "tag", "number"]);
const CONTACT_KEYS = new Set([
  "kind",
  "contactId",
  "label",
  "address",
  "contactUpdatedAt",
  "trust",
]);

export const NATIVE_SEND_VALIDATION = Object.freeze({
  InvalidShape: "invalid-shape",
  SignerInvalid: "signer-invalid",
  WatchOnly: "watch-only",
  NetworkUnavailable: "network-unavailable",
  ChainInvalid: "chain-invalid",
  CurrencyInvalid: "currency-invalid",
  BalanceInvalid: "balance-invalid",
  RecipientInvalid: "recipient-invalid",
  ContactInvalid: "contact-invalid",
  AmountInvalid: "amount-invalid",
  AmountExceedsBalance: "amount-exceeds-balance",
} as const);

export type NativeSendValidationCode =
  (typeof NATIVE_SEND_VALIDATION)[keyof typeof NATIVE_SEND_VALIDATION];

export class NativeSendValidationError extends Error {
  constructor(readonly code: NativeSendValidationCode) {
    super(code);
    this.name = "NativeSendValidationError";
  }
}

export type NativeSendRisk =
  | "fee-and-preflight-missing"
  | "local-contact-unverified"
  | "self-transfer"
  | "testnet"
  | "zero-value";

export interface NativeSendContactInput {
  readonly kind: "contact";
  readonly contactId: string;
  readonly label: string;
  readonly address: string;
  readonly contactUpdatedAt: number;
  readonly trust: "local-unverified";
}

/** @internal Input assembled by the repository-backed application service. */
export interface NativeSendReviewInput {
  readonly signerId: string;
  readonly signerType: "seed" | "private-key" | "watch";
  readonly signerAddress: string;
  readonly signerVaultId: string;
  readonly signerDerivationPath: string | null;
  readonly chainId: string;
  readonly chainName: string;
  readonly currencySymbol: string;
  readonly currencyDecimals: number;
  readonly testnet: boolean;
  readonly networkAvailable: boolean;
  readonly balance: NativeBalanceSnapshot;
  readonly recipientAddress: string;
  readonly amountDecimal: string;
  readonly recipientContact?: NativeSendContactInput;
}

export interface NativeSendReview {
  /** This draft is deliberately not final authorization identity. */
  readonly phase: "unpriced-request-draft";
  readonly confirmable: false;
  readonly signer: Readonly<{
    id: string;
    type: "seed" | "private-key";
    address: string;
    vaultId: string;
    derivationPath: string | null;
  }>;
  readonly chain: Readonly<{
    id: Eip155ChainId;
    name: string;
    testnet: boolean;
    currency: Readonly<{ symbol: string; decimals: number }>;
  }>;
  readonly recipient: Readonly<{
    address: string;
    contact?: Readonly<{
      kind: "contact";
      contactId: ContactId;
      label: string;
      address: string;
      contactUpdatedAt: number;
      trust: "local-unverified";
    }>;
  }>;
  /** Exact read evidence used only for this unpriced display draft. */
  readonly balance: NativeBalanceSnapshot;
  readonly amount: Readonly<{
    decimal: string;
    baseUnits: bigint;
    availableBaseUnits: bigint;
    remainingBaseUnits: bigint;
  }>;
  /** Fee, gas, nonce, and preflight evidence must be bound in a later phase. */
  readonly transferIntent: Readonly<{
    kind: "native-transfer";
    recipientAddress: string;
    amountBaseUnits: bigint;
  }>;
  readonly risks: readonly NativeSendRisk[];
}

function fail(code: NativeSendValidationCode): never {
  throw new NativeSendValidationError(code);
}

function exactRecord(
  input: unknown,
  allowedKeys: ReadonlySet<string>,
  code: NativeSendValidationCode,
): Record<string, unknown> {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    fail(code);
  }

  try {
    const prototype = Object.getPrototypeOf(input);
    if (prototype !== Object.prototype && prototype !== null) fail(code);

    const keys = Reflect.ownKeys(input);
    if (keys.some((key) => typeof key !== "string" || !allowedKeys.has(key))) {
      fail(code);
    }

    const result: Record<string, unknown> = Object.create(null) as Record<
      string,
      unknown
    >;
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(input, key);
      if (!descriptor?.enumerable || !("value" in descriptor)) fail(code);
      result[key as string] = descriptor.value;
    }
    return result;
  } catch (error) {
    if (error instanceof NativeSendValidationError) throw error;
    fail(code);
  }
}

function hasExactKeys(
  record: Record<string, unknown>,
  expected: ReadonlySet<string>,
): boolean {
  return (
    Object.keys(record).length === expected.size &&
    [...expected].every((key) => Object.hasOwn(record, key))
  );
}

function canonicalText(
  value: unknown,
  maximum: number,
  code: NativeSendValidationCode,
): string {
  if (typeof value !== "string" || hasUnsafeText(value)) fail(code);
  const canonical = value.trim();
  if (
    canonical !== value ||
    Array.from(canonical).length === 0 ||
    Array.from(canonical).length > maximum
  ) {
    fail(code);
  }
  return canonical;
}

function isNoncharacter(codePoint: number): boolean {
  return (
    (codePoint >= 0xfdd0 && codePoint <= 0xfdef) ||
    (codePoint & 0xffff) === 0xfffe ||
    (codePoint & 0xffff) === 0xffff
  );
}

function hasUnsafeText(value: string): boolean {
  return (
    UNSAFE_TEXT.test(value) ||
    Array.from(value).some((character) =>
      isNoncharacter(character.codePointAt(0) ?? 0),
    )
  );
}

function canonicalAddress(
  value: unknown,
  code: NativeSendValidationCode,
): string {
  if (typeof value !== "string" || value.length > 128) fail(code);
  try {
    return getAddress(value);
  } catch {
    fail(code);
  }
}

function canonicalDecimals(value: unknown): number {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 0 ||
    value > 255
  ) {
    fail(NATIVE_SEND_VALIDATION.CurrencyInvalid);
  }
  return value;
}

function canonicalUint256(
  value: unknown,
  code: NativeSendValidationCode,
): bigint {
  if (typeof value !== "bigint" || value < 0n || value > MAX_UINT256) {
    fail(code);
  }
  return value;
}

/** Parse a user-entered decimal amount exactly, without floating point. */
export function parseNativeSendAmount(
  value: unknown,
  decimals: unknown,
): bigint {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > MAX_AMOUNT_INPUT_LENGTH ||
    !DECIMAL_AMOUNT.test(value) ||
    typeof decimals !== "number" ||
    !Number.isInteger(decimals) ||
    decimals < 0 ||
    decimals > 255
  ) {
    fail(NATIVE_SEND_VALIDATION.AmountInvalid);
  }

  const [whole = "0", fraction = ""] = value.split(".");
  if (fraction.length > decimals) fail(NATIVE_SEND_VALIDATION.AmountInvalid);

  const digits = `${whole || "0"}${fraction.padEnd(decimals, "0")}`.replace(
    /^0+(?=[0-9])/,
    "",
  );
  try {
    return canonicalUint256(
      BigInt(digits),
      NATIVE_SEND_VALIDATION.AmountInvalid,
    );
  } catch (error) {
    if (error instanceof NativeSendValidationError) throw error;
    fail(NATIVE_SEND_VALIDATION.AmountInvalid);
  }
}

function formatBaseUnits(value: bigint, decimals: number): string {
  if (decimals === 0) return value.toString();
  const padded = value.toString().padStart(decimals + 1, "0");
  const whole = padded.slice(0, -decimals);
  const fraction = padded.slice(-decimals).replace(/0+$/, "");
  return fraction.length === 0 ? whole : `${whole}.${fraction}`;
}

function canonicalSigner(record: Record<string, unknown>) {
  if (record.signerType === "watch") fail(NATIVE_SEND_VALIDATION.WatchOnly);
  if (record.signerType !== "seed" && record.signerType !== "private-key") {
    fail(NATIVE_SEND_VALIDATION.SignerInvalid);
  }
  if (
    typeof record.signerAddress !== "string" ||
    typeof record.signerVaultId !== "string" ||
    (record.signerDerivationPath !== null &&
      typeof record.signerDerivationPath !== "string")
  ) {
    fail(NATIVE_SEND_VALIDATION.SignerInvalid);
  }

  try {
    const signer = createSecretAccount({
      type: record.signerType,
      address: record.signerAddress,
      vaultId: record.signerVaultId,
      derivationPath: record.signerDerivationPath,
    });
    if (
      signer.id !== record.signerId ||
      signer.address !== record.signerAddress ||
      signer.vaultId !== record.signerVaultId ||
      signer.derivationPath !== record.signerDerivationPath
    ) {
      fail(NATIVE_SEND_VALIDATION.SignerInvalid);
    }
    return signer;
  } catch (error) {
    if (error instanceof NativeSendValidationError) throw error;
    fail(NATIVE_SEND_VALIDATION.SignerInvalid);
  }
}

function canonicalBlock(value: unknown): EthereumBlockReference {
  const record = exactRecord(
    value,
    BLOCK_KEYS,
    NATIVE_SEND_VALIDATION.BalanceInvalid,
  );
  if (
    record.kind === "tag" &&
    hasExactKeys(record, new Set(["kind", "tag"])) &&
    typeof record.tag === "string" &&
    BLOCK_TAGS.has(record.tag)
  ) {
    return Object.freeze({
      kind: "tag",
      tag: record.tag as EthereumBlockTag,
    });
  }
  if (
    record.kind === "number" &&
    hasExactKeys(record, new Set(["kind", "number"]))
  ) {
    return Object.freeze({
      kind: "number",
      number: canonicalUint256(
        record.number,
        NATIVE_SEND_VALIDATION.BalanceInvalid,
      ),
    });
  }
  fail(NATIVE_SEND_VALIDATION.BalanceInvalid);
}

function canonicalBalance(value: unknown): NativeBalanceSnapshot {
  const record = exactRecord(
    value,
    BALANCE_KEYS,
    NATIVE_SEND_VALIDATION.BalanceInvalid,
  );
  if (!hasExactKeys(record, BALANCE_KEYS)) {
    fail(NATIVE_SEND_VALIDATION.BalanceInvalid);
  }

  const address = canonicalAddress(
    record.address,
    NATIVE_SEND_VALIDATION.BalanceInvalid,
  );
  let chainId: Eip155ChainId;
  try {
    chainId = canonicalizeEip155ChainId(record.chainId);
  } catch {
    fail(NATIVE_SEND_VALIDATION.BalanceInvalid);
  }
  const currencySymbol = canonicalText(
    record.currencySymbol,
    MAX_NATIVE_CURRENCY_SYMBOL_LENGTH,
    NATIVE_SEND_VALIDATION.BalanceInvalid,
  );
  if (
    address !== record.address ||
    typeof record.currencyDecimals !== "number" ||
    !Number.isInteger(record.currencyDecimals) ||
    record.currencyDecimals < 0 ||
    record.currencyDecimals > 255 ||
    !Number.isSafeInteger(record.retrievedAtMs) ||
    (record.retrievedAtMs as number) < 0 ||
    (record.retrievedAtMs as number) > MAX_DATE_MILLISECONDS
  ) {
    fail(NATIVE_SEND_VALIDATION.BalanceInvalid);
  }

  return Object.freeze({
    address,
    chainId,
    baseUnits: canonicalUint256(
      record.baseUnits,
      NATIVE_SEND_VALIDATION.BalanceInvalid,
    ),
    currencySymbol,
    currencyDecimals: record.currencyDecimals,
    block: canonicalBlock(record.block),
    retrievedAtMs: record.retrievedAtMs as number,
  });
}

function canonicalContact(
  value: unknown,
  recipientAddress: string,
): NativeSendReview["recipient"]["contact"] {
  if (value === undefined) return undefined;
  const record = exactRecord(
    value,
    CONTACT_KEYS,
    NATIVE_SEND_VALIDATION.ContactInvalid,
  );
  if (
    !hasExactKeys(record, CONTACT_KEYS) ||
    record.kind !== "contact" ||
    !Number.isSafeInteger(record.contactUpdatedAt) ||
    (record.contactUpdatedAt as number) <= 0 ||
    record.trust !== "local-unverified"
  ) {
    fail(NATIVE_SEND_VALIDATION.ContactInvalid);
  }

  try {
    const contact = createContact({
      id: record.contactId as string,
      label: record.label as string,
      address: record.address as string,
      createdAt: 1,
      updatedAt: record.contactUpdatedAt as number,
    });
    if (
      contact.label !== record.label ||
      contact.address !== record.address ||
      contact.address !== recipientAddress ||
      Array.from(contact.label).length > MAX_CONTACT_LABEL_LENGTH
    ) {
      fail(NATIVE_SEND_VALIDATION.ContactInvalid);
    }
    return Object.freeze({
      kind: "contact" as const,
      contactId: contact.id,
      label: contact.label,
      address: contact.address,
      contactUpdatedAt: contact.updatedAt,
      trust: "local-unverified" as const,
    });
  } catch (error) {
    if (error instanceof NativeSendValidationError) throw error;
    fail(NATIVE_SEND_VALIDATION.ContactInvalid);
  }
}

/**
 * Build a bounded native-transfer review draft. This deliberately cannot be
 * confirmed until a later boundary binds fresh fee, gas, nonce, and preflight
 * data independently of this display-time balance read.
 */
/** @internal Assemble only from repository- and RPC-derived application state. */
export function assembleNativeSendReview(
  input: NativeSendReviewInput,
): NativeSendReview {
  const record = exactRecord(
    input,
    INPUT_KEYS,
    NATIVE_SEND_VALIDATION.InvalidShape,
  );
  if (REQUIRED_INPUT_KEYS.some((key) => !Object.hasOwn(record, key))) {
    fail(NATIVE_SEND_VALIDATION.InvalidShape);
  }

  const signer = canonicalSigner(record);
  if (record.networkAvailable !== true) {
    fail(NATIVE_SEND_VALIDATION.NetworkUnavailable);
  }

  let chainId: Eip155ChainId;
  try {
    chainId = canonicalizeEip155ChainId(record.chainId);
  } catch {
    fail(NATIVE_SEND_VALIDATION.ChainInvalid);
  }
  const chainName = canonicalText(
    record.chainName,
    MAX_CHAIN_NAME_LENGTH,
    NATIVE_SEND_VALIDATION.ChainInvalid,
  );
  if (typeof record.testnet !== "boolean") {
    fail(NATIVE_SEND_VALIDATION.ChainInvalid);
  }

  const currencySymbol = canonicalText(
    record.currencySymbol,
    MAX_NATIVE_CURRENCY_SYMBOL_LENGTH,
    NATIVE_SEND_VALIDATION.CurrencyInvalid,
  );
  const currencyDecimals = canonicalDecimals(record.currencyDecimals);
  const balance = canonicalBalance(record.balance);
  if (
    balance.address !== signer.address ||
    balance.chainId !== chainId ||
    balance.currencySymbol !== currencySymbol ||
    balance.currencyDecimals !== currencyDecimals
  ) {
    fail(NATIVE_SEND_VALIDATION.BalanceInvalid);
  }

  const recipientAddress = canonicalAddress(
    record.recipientAddress,
    NATIVE_SEND_VALIDATION.RecipientInvalid,
  );
  if (recipientAddress === ZERO_ADDRESS) {
    fail(NATIVE_SEND_VALIDATION.RecipientInvalid);
  }
  const contact = canonicalContact(record.recipientContact, recipientAddress);
  const baseUnits = parseNativeSendAmount(
    record.amountDecimal,
    currencyDecimals,
  );
  if (baseUnits > balance.baseUnits) {
    fail(NATIVE_SEND_VALIDATION.AmountExceedsBalance);
  }

  const risks: NativeSendRisk[] = ["fee-and-preflight-missing"];
  if (baseUnits === 0n) risks.push("zero-value");
  if (signer.address === recipientAddress) risks.push("self-transfer");
  if (contact) risks.push("local-contact-unverified");
  if (record.testnet) risks.push("testnet");

  return Object.freeze({
    phase: "unpriced-request-draft",
    confirmable: false,
    signer,
    chain: Object.freeze({
      id: chainId,
      name: chainName,
      testnet: record.testnet,
      currency: Object.freeze({
        symbol: currencySymbol,
        decimals: currencyDecimals,
      }),
    }),
    recipient: Object.freeze({
      address: recipientAddress,
      ...(contact === undefined ? {} : { contact }),
    }),
    balance,
    amount: Object.freeze({
      decimal: formatBaseUnits(baseUnits, currencyDecimals),
      baseUnits,
      availableBaseUnits: balance.baseUnits,
      remainingBaseUnits: balance.baseUnits - baseUnits,
    }),
    transferIntent: Object.freeze({
      kind: "native-transfer",
      recipientAddress,
      amountBaseUnits: baseUnits,
    }),
    risks: Object.freeze(risks),
  });
}
