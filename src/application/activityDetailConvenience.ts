import type { Account } from "../domain/account";
import { contactAddressKey, type Contact } from "../domain/contact";
import type { TransactionInspectorLocalFacts } from "../domain/transactionInspector";

const TRANSACTION_HASH = /^0x[0-9a-f]{64}$/u;

/** Returns only the other party of a simple transfer, never a contract target. */
export function activityTransferCounterparty(
  local: TransactionInspectorLocalFacts,
): string | undefined {
  if (local.kind !== "native-transfer" && local.kind !== "erc20-transfer") {
    return undefined;
  }
  const counterparty = local.erc20?.recipient ?? local.to;
  return counterparty === local.from ? undefined : counterparty;
}

export type ActivityCounterpartyContactAction =
  | Readonly<{ kind: "save"; address: string }>
  | Readonly<{ kind: "open"; contactId: Contact["id"] }>;

/**
 * Turns a simple-transfer counterparty into one useful contact action. Owned
 * accounts need no duplicate contact; saved contacts open directly instead of
 * leading through a form that can only reject them.
 */
export function activityCounterpartyContactAction(
  local: TransactionInspectorLocalFacts,
  accounts: readonly Account[],
  contacts: readonly Contact[],
): ActivityCounterpartyContactAction | undefined {
  const counterparty = activityTransferCounterparty(local);
  if (!counterparty) return undefined;
  const addressKey = contactAddressKey(counterparty);
  if (
    accounts.some(
      (account) => contactAddressKey(account.address) === addressKey,
    )
  ) {
    return undefined;
  }
  const contact = contacts.find(
    (candidate) => contactAddressKey(candidate.address) === addressKey,
  );
  return contact
    ? Object.freeze({ kind: "open", contactId: contact.id })
    : Object.freeze({ kind: "save", address: counterparty });
}

/** Builds one exact transaction URL under a previously canonicalized explorer. */
export function activityExplorerTransactionUrl(
  explorer: string | null,
  transactionHash: string | null,
): string | undefined {
  if (
    !explorer ||
    !transactionHash ||
    !TRANSACTION_HASH.test(transactionHash)
  ) {
    return undefined;
  }
  try {
    const url = new URL(explorer);
    if (url.protocol !== "https:" || url.username || url.password) {
      return undefined;
    }
    url.search = "";
    url.hash = "";
    url.pathname = `${url.pathname.replace(/\/+$/u, "")}/tx/${transactionHash}`;
    return url.toString();
  } catch {
    return undefined;
  }
}

/** Uses an explicitly selected public account and a configured HTTPS explorer. */
export function activityExplorerAccountUrl(
  explorer: string | null,
  address: string,
): string | undefined {
  if (!explorer || !/^0x[0-9a-fA-F]{40}$/u.test(address)) return undefined;
  try {
    const url = new URL(explorer);
    if (url.protocol !== "https:" || url.username || url.password)
      return undefined;
    url.search = "";
    url.hash = "";
    url.pathname = `${url.pathname.replace(/\/+$/u, "")}/address/${address}`;
    return url.toString();
  } catch {
    return undefined;
  }
}
