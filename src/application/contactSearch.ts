import { contactAddressKey, type Contact } from "../domain/contact";

/**
 * Small, local-only search used by both Contacts and Send.  It deliberately
 * returns the repository's contacts rather than a second projection so a
 * choice still goes through the normal recipient revalidation path.
 */
export function searchContacts(
  contacts: readonly Contact[],
  candidate: string,
): readonly Contact[] {
  const query = candidate.normalize("NFC").trim().toLocaleLowerCase();
  if (query.length === 0) return contacts;
  return Object.freeze(
    contacts.filter((contact) => {
      const label = contact.label.toLocaleLowerCase();
      const address = contactAddressKey(contact.address);
      const note = contact.note?.toLocaleLowerCase() ?? "";
      return (
        label.includes(query) || address.includes(query) || note.includes(query)
      );
    }),
  );
}
