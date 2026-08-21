import assert from "node:assert/strict";
import { test } from "node:test";

import { createContact } from "./contact";
import {
  MAX_CONTACT_ARCHIVE_BYTES,
  parseWrenContactArchive,
  serializeWrenContactArchive,
} from "./contactArchive";

const contact = createContact({
  id: "contact:00000000000000000000000000000001",
  label: "Alice",
  address: "0x00000000000000000000000000000000000000aa",
  note: "Treasury",
  createdAt: 1,
  updatedAt: 1,
});

test("Wren contact archive is a strict versioned local-only projection", () => {
  const archive = serializeWrenContactArchive([contact], 5);
  assert.deepEqual(parseWrenContactArchive(archive), {
    format: "wren-contacts",
    version: 1,
    exportedAt: 5,
    contacts: [{ label: "Alice", address: contact.address, note: "Treasury" }],
  });
  assert.doesNotMatch(archive, /"id"/u, "archive must not contain identities");
});

test("Wren contact archives reject extra fields, unsafe entries, unknown versions, and oversized input", () => {
  for (const value of [
    '{"format":"wren-contacts","version":1,"exportedAt":1,"contacts":[],"extra":true}',
    '{"format":"wren-contacts","version":2,"exportedAt":1,"contacts":[]}',
    '{"format":"wren-contacts","version":1,"exportedAt":1,"contacts":[{"label":"Alice","address":"0x00000000000000000000000000000000000000aa","id":"x"}]}',
    "x".repeat(MAX_CONTACT_ARCHIVE_BYTES + 1),
  ]) {
    assert.throws(() => parseWrenContactArchive(value));
  }
});
