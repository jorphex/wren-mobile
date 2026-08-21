import assert from "node:assert/strict";
import { test } from "node:test";

import { createContact } from "../domain/contact";
import { searchContacts } from "./contactSearch";

const contacts = Object.freeze([
  createContact({
    id: "contact:00000000000000000000000000000001",
    label: "Alice Smith",
    address: "0x00000000000000000000000000000000000000aa",
    note: "Treasury",
    createdAt: 1,
    updatedAt: 1,
  }),
  createContact({
    id: "contact:00000000000000000000000000000002",
    label: "Bob",
    address: "0x00000000000000000000000000000000000000bb",
    createdAt: 1,
    updatedAt: 1,
  }),
]);

test("contact search is bounded local matching over label, full address, and note", () => {
  assert.deepEqual(searchContacts(contacts, " alice "), [contacts[0]]);
  assert.deepEqual(searchContacts(contacts, "00aa"), [contacts[0]]);
  assert.deepEqual(searchContacts(contacts, "treasury"), [contacts[0]]);
  assert.deepEqual(searchContacts(contacts, ""), contacts);
  assert.deepEqual(searchContacts(contacts, "missing"), []);
});
