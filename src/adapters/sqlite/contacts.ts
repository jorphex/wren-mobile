import type { SQLiteDatabase } from "expo-sqlite";

import {
  canonicalizeContactId,
  contactAddressKey,
  MAX_CONTACTS,
  revalidateContact,
  revalidateContactBook,
  type Contact,
  type ContactId,
} from "../../domain/contact";

interface ContactRow {
  readonly id: string;
  readonly label: string;
  readonly address: string;
  readonly note: string | null;
  readonly created_at: number;
  readonly updated_at: number;
  readonly checked_outside_wren_at: number | null;
}

export interface ContactMetadataUpdate {
  readonly label: string;
  /** `undefined` removes the persisted note; empty strings are not persisted. */
  readonly note?: string | undefined;
  /** Version observed by the editor; prevents a stale view from overwriting a newer edit. */
  readonly expectedUpdatedAt: number;
  readonly updatedAt: number;
  /** `undefined` removes the user's local outside-Wren-check attestation. */
  readonly checkedOutsideWrenAt: number | undefined;
}

export interface ContactImportMergeResult {
  readonly inserted: readonly Contact[];
  readonly skippedDuplicateCount: number;
}

/**
 * Route-owned import authority. The UI withdraws this on blur/background;
 * every asynchronous transaction step checks it before permitting commit.
 */
export interface ContactImportAuthority {
  readonly isCurrent: () => boolean;
  readonly signal?: AbortSignal;
}

export class ContactImportAuthorityExpiredError extends Error {
  constructor() {
    super("Contact import authority expired");
    this.name = "ContactImportAuthorityExpiredError";
  }
}

function assertImportAuthority(
  authority: ContactImportAuthority | undefined,
): void {
  if (!authority) return;
  if (authority.signal?.aborted || authority.isCurrent() !== true) {
    throw new ContactImportAuthorityExpiredError();
  }
}

function decodeContactRow(row: ContactRow): Contact {
  return revalidateContact({
    id: row.id,
    label: row.label,
    address: row.address,
    ...(row.note === null ? {} : { note: row.note }),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.checked_outside_wren_at === null
      ? {}
      : { checkedOutsideWrenAt: row.checked_outside_wren_at }),
  });
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareContacts(left: Contact, right: Contact): number {
  return (
    compareText(left.label.toLowerCase(), right.label.toLowerCase()) ||
    compareText(left.label, right.label) ||
    compareText(
      contactAddressKey(left.address),
      contactAddressKey(right.address),
    ) ||
    compareText(left.address, right.address) ||
    compareText(left.id, right.id)
  );
}

export async function listContactsInTransaction(
  database: SQLiteDatabase,
): Promise<readonly Contact[]> {
  const rows = await database.getAllAsync<ContactRow>(
    `SELECT id, label, address, note, created_at, updated_at,
            checked_outside_wren_at
     FROM contacts ORDER BY id ASC`,
  );
  const book = Object.create(null) as Record<ContactId, Contact>;
  for (const row of rows) {
    const contact = decodeContactRow(row);
    if (Object.hasOwn(book, contact.id)) {
      throw new Error("Duplicate persisted contact identity");
    }
    book[contact.id] = contact;
  }
  const validatedBook = revalidateContactBook(book);
  return Object.freeze(Object.values(validatedBook).sort(compareContacts));
}

export async function listContacts(
  database: SQLiteDatabase,
): Promise<readonly Contact[]> {
  let contacts: readonly Contact[] | undefined;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    contacts = await listContactsInTransaction(transaction);
  });
  if (!contacts) throw new Error("Unable to read persisted contacts");
  return contacts;
}

function contactEquals(left: Contact, right: Contact): boolean {
  return (
    left.id === right.id &&
    left.label === right.label &&
    left.address === right.address &&
    left.note === right.note &&
    left.createdAt === right.createdAt &&
    left.updatedAt === right.updatedAt &&
    left.checkedOutsideWrenAt === right.checkedOutsideWrenAt
  );
}

export async function insertContact(
  database: SQLiteDatabase,
  contact: Contact,
): Promise<Contact> {
  const canonical = revalidateContact(contact);
  if (
    canonical.checkedOutsideWrenAt !== undefined &&
    canonical.checkedOutsideWrenAt !== canonical.updatedAt
  ) {
    throw new Error("Contact outside-check transition is invalid");
  }
  let persisted: Contact | undefined;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const contacts = await listContactsInTransaction(transaction);
    if (contacts.length >= MAX_CONTACTS) {
      throw new Error("Contact capacity reached");
    }
    if (contacts.some((candidate) => candidate.id === canonical.id)) {
      throw new Error("Contact identity already exists");
    }
    if (
      contacts.some(
        (candidate) =>
          contactAddressKey(candidate.address) ===
          contactAddressKey(canonical.address),
      )
    ) {
      throw new Error("Contact address already exists");
    }
    if (
      contacts.some(
        (candidate) =>
          candidate.label.toLowerCase() === canonical.label.toLowerCase(),
      )
    ) {
      throw new Error("Contact label already exists");
    }

    const result = await transaction.runAsync(
      `INSERT INTO contacts (
         id, label, address, note, created_at, updated_at,
         checked_outside_wren_at
       ) VALUES (
         $id, $label, $address, $note, $createdAt, $updatedAt,
         $checkedOutsideWrenAt
       )`,
      contactParameters(canonical),
    );
    if (result.changes !== 1) throw new Error("Contact was not inserted");

    const after = await listContactsInTransaction(transaction);
    persisted = after.find((candidate) => candidate.id === canonical.id);
    if (!persisted || !contactEquals(persisted, canonical)) {
      throw new Error("Persisted contact verification failed");
    }
  });
  if (!persisted) throw new Error("Contact was not persisted");
  return persisted;
}

