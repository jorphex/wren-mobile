import { getAddress } from "ethers";

const CONTACT_ID = /^contact:[0-9a-f]{32}$/;
const UNSAFE_TEXT = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;
const WHITESPACE = /\p{White_Space}+/gu;
const CONTACT_KEYS = new Set([
  "id",
  "label",
  "address",
  "note",
  "createdAt",
  "updatedAt",
  "checkedOutsideWrenAt",
]);

export const MAX_CONTACTS = 1_000;
export const MAX_CONTACT_LABEL_LENGTH = 80;
export const MAX_CONTACT_NOTE_LENGTH = 280;

export type ContactId = `contact:${string}`;

export interface Contact {
  /** Stable local identity. It is not derived from the presentation label. */
  readonly id: ContactId;
  readonly label: string;
  /**
   * Canonical EIP-55 address, usable across configured EIP-155 chains.
   * Application and persistence edits must treat this as immutable.
   */
  readonly address: string;
  readonly note?: string;
  readonly createdAt: number;
  readonly updatedAt: number;
  /**
   * A local record of the user's own out-of-band check. This is not Wren
   * verification, trust, or a safety assessment.
   */
  readonly checkedOutsideWrenAt?: number;
}

export interface ContactInput {
  readonly id: string;
  readonly label: string;
  readonly address: string;
  readonly note?: string;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly checkedOutsideWrenAt?: number;
}

export type ContactBook = Readonly<Record<ContactId, Contact>>;

function fail(message: string): never {
  throw new Error(`Invalid contact: ${message}`);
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

function normalizeText(
  value: unknown,
  maximum: number,
  label: string,
  allowEmpty: boolean,
): string {
  if (
    typeof value !== "string" ||
    value.length > maximum * 4 + 32 ||
    hasUnsafeText(value)
  ) {
    fail(label);
  }

  const normalized = value.normalize("NFC").trim().replace(WHITESPACE, " ");
  const length = Array.from(normalized).length;
  if ((!allowEmpty && length === 0) || length > maximum) fail(label);
  return normalized;
}

function canonicalizeAddress(value: unknown): string {
  if (typeof value !== "string" || value.length > 128 || hasUnsafeText(value)) {
    fail("address");
  }

  try {
    return getAddress(value.trim());
  } catch {
    fail("address");
  }
}

function canonicalizeTimestamp(value: unknown, label: string): number {
  if (!Number.isSafeInteger(value) || (value as number) <= 0) fail(label);
  return value as number;
}

export function canonicalizeContactId(value: unknown): ContactId {
  if (typeof value !== "string" || !CONTACT_ID.test(value)) {
    fail("identifier");
  }
  return value as ContactId;
}

/** Convert caller-supplied cryptographic randomness into a stable local ID. */
export function createContactId(randomBytes: Uint8Array): ContactId {
  if (!(randomBytes instanceof Uint8Array) || randomBytes.length !== 16) {
    fail("identifier randomness");
  }

  let hex = "";
  for (const byte of randomBytes) hex += byte.toString(16).padStart(2, "0");
  return `contact:${hex}`;
}

/** Case-insensitive EVM identity used to enforce one contact per address. */
export function contactAddressKey(value: unknown): string {
  return canonicalizeAddress(value).toLowerCase();
}

function dataRecord(
  input: unknown,
  allowedKeys: ReadonlySet<string> | undefined,
  label: string,
): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input)) fail(label);

  try {
    const prototype = Object.getPrototypeOf(input);
    if (prototype !== Object.prototype && prototype !== null) fail(label);

    const record: Record<string, unknown> = {};
    for (const key of Reflect.ownKeys(input)) {
      if (typeof key !== "string" || (allowedKeys && !allowedKeys.has(key))) {
        fail(label);
      }
      const descriptor = Object.getOwnPropertyDescriptor(input, key);
      if (!descriptor?.enumerable || !("value" in descriptor)) fail(label);
      record[key] = descriptor.value;
    }
    return record;
  } catch {
    fail(label);
  }
}

function requireContactFields(record: Record<string, unknown>): void {
  if (
    !Object.hasOwn(record, "id") ||
    !Object.hasOwn(record, "label") ||
    !Object.hasOwn(record, "address") ||
    !Object.hasOwn(record, "createdAt") ||
    !Object.hasOwn(record, "updatedAt")
  ) {
    fail("shape");
  }
}

