import { ensNormalize, getAddress } from "ethers";

import {
  canonicalizeContactId,
  revalidateContact,
  revalidateContactBook,
  type Contact,
  type ContactBook,
  type ContactId,
} from "../domain/contact";

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

export type SendRecipientErrorCode =
  | "contact-changed"
  | "contact-not-found"
  | "contact-state-invalid"
  | "invalid-address"
  | "invalid-selection";

export class SendRecipientError extends Error {
  constructor(readonly code: SendRecipientErrorCode) {
    super(`Send recipient failed: ${code}`);
    this.name = "SendRecipientError";
  }
}

export type ResolvedSendRecipient =
  | Readonly<{ kind: "address"; address: string }>
  | Readonly<{
      kind: "contact";
      contactId: ContactId;
      label: string;
      address: string;
      contactUpdatedAt: number;
      trust: "local-unverified";
    }>;

export type ManualRecipientInput =
  | Readonly<{ readonly kind: "address"; readonly address: string }>
  | Readonly<{ readonly kind: "ens"; readonly name: string }>
  | Readonly<{
      readonly kind: "invalid";
      readonly reason: "invalid-address" | "invalid-ens";
    }>;

/**
 * Classify manual input without resolving it. In particular, a 0x-prefixed
 * value that fails address validation is never reinterpreted as an ENS name.
 */
export function classifyManualRecipientInput(
  candidate: unknown,
): ManualRecipientInput {
  if (typeof candidate !== "string" || candidate.length > 255) {
    return Object.freeze({ kind: "invalid", reason: "invalid-ens" });
  }
  const value = candidate.trim();
  if (value.startsWith("0x")) {
    try {
      const address = getAddress(value);
      if (address === ZERO_ADDRESS) throw new Error("zero address");
      return Object.freeze({ kind: "address", address });
    } catch {
      return Object.freeze({ kind: "invalid", reason: "invalid-address" });
    }
  }
  try {
    const name = ensNormalize(value);
    if (!name.includes(".") || Array.from(name).length > 255)
      throw new Error("invalid");
    return Object.freeze({ kind: "ens", name });
  } catch {
    return Object.freeze({ kind: "invalid", reason: "invalid-ens" });
  }
}

function plainRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new SendRecipientError("invalid-selection");
  }
  try {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new SendRecipientError("invalid-selection");
    }
    const record: Record<string, unknown> = {};
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key !== "string") {
        throw new SendRecipientError("invalid-selection");
      }
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor?.enumerable || !("value" in descriptor)) {
        throw new SendRecipientError("invalid-selection");
      }
      record[key] = descriptor.value;
    }
    return record;
  } catch (cause) {
    if (cause instanceof SendRecipientError) throw cause;
    throw new SendRecipientError("invalid-selection");
  }
}

function hasExactKeys(
  record: Record<string, unknown>,
  expected: readonly string[],
): boolean {
  const keys = Object.keys(record);
  return (
    keys.length === expected.length &&
    expected.every((key) => Object.hasOwn(record, key))
  );
}

function validatedContactBook(contacts: readonly Contact[]): ContactBook {
  const book = Object.create(null) as Record<ContactId, Contact>;
  try {
    if (!Array.isArray(contacts)) throw new Error("invalid");
    for (const candidate of contacts) {
      const contact = revalidateContact(candidate);
      if (Object.hasOwn(book, contact.id)) throw new Error("duplicate");
      book[contact.id] = contact;
    }
    return revalidateContactBook(book);
  } catch {
    throw new SendRecipientError("contact-state-invalid");
  }
}

/** Resolve an untrusted route/form choice against the latest validated contacts. */
export function resolveSendRecipient(
  selection: unknown,
  contacts: readonly Contact[],
): ResolvedSendRecipient {
  const record = plainRecord(selection);
  if (record.kind === "address") {
    if (!hasExactKeys(record, ["kind", "address"])) {
      throw new SendRecipientError("invalid-selection");
    }
    try {
      if (typeof record.address !== "string" || record.address.length > 128) {
        throw new Error("invalid");
      }
      const address = getAddress(record.address.trim());
      if (address === ZERO_ADDRESS) throw new Error("burn address");
      return Object.freeze({
        kind: "address",
        address,
      });
    } catch {
      throw new SendRecipientError("invalid-address");
    }
  }

  if (record.kind === "contact") {
    if (!hasExactKeys(record, ["kind", "contactId"])) {
      throw new SendRecipientError("invalid-selection");
    }
    let contactId: ContactId;
    try {
      contactId = canonicalizeContactId(record.contactId);
    } catch {
      throw new SendRecipientError("invalid-selection");
    }
    const contact = validatedContactBook(contacts)[contactId];
    if (!contact) throw new SendRecipientError("contact-not-found");
    if (contact.address === ZERO_ADDRESS) {
      throw new SendRecipientError("invalid-address");
    }
    return Object.freeze({
      kind: "contact",
      contactId: contact.id,
      label: contact.label,
      address: contact.address,
      contactUpdatedAt: contact.updatedAt,
      trust: "local-unverified",
    });
  }

  throw new SendRecipientError("invalid-selection");
}

/** Require the exact contact revision again before building a review snapshot. */
export function revalidateSendRecipient(
  recipient: unknown,
  contacts: readonly Contact[],
): ResolvedSendRecipient {
  const record = plainRecord(recipient);
  if (record.kind === "address") {
    if (!hasExactKeys(record, ["kind", "address"])) {
      throw new SendRecipientError("invalid-selection");
    }
    return resolveSendRecipient(
      { kind: "address", address: record.address },
      contacts,
    );
  }
  if (
    record.kind !== "contact" ||
    !hasExactKeys(record, [
      "kind",
      "contactId",
      "label",
      "address",
      "contactUpdatedAt",
      "trust",
    ]) ||
    typeof record.label !== "string" ||
    typeof record.address !== "string" ||
    !Number.isSafeInteger(record.contactUpdatedAt) ||
    (record.contactUpdatedAt as number) <= 0 ||
    record.trust !== "local-unverified"
  ) {
    throw new SendRecipientError("invalid-selection");
  }
  const current = resolveSendRecipient(
    { kind: "contact", contactId: record.contactId },
    contacts,
  );
  if (
    current.kind !== "contact" ||
    current.address !== record.address ||
    current.label !== record.label ||
    current.contactUpdatedAt !== record.contactUpdatedAt
  ) {
    throw new SendRecipientError("contact-changed");
  }
  return current;
}