/**
 * Inserts the already-confirmed import candidates as one transaction.  A
 * malformed candidate, concurrent capacity change, or persistence mismatch
 * rolls back every insert; duplicates that existed at confirmation time are
 * intentionally reported and skipped rather than overwriting local contacts.
 */
export async function mergeImportedContacts(
  database: SQLiteDatabase,
  candidates: readonly Contact[],
  authority?: ContactImportAuthority,
): Promise<ContactImportMergeResult> {
  const canonical = candidates.map((candidate) => revalidateContact(candidate));
  if (canonical.length > MAX_CONTACTS)
    throw new Error("Contact import is too large");
  const identities = new Set<string>();
  const addresses = new Set<string>();
  const labels = new Set<string>();
  for (const contact of canonical) {
    if (
      identities.has(contact.id) ||
      addresses.has(contactAddressKey(contact.address)) ||
      labels.has(contact.label.toLocaleLowerCase()) ||
      contact.checkedOutsideWrenAt !== undefined
    ) {
      throw new Error("Contact import candidates are invalid");
    }
    identities.add(contact.id);
    addresses.add(contactAddressKey(contact.address));
    labels.add(contact.label.toLocaleLowerCase());
  }
  let result: ContactImportMergeResult | undefined;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    assertImportAuthority(authority);
    const existing = await listContactsInTransaction(transaction);
    assertImportAuthority(authority);
    const existingAddresses = new Set(
      existing.map((contact) => contactAddressKey(contact.address)),
    );
    const existingLabels = new Set(
      existing.map((contact) => contact.label.toLocaleLowerCase()),
    );
    const existingIds = new Set(existing.map((contact) => contact.id));
    const inserted = canonical.filter(
      (contact) =>
        !existingAddresses.has(contactAddressKey(contact.address)) &&
        !existingLabels.has(contact.label.toLocaleLowerCase()) &&
        !existingIds.has(contact.id),
    );
    if (existing.length + inserted.length > MAX_CONTACTS) {
      throw new Error("Contact import exceeds capacity");
    }
    for (const contact of inserted) {
      assertImportAuthority(authority);
      const write = await transaction.runAsync(
        `INSERT INTO contacts (
           id, label, address, note, created_at, updated_at,
           checked_outside_wren_at
         ) VALUES (
           $id, $label, $address, $note, $createdAt, $updatedAt,
           $checkedOutsideWrenAt
         )`,
        contactParameters(contact),
      );
      assertImportAuthority(authority);
      if (write.changes !== 1)
        throw new Error("Contact import was not inserted");
    }
    assertImportAuthority(authority);
    const after = await listContactsInTransaction(transaction);
    assertImportAuthority(authority);
    const afterById = new Map(
      after.map((candidate) => [candidate.id, candidate]),
    );
    const persisted = inserted.map((contact) => afterById.get(contact.id));
    if (
      persisted.some(
        (contact, index) =>
          !contact || !contactEquals(contact, inserted[index]!),
      )
    ) {
      throw new Error("Contact import persistence verification failed");
    }
    // Expo SQLite commits after this task resolves. This synchronous fence is
    // therefore the final authority check immediately before commit starts.
    assertImportAuthority(authority);
    result = Object.freeze({
      inserted: Object.freeze(persisted as Contact[]),
      skippedDuplicateCount: canonical.length - inserted.length,
    });
  });
  if (!result) throw new Error("Contact import was not persisted");
  return result;
}

function metadataRecord(input: unknown): {
  readonly label: unknown;
  readonly note: unknown;
  readonly expectedUpdatedAt: unknown;
  readonly updatedAt: unknown;
  readonly checkedOutsideWrenAt: unknown;
} {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("Invalid contact metadata");
  }
  const allowed = new Set([
    "label",
    "note",
    "expectedUpdatedAt",
    "updatedAt",
    "checkedOutsideWrenAt",
  ]);
  const values: Record<string, unknown> = {};
  try {
    const prototype = Object.getPrototypeOf(input);
    if (prototype !== Object.prototype && prototype !== null) {
      throw new Error("Invalid contact metadata");
    }
    for (const key of Reflect.ownKeys(input)) {
      if (typeof key !== "string" || !allowed.has(key)) {
        throw new Error("Invalid contact metadata");
      }
      const descriptor = Object.getOwnPropertyDescriptor(input, key);
      if (!descriptor?.enumerable || !("value" in descriptor)) {
        throw new Error("Invalid contact metadata");
      }
      values[key] = descriptor.value;
    }
  } catch {
    throw new Error("Invalid contact metadata");
  }
  if (
    !Object.hasOwn(values, "label") ||
    !Object.hasOwn(values, "expectedUpdatedAt") ||
    !Object.hasOwn(values, "updatedAt") ||
    !Object.hasOwn(values, "checkedOutsideWrenAt")
  ) {
    throw new Error("Invalid contact metadata");
  }
  return {
    label: values.label,
    note: values.note,
    expectedUpdatedAt: values.expectedUpdatedAt,
    updatedAt: values.updatedAt,
    checkedOutsideWrenAt: values.checkedOutsideWrenAt,
  };
}

