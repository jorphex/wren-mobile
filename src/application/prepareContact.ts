import {
  contactAddressKey,
  createContact,
  createContactId,
  MAX_CONTACTS,
  type Contact,
} from "../domain/contact";

export type ContactPreparationErrorCode =
  | "capacity-reached"
  | "duplicate-address"
  | "duplicate-label"
  | "identity-collision"
  | "invalid-input"
  | "secure-random-unavailable";

export class ContactPreparationError extends Error {
  constructor(readonly code: ContactPreparationErrorCode) {
    super(`Contact preparation failed: ${code}`);
    this.name = "ContactPreparationError";
  }
}

export interface NewContactInput {
  readonly label: string;
  readonly address: string;
  readonly note: string;
  /** User attestation only; Wren does not verify the address. */
  readonly checkedOutsideWren: boolean;
}

/**
 * Canonicalize and deduplicate a contact before the confirmation screen.
 * The injected byte source must be native cryptographic randomness.
 */
export async function prepareNewContact(
  input: NewContactInput,
  existing: readonly Contact[],
  now: number,
  randomBytes: (length: number) => Promise<Uint8Array>,
): Promise<Contact> {
  if (existing.length >= MAX_CONTACTS) {
    throw new ContactPreparationError("capacity-reached");
  }
  let canonical: Contact;
  try {
    if (typeof input.checkedOutsideWren !== "boolean") {
      throw new Error("Invalid outside-check attestation");
    }
    canonical = createContact({
      id: "contact:00000000000000000000000000000000",
      label: input.label,
      address: input.address,
      ...(input.note.trim() ? { note: input.note } : {}),
      createdAt: now,
      updatedAt: now,
      ...(input.checkedOutsideWren ? { checkedOutsideWrenAt: now } : {}),
    });
  } catch {
    throw new ContactPreparationError("invalid-input");
  }

  if (
    existing.some(
      (contact) =>
        contactAddressKey(contact.address) ===
        contactAddressKey(canonical.address),
    )
  ) {
    throw new ContactPreparationError("duplicate-address");
  }
  if (
    existing.some(
      (contact) =>
        contact.label.toLowerCase() === canonical.label.toLowerCase(),
    )
  ) {
    throw new ContactPreparationError("duplicate-label");
  }

  for (let attempt = 0; attempt < 3; attempt += 1) {
    let id: string;
    try {
      id = createContactId(await randomBytes(16));
    } catch {
      throw new ContactPreparationError("secure-random-unavailable");
    }
    if (!existing.some((contact) => contact.id === id)) {
      return createContact({ ...canonical, id });
    }
  }
  throw new ContactPreparationError("identity-collision");
}