function immutableContact(
  id: ContactId,
  label: string,
  address: string,
  note: string | undefined,
  createdAt: number,
  updatedAt: number,
  checkedOutsideWrenAt: number | undefined,
): Contact {
  return Object.freeze({
    id,
    label,
    address,
    ...(note === undefined ? {} : { note }),
    createdAt,
    updatedAt,
    ...(checkedOutsideWrenAt === undefined ? {} : { checkedOutsideWrenAt }),
  });
}

/** Canonicalize bounded user input into the only persistable contact shape. */
export function createContact(input: ContactInput): Contact {
  const record = dataRecord(input, CONTACT_KEYS, "shape");
  requireContactFields(record);

  const id = canonicalizeContactId(record.id);
  const label = normalizeText(
    record.label,
    MAX_CONTACT_LABEL_LENGTH,
    "label",
    false,
  );
  const address = canonicalizeAddress(record.address);
  const normalizedNote = Object.hasOwn(record, "note")
    ? normalizeText(record.note, MAX_CONTACT_NOTE_LENGTH, "note", true)
    : "";
  const createdAt = canonicalizeTimestamp(record.createdAt, "created time");
  const updatedAt = canonicalizeTimestamp(record.updatedAt, "updated time");
  if (updatedAt < createdAt) fail("timestamp order");
  const checkedOutsideWrenAt = Object.hasOwn(record, "checkedOutsideWrenAt")
    ? canonicalizeTimestamp(record.checkedOutsideWrenAt, "outside check time")
    : undefined;
  if (
    checkedOutsideWrenAt !== undefined &&
    (checkedOutsideWrenAt < createdAt || checkedOutsideWrenAt > updatedAt)
  ) {
    fail("outside check time");
  }

  return immutableContact(
    id,
    label,
    address,
    normalizedNote.length === 0 ? undefined : normalizedNote,
    createdAt,
    updatedAt,
    checkedOutsideWrenAt,
  );
}

/**
 * Revalidate a persisted or otherwise untrusted contact without silently
 * repairing it. Noncanonical text, checksums, keys, and empty note fields fail.
 */
export function revalidateContact(input: unknown): Contact {
  const record = dataRecord(input, CONTACT_KEYS, "shape");
  requireContactFields(record);

  const id = canonicalizeContactId(record.id);
  const label = normalizeText(
    record.label,
    MAX_CONTACT_LABEL_LENGTH,
    "label",
    false,
  );
  const address = canonicalizeAddress(record.address);
  if (record.label !== label || record.address !== address)
    fail("canonical form");

  let note: string | undefined;
  if (Object.hasOwn(record, "note")) {
    note = normalizeText(record.note, MAX_CONTACT_NOTE_LENGTH, "note", false);
    if (record.note !== note) fail("canonical form");
  }

  const createdAt = canonicalizeTimestamp(record.createdAt, "created time");
  const updatedAt = canonicalizeTimestamp(record.updatedAt, "updated time");
  if (updatedAt < createdAt) fail("timestamp order");
  let checkedOutsideWrenAt: number | undefined;
  if (Object.hasOwn(record, "checkedOutsideWrenAt")) {
    checkedOutsideWrenAt = canonicalizeTimestamp(
      record.checkedOutsideWrenAt,
      "outside check time",
    );
    if (record.checkedOutsideWrenAt !== checkedOutsideWrenAt) {
      fail("canonical form");
    }
    if (checkedOutsideWrenAt < createdAt || checkedOutsideWrenAt > updatedAt) {
      fail("outside check time");
    }
  }

  return immutableContact(
    id,
    label,
    address,
    note,
    createdAt,
    updatedAt,
    checkedOutsideWrenAt,
  );
}

/**
 * Validate an immutable contact map. IDs and addresses must be unique. Labels
 * must also be unique after canonical whitespace and case normalization so a
 * recipient cannot be presented under an ambiguous saved name.
 */
export function revalidateContactBook(input: unknown): ContactBook {
  const record = dataRecord(input, undefined, "book");
  const entries = Object.entries(record);
  if (entries.length > MAX_CONTACTS) fail("book size");

  const result = {} as Record<ContactId, Contact>;
  const addresses = new Set<string>();
  const labels = new Set<string>();
  for (const [key, candidate] of entries) {
    const id = canonicalizeContactId(key);
    const contact = revalidateContact(candidate);
    if (contact.id !== id) fail("book key");

    const addressKey = contactAddressKey(contact.address);
    if (addresses.has(addressKey)) fail("duplicate address");
    addresses.add(addressKey);

    const labelKey = contact.label.toLowerCase();
    if (labels.has(labelKey)) fail("duplicate label");
    labels.add(labelKey);
    result[id] = contact;
  }

  return Object.freeze(result);
}
