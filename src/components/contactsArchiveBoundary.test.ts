import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

test("contact archive UI bounds reads, serializes confirmation, and cleans cache files", async () => {
  const source = await readFile(
    new URL("../../app/contacts/index.tsx", import.meta.url),
    "utf8",
  );
  assert.match(source, /copyToCacheDirectory: true/u);
  assert.match(source, /const size = pickedFile\.size/u);
  assert.match(source, /pickedFile\.size !== size/u);
  assert.doesNotMatch(source, /asset\.size/u);
  assert.match(source, /size > MAX_CONTACT_ARCHIVE_BYTES/u);
  assert.match(source, /pickedFile\?\.delete\(\)/u);
  assert.match(source, /file\?\.delete\(\)/u);
  assert.match(source, /archiveFlight\.current = true/u);
  assert.match(source, /if \(!importChosen\) finish\(\)/u);
  assert.match(source, /Export plaintext contacts\?/u);
  assert.match(source, /Continue to share/u);
  assert.match(source, /if \(!exportChosen\) finish\(\)/u);
  assert.ok(
    source.indexOf("Export plaintext contacts?") <
      source.indexOf("serializeWrenContactArchive("),
  );
  assert.match(source, /isCurrent\(\)/u);
  assert.match(source, /<FlatList/u);
});

test("contact detail exposes an explicit exact-address copy action", async () => {
  const source = await readFile(
    new URL("../../app/contacts/[id].tsx", import.meta.url),
    "utf8",
  );
  assert.match(source, /Clipboard\.setStringAsync\(contact\.address\)/u);
  assert.match(source, /label="Copy full address"/u);
  assert.match(source, /Full address copied\./u);
  assert.match(source, /Full address could not be copied\./u);
});
