import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  compactContactOutsideWrenStatus,
  outsideWrenCheckDate,
} from "./contactProvenancePresentation";

const editor = readFileSync("src/components/ContactEditor.tsx", "utf8");
const checkbox = readFileSync("src/components/WrenCheckbox.tsx", "utf8");
const addContact = readFileSync("app/contacts/add.tsx", "utf8");
const contactList = readFileSync("app/contacts/index.tsx", "utf8");
const sendComposer = readFileSync(
  "src/components/send/SendComposer.tsx",
  "utf8",
);

test("contact provenance is a 48dp user-attestation control, not verification", () => {
  assert.match(editor, /<WrenCheckbox/u);
  assert.match(checkbox, /accessibilityRole="checkbox"/u);
  assert.match(checkbox, /minHeight: wrenTargets\.action/u);
  assert.match(editor, /I checked the full address/u);
  assert.match(editor, /Compared character-for-character outside Wren\./u);
  assert.doesNotMatch(editor, /Optional note for you/u);
  assert.doesNotMatch(editor, /initialCheckedOutsideWrenAt/u);
  assert.doesNotMatch(editor, /trusted|safe/iu);
});

test("contact provenance formatting cannot crash on invalid date evidence", () => {
  assert.equal(
    outsideWrenCheckDate(Number.MAX_SAFE_INTEGER),
    "Date unavailable",
  );
  assert.equal(compactContactOutsideWrenStatus(undefined), undefined);
  assert.equal(
    compactContactOutsideWrenStatus(Number.MAX_SAFE_INTEGER),
    "Address checked · Date unavailable",
  );
});

test("contact save, list, and the Send picker preserve conditional local provenance", () => {
  assert.match(addContact, /prepareNewContact/u);
  assert.match(addContact, /insertContact\(database, contact\)/u);
  assert.match(addContact, /actionLabel="Save contact"/u);
  assert.doesNotMatch(addContact, /Confirm contact|Address to save/u);
  assert.match(contactList, /compactContactOutsideWrenStatus/u);
  assert.match(contactList, /not verified by Wren/u);
  assert.match(sendComposer, /not verified by Wren/u);
  assert.match(sendComposer, /contactProvenance\(choice\.contact\)/u);
  assert.doesNotMatch(sendComposer, /contactProvenance\(props\.contact\)/u);
  assert.match(sendComposer, /compactContactOutsideWrenStatus\(/u);
  assert.match(sendComposer, /<ResolvedRecipient/u);
  assert.match(sendComposer, /address=\{props\.contact\.address\}/u);
  assert.match(sendComposer, /\$\{props\.contact\.label\} · Saved contact/u);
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
  assert.match(
    addContact,
    /const addressInput = classifyManualRecipientInput/u,
  );
  assert.match(addContact, /if \(addressInput\.kind === "invalid"\)/u);
  assert.ok(
    addContact.indexOf('addressInput.kind === "invalid"') <
      addContact.indexOf("inFlight.current = true"),
  );
});

test("add contact accepts validated prefills and QR scans without bypassing its form", () => {
  assert.match(
    addContact,
    /useLocalSearchParams<\{ address\?: string \| string\[\] \}>/u,
  );
  assert.match(addContact, /classifyManualRecipientInput\(params\.address\)/u);
  assert.match(addContact, /<WrenCameraScanner/u);
  assert.match(addContact, /parseAddressQr\(result\.data, "native-payment"\)/u);
  assert.match(addContact, /addressChanged\(parsed\.address\)/u);
  assert.match(
    addContact,
    /onLifecycleActive=\{\(\) => \{[\s\S]*scanConsumed\.current = false/u,
  );
  assert.match(addContact, /restoreFocusRef=\{scanLauncherRef\}/u);
  assert.match(addContact, /addressValue=\{address\}/u);
  assert.match(editor, /label="Scan address QR"/u);
});

test("contact editing leads with the address and has an explicit comparison purpose", () => {
  assert.ok(
    editor.indexOf('label="Wallet address"') < editor.indexOf('label="Name"'),
  );
  assert.match(
    editor,
    /onSubmitEditing=\{\(\) => labelRef\.current\?\.focus\(\)\}/u,
  );
  assert.match(editor, /label="I checked the full address"/u);
  assert.match(
    editor,
    /description="Compared character-for-character outside Wren\."/u,
  );
});

test("contact lists stay compact at large text without losing address provenance", () => {
  assert.doesNotMatch(contactList, /divided=/u);
  assert.match(contactList, /Array\.from\(contact\.note\)\.length <= 48/u);
  assert.match(contactList, /compactAddress\(contact\.address\)/u);
  assert.match(contactList, /contactProvenance\(contact\)/u);
});
