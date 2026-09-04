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
  assert.match(
    source,
    /const isCurrent = \(\) =>\s+generation === archiveGeneration\.current &&\s+archiveFlight\.current &&[\s\S]*?!controller\.signal\.aborted/u,
  );
  assert.match(
    source,
    /const result = await DocumentPicker\.getDocumentAsync\([\s\S]*?if \(!isCurrent\(\)\) return;/u,
  );
  assert.match(
    source,
    /const source = await pickedFile\.text\(\);\s+if \(!isCurrent\(\)\) return;/u,
  );
  assert.match(
    source,
    /const current = await listContacts\(database\);\s+if \(!isCurrent\(\)\) return;/u,
  );
  assert.match(
    source,
    /const preview = await previewContactImport\([\s\S]*?if \(!isCurrent\(\)\) return;[\s\S]*?setPendingImport\(\{ generation, preview \}\)/u,
  );
  assert.match(
    source,
    /generation !== archiveGeneration\.current[\s\S]*?!archiveFlight\.current[\s\S]*?!controller[\s\S]*?controller\.signal\.aborted/u,
  );
  assert.match(
    source,
    /const importAbortRef = useRef<AbortController \| undefined>\(undefined\)/u,
  );
  assert.match(
    source,
    /importAbortRef\.current\?\.abort\(\);[\s\S]*?importAbortRef\.current = undefined/u,
  );
  assert.match(
    source,
    /const controller = new AbortController\(\);[\s\S]*?importAbortRef\.current = controller/u,
  );
  assert.match(
    source,
    /mergeImportedContacts\([\s\S]*?database,[\s\S]*?preview\.candidates,[\s\S]*?\{[\s\S]*?isCurrent,[\s\S]*?signal: controller\.signal/u,
  );
  assert.match(source, /Export plaintext contacts\?/u);
  assert.match(source, /Continue to share/u);
  assert.match(
    source,
    /const confirmExport = useCallback\(\(\) => \{[\s\S]*?if \(exportGeneration === undefined\) return;[\s\S]*?const serialized = serializeWrenContactArchive/u,
  );
  assert.match(source, /isCurrent\(\)/u);
  assert.match(source, /<FlatList/u);
  assert.match(
    source,
    /const listOwnsScroll = !loading && !error && contacts\.length > 0/u,
  );
  assert.match(source, /scroll=\{!listOwnsScroll\}/u);
  assert.equal(source.match(/<FlatList/u)?.length, 1);
});

test("contact detail exposes an explicit exact-address copy action", async () => {
  const source = await readFile(
    new URL("../../app/contacts/[id].tsx", import.meta.url),
    "utf8",
  );
  assert.match(source, /Clipboard\.setStringAsync\(contact\.address\)/u);
  assert.match(
    source,
    /label=\{addressCopied \? "Copied" : "Copy full address"\}/u,
  );
  assert.match(
    source,
    /AccessibilityInfo\.announceForAccessibility\("Full address copied"\)/u,
  );
  assert.match(
    source,
    /mounted\.current = true;[\s\S]*?setAddressCopied\(false\);[\s\S]*?if \(contactId\) void load\(contactId\)/u,
    "copy feedback must reset whenever the route regains focus",
  );
  assert.match(
    source,
    /clearTimeout\(copyFeedbackTimer\.current\);\s*copyFeedbackTimer\.current = undefined;/u,
    "cleared feedback timers must not retain a stale handle",
  );
  assert.match(source, /Full address could not be copied\./u);
});
