import {
  contactAddressKey,
  createContact,
  createContactId,
  MAX_CONTACTS,
  type Contact,
} from "../domain/contact";
import type { WrenContactArchive } from "../domain/contactArchive";

export interface ContactImportPreview {
  readonly candidates: readonly Contact[];
  readonly duplicateCount: number;
  readonly availableCapacity: number;
  readonly wouldExceedCapacity: boolean;
}

function sameLabel(left: string, right: string): boolean {
  return left.toLocaleLowerCase() === right.toLocaleLowerCase();
}

/**
 * Turns a fully parsed archive into new local contacts. Imported IDs and
 * attestations are intentionally not accepted; every inserted contact receives
 * a fresh device-generated ID and remains locally unverified.
 */
export async function previewContactImport(
  archive: WrenContactArchive,
  existing: readonly Contact[],
  now: number,
  randomBytes: (length: number) => Promise<Uint8Array>,
): Promise<ContactImportPreview> {
  if (!Number.isSafeInteger(now) || now <= 0)
    throw new Error("Invalid import time");
  if (existing.length > MAX_CONTACTS)
    throw new Error("Invalid contact capacity");
  const seenAddresses = new Set(
    existing.map((contact) => contactAddressKey(contact.address)),
  );
  const seenLabels = new Set(
    existing.map((contact) => contact.label.toLocaleLowerCase()),
  );
  const seenIds = new Set(existing.map((contact) => contact.id));
  const candidates: Contact[] = [];
  let duplicateCount = 0;

  for (const entry of archive.contacts) {
    const addressKey = contactAddressKey(entry.address);
    const labelKey = entry.label.toLocaleLowerCase();
    if (seenAddresses.has(addressKey) || seenLabels.has(labelKey)) {
      duplicateCount += 1;
      continue;
    }
    let id: ReturnType<typeof createContactId> | undefined;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const next = createContactId(await randomBytes(16));
      if (!seenIds.has(next)) {
        id = next;
        break;
      }
    }
    if (!id) throw new Error("Secure random contact identity collision");
    const canonical = createContact({
      id,
      label: entry.label,
      address: entry.address,
      ...(entry.note === undefined ? {} : { note: entry.note }),
      createdAt: now,
      updatedAt: now,
    });
    seenIds.add(canonical.id);
    seenAddresses.add(addressKey);
    seenLabels.add(labelKey);
    candidates.push(canonical);
  }
  const availableCapacity = MAX_CONTACTS - existing.length;
  return Object.freeze({
    candidates: Object.freeze(candidates),
    duplicateCount,
    availableCapacity,
    wouldExceedCapacity: candidates.length > availableCapacity,
  });
}

export function contactImportSummary(preview: ContactImportPreview): string {
  if (preview.wouldExceedCapacity) {
    return `This import has ${preview.candidates.length} new contacts, but only ${preview.availableCapacity} spaces are available.`;
  }
  if (preview.duplicateCount > 0) {
    return `${preview.candidates.length} new contacts will be added. ${preview.duplicateCount} duplicate${preview.duplicateCount === 1 ? "" : "s"} will be skipped.`;
  }
  return `${preview.candidates.length} new contact${preview.candidates.length === 1 ? "" : "s"} will be added.`;
}

export function importedContactConflicts(
  contact: Contact,
  others: readonly Contact[],
): boolean {
  return others.some(
    (other) =>
      contactAddressKey(other.address) === contactAddressKey(contact.address) ||
      sameLabel(other.label, contact.label),
  );
}
