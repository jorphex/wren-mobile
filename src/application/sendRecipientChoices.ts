import type { Account } from "../domain/account";
import { contactAddressKey, type Contact } from "../domain/contact";

export type SendRecipientChoice =
  | Readonly<{
      kind: "account";
      account: Account;
      label: string;
    }>
  | Readonly<{
      kind: "contact";
      contact: Contact;
    }>;

/**
 * Builds the local recipient directory shown by Send. Live Wren accounts are
 * listed first and own an address over a duplicate saved-contact row.
 */
export function sendRecipientChoices(
  accounts: readonly Account[],
  accountLabels: Readonly<Record<string, string>>,
  contacts: readonly Contact[],
  candidate: string,
): readonly SendRecipientChoice[] {
  const query = candidate.normalize("NFC").trim().toLocaleLowerCase();
  const seenAddresses = new Set<string>();
  const choices: SendRecipientChoice[] = [];
  const contactAliases = new Map<string, string>();
  for (const contact of contacts) {
    contactAliases.set(
      contactAddressKey(contact.address),
      `${contact.label}\n${contact.note ?? ""}`,
    );
  }

  for (const account of accounts) {
    const address = contactAddressKey(account.address);
    if (seenAddresses.has(address)) continue;
    seenAddresses.add(address);
    const label =
      accountLabels[account.id] ??
      (account.type === "watch" ? "Watch account" : "Local wallet");
    const searchable = `${label}\n${address}\n${
      account.type === "watch" ? "watch-only account" : "wren account"
    }\n${contactAliases.get(address) ?? ""}`.toLocaleLowerCase();
    if (query.length === 0 || searchable.includes(query)) {
      choices.push(Object.freeze({ kind: "account", account, label }));
    }
  }

  for (const contact of contacts) {
    const address = contactAddressKey(contact.address);
    if (seenAddresses.has(address)) continue;
    seenAddresses.add(address);
    const searchable =
      `${contact.label}\n${address}\n${contact.note ?? ""}`.toLocaleLowerCase();
    if (query.length === 0 || searchable.includes(query)) {
      choices.push(Object.freeze({ kind: "contact", contact }));
    }
  }

  return Object.freeze(choices);
}
