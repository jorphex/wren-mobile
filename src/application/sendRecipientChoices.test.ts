import assert from "node:assert/strict";
import { test } from "node:test";

import { createSecretAccount, createWatchOnlyAccount } from "../domain/account";
import { createContact } from "../domain/contact";
import { sendRecipientChoices } from "./sendRecipientChoices";

const local = createSecretAccount({
  type: "private-key",
  address: "0x00000000000000000000000000000000000000aa",
  vaultId: "00000000000000000000000000000001",
  derivationPath: null,
});
const watch = createWatchOnlyAccount(
  "0x00000000000000000000000000000000000000bb",
);
const duplicateContact = createContact({
  id: "contact:00000000000000000000000000000001",
  label: "Savings alias",
  address: local.address,
  note: "Long-term",
  createdAt: 1,
  updatedAt: 1,
});
const externalContact = createContact({
  id: "contact:00000000000000000000000000000002",
  label: "Alice",
  address: "0x00000000000000000000000000000000000000cc",
  createdAt: 1,
  updatedAt: 1,
});
const labels = Object.freeze({
  [local.id]: "Main wallet",
  [watch.id]: "Cold watch",
});

test("Send recipient choices list live accounts first and deduplicate saved addresses", () => {
  const choices = sendRecipientChoices(
    [local, watch],
    labels,
    [duplicateContact, externalContact],
    "",
  );

  assert.ok(Object.isFrozen(choices));
  assert.deepEqual(
    choices.map((choice) =>
      choice.kind === "account"
        ? [choice.kind, choice.label, choice.account.address]
        : [choice.kind, choice.contact.label, choice.contact.address],
    ),
    [
      ["account", "Main wallet", local.address],
      ["account", "Cold watch", watch.address],
      ["contact", "Alice", externalContact.address],
    ],
  );
});

test("Send recipient search retains contact aliases for deduplicated account addresses", () => {
  const inputs = [local, watch] as const;
  const contacts = [duplicateContact, externalContact] as const;

  assert.deepEqual(
    sendRecipientChoices(inputs, labels, contacts, "savings alias").map(
      (choice) => choice.kind,
    ),
    ["account"],
  );
  assert.deepEqual(
    sendRecipientChoices(inputs, labels, contacts, "watch-only").map(
      (choice) => choice.kind,
    ),
    ["account"],
  );
  assert.deepEqual(
    sendRecipientChoices(inputs, labels, contacts, "alice").map(
      (choice) => choice.kind,
    ),
    ["contact"],
  );
});
