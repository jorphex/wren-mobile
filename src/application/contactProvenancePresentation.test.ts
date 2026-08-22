import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  compactContactOutsideWrenStatus,
  contactOutsideWrenStatus,
  outsideWrenCheckDate,
} from "./contactProvenancePresentation";

const editor = readFileSync("src/components/ContactEditor.tsx", "utf8");
const checkbox = readFileSync("src/components/WrenCheckbox.tsx", "utf8");
const addContact = readFileSync("app/contacts/add.tsx", "utf8");
const contactList = readFileSync("app/contacts/index.tsx", "utf8");
const send = readFileSync("app/send/index.tsx", "utf8");
const sendComposer = readFileSync(
  "src/components/send/SendComposer.tsx",
  "utf8",
);

test("contact provenance is a 48dp user-attestation control, not verification", () => {
  assert.match(editor, /<WrenCheckbox/u);
  assert.match(checkbox, /accessibilityRole="checkbox"/u);
  assert.match(checkbox, /minHeight: wrenTargets\.action/u);
  assert.match(editor, /I checked this address outside Wren/u);
  assert.match(
    editor,
    /Wren records only your statement\. It does not verify this address\./u,
  );
  assert.doesNotMatch(editor, /trusted|safe/iu);
});

test("contact provenance formatting cannot crash on invalid date evidence", () => {
  assert.equal(
    contactOutsideWrenStatus(undefined),
    "Saved on this device — no outside check recorded",
  );
  assert.equal(
    outsideWrenCheckDate(Number.MAX_SAFE_INTEGER),
    "Date unavailable",
  );
  assert.equal(
    contactOutsideWrenStatus(Number.MAX_SAFE_INTEGER),
    "You marked this address as checked outside Wren · Date unavailable",
  );
  assert.equal(
    compactContactOutsideWrenStatus(undefined),
    "Saved · no outside check recorded",
  );
  assert.equal(
    compactContactOutsideWrenStatus(Number.MAX_SAFE_INTEGER),
    "Checked outside Wren · Date unavailable",
  );
});

test("contact review, list, and Send preserve conditional local provenance", () => {
  assert.match(addContact, /contactOutsideWrenStatus/u);
  assert.match(contactList, /compactContactOutsideWrenStatus/u);
  assert.match(send, /compactContactOutsideWrenStatus/u);
  assert.match(contactList, /not verified by Wren/u);
  assert.match(sendComposer, /not verified by Wren/u);
  assert.match(sendComposer, /contactProvenance\(props\.contact\)/u);
  assert.match(sendComposer, /contactProvenance\(item\)/u);
  assert.match(sendComposer, /compactContactOutsideWrenStatus\(/u);
  assert.match(
    sendComposer,
    /<SendAddress value=\{props\.contact\.address\} \/>/u,
  );
});

test("add contact resolves ENS while typing and seeds only an untouched name", () => {
  assert.match(addContact, /createEnsResolutionController\(\)/u);
  assert.match(addContact, /useFocusEffect/u);
  assert.match(addContact, /AppState\.addEventListener/u);
  assert.match(addContact, /ensController\.withdraw\(\)/u);
  assert.match(addContact, /classifyManualRecipientInput\(value\)/u);
  assert.match(addContact, /setEnsStatus\("Looking up ENS…"\)/u);
  assert.match(addContact, /setSuggestedLabel\(observation\.name\)/u);
  assert.match(editor, /labelWasEdited\.current/u);
  assert.match(editor, /suggestedLabel/u);
  assert.match(editor, /props\.onAddressChange\?\.\(value\)/u);
  assert.match(
    addContact,
    /label: value\.label\.trim\(\) \|\| resolvedName \|\| ""/u,
  );
});