export async function updateContactMetadata(
  database: SQLiteDatabase,
  candidateId: string,
  metadata: ContactMetadataUpdate,
): Promise<Contact> {
  const id = canonicalizeContactId(candidateId);
  const update = metadataRecord(metadata);
  let persisted: Contact | undefined;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const contacts = await listContactsInTransaction(transaction);
    const existing = contacts.find((candidate) => candidate.id === id);
    if (!existing) throw new Error("Contact does not exist");
    if (
      !Number.isSafeInteger(update.expectedUpdatedAt) ||
      update.expectedUpdatedAt !== existing.updatedAt
    ) {
      throw new Error("Contact changed since it was loaded");
    }
    const canonical = revalidateContact({
      id: existing.id,
      label: update.label,
      address: existing.address,
      ...(update.note === undefined ? {} : { note: update.note }),
      createdAt: existing.createdAt,
      updatedAt: update.updatedAt,
      ...(update.checkedOutsideWrenAt === undefined
        ? {}
        : { checkedOutsideWrenAt: update.checkedOutsideWrenAt }),
    });
    if (
      existing.checkedOutsideWrenAt === undefined
        ? canonical.checkedOutsideWrenAt !== undefined &&
          canonical.checkedOutsideWrenAt !== canonical.updatedAt
        : canonical.checkedOutsideWrenAt !== undefined &&
          canonical.checkedOutsideWrenAt !== existing.checkedOutsideWrenAt
    ) {
      throw new Error("Contact outside-check transition is invalid");
    }
    if (canonical.updatedAt <= existing.updatedAt) {
      throw new Error("Contact update time must advance");
    }
    if (
      contacts.some(
        (candidate) =>
          candidate.id !== id &&
          candidate.label.toLowerCase() === canonical.label.toLowerCase(),
      )
    ) {
      throw new Error("Contact label already exists");
    }

    const result = await transaction.runAsync(
      `UPDATE contacts
       SET label = $label, note = $note, updated_at = $updatedAt,
           checked_outside_wren_at = $checkedOutsideWrenAt
       WHERE id = $id AND address = $address AND created_at = $createdAt
         AND updated_at = $expectedUpdatedAt`,
      {
        ...contactParameters(canonical),
        $expectedUpdatedAt: update.expectedUpdatedAt as number,
      },
    );
    if (result.changes !== 1) throw new Error("Contact was not updated");

    const after = await listContactsInTransaction(transaction);
    persisted = after.find((candidate) => candidate.id === id);
    if (!persisted || !contactEquals(persisted, canonical)) {
      throw new Error("Persisted contact verification failed");
    }
  });
  if (!persisted) throw new Error("Contact was not persisted");
  return persisted;
}

export async function deleteContact(
  database: SQLiteDatabase,
  candidateId: string,
  expectedUpdatedAt?: number,
): Promise<void> {
  const id = canonicalizeContactId(candidateId);
  if (
    expectedUpdatedAt !== undefined &&
    (!Number.isSafeInteger(expectedUpdatedAt) || expectedUpdatedAt <= 0)
  ) {
    throw new Error("Invalid expected contact update time");
  }
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const contacts = await listContactsInTransaction(transaction);
    if (!contacts.some((contact) => contact.id === id)) {
      throw new Error("Contact does not exist");
    }
    const result = await transaction.runAsync(
      expectedUpdatedAt === undefined
        ? "DELETE FROM contacts WHERE id = $id"
        : "DELETE FROM contacts WHERE id = $id AND updated_at = $expectedUpdatedAt",
      expectedUpdatedAt === undefined
        ? { $id: id }
        : { $id: id, $expectedUpdatedAt: expectedUpdatedAt },
    );
    if (result.changes !== 1) throw new Error("Contact was not deleted");
    const after = await listContactsInTransaction(transaction);
    if (after.some((contact) => contact.id === id)) {
      throw new Error("Contact deletion verification failed");
    }
  });
}

function contactParameters(contact: Contact) {
  return {
    $id: contact.id,
    $label: contact.label,
    $address: contact.address,
    $note: contact.note ?? null,
    $createdAt: contact.createdAt,
    $updatedAt: contact.updatedAt,
    $checkedOutsideWrenAt: contact.checkedOutsideWrenAt ?? null,
  };
}
