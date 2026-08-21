import assert from "node:assert/strict";
import { test } from "node:test";

import { createContact } from "../domain/contact";
import { parseWrenContactArchive } from "../domain/contactArchive";
import { contactImportSummary, previewContactImport } from "./contactImport";

const existing = createContact({
  id: "contact:00000000000000000000000000000001",
  label: "Alice",
  address: "0x00000000000000000000000000000000000000aa",
  createdAt: 1,
  updatedAt: 1,
});
const archive = parseWrenContactArchive(
  '{"format":"wren-contacts","version":1,"exportedAt":1,"contacts":[{"label":"ALICE two","address":"0x00000000000000000000000000000000000000aa"},{"label":"Bob","address":"0x00000000000000000000000000000000000000bb"}]}',
);

test("contact import previews duplicates without importing an identity or attestation", async () => {
  const preview = await previewContactImport(archive, [existing], 2, async () =>
    Uint8Array.from({ length: 16 }, (_, index) => index + 1),
  );
  assert.equal(preview.duplicateCount, 1);
  assert.equal(preview.candidates.length, 1);
  assert.equal(preview.candidates[0]?.label, "Bob");
  assert.equal(preview.candidates[0]?.checkedOutsideWrenAt, undefined);
  assert.equal(preview.wouldExceedCapacity, false);
  assert.match(contactImportSummary(preview), /1 duplicate/u);
});
