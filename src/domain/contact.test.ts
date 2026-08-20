import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  canonicalizeContactId,
  contactAddressKey,
  createContact,
  createContactId,
  MAX_CONTACT_LABEL_LENGTH,
  MAX_CONTACT_NOTE_LENGTH,
  revalidateContact,
  revalidateContactBook,
} from "./contact";

const ID_A = "contact:000102030405060708090a0b0c0d0e0f";
const ID_B = "contact:101112131415161718191a1b1c1d1e1f";
const ADDRESS_A = "0x52908400098527886E0F7030069857D2E4169EE7";
const ADDRESS_B = "0xde709f2102306220921060314715629080e2fb77";
const CREATED_AT = 1_700_000_000_000;
const UPDATED_AT = 1_700_000_000_001;
const TIMES = { createdAt: CREATED_AT, updatedAt: UPDATED_AT } as const;

describe("contacts", () => {
  test("derives a deterministic stable local identifier from exactly 16 bytes", () => {
    const bytes = Uint8Array.from({ length: 16 }, (_, index) => index);
    assert.equal(createContactId(bytes), ID_A);
    assert.equal(createContactId(bytes), ID_A);
    assert.equal(canonicalizeContactId(ID_A), ID_A);

    assert.throws(() => createContactId(new Uint8Array(15)));
    assert.throws(() => createContactId(new Uint8Array(17)));
    assert.throws(() => canonicalizeContactId(`contact:${"A".repeat(32)}`));
    assert.throws(() => canonicalizeContactId("contact:1234"));
  });

  test("canonicalizes bounded form input and deeply fixes the contact identity", () => {
    const contact = createContact({
      id: ID_A,
      label: "  Alice\u00a0\u00a0Smith  ",
      address: ADDRESS_A.toLowerCase(),
      note: "  Met\u00a0at   Devcon  ",
      checkedOutsideWrenAt: UPDATED_AT,
      ...TIMES,
    });

    assert.deepEqual(contact, {
      id: ID_A,
      label: "Alice Smith",
      address: ADDRESS_A,
      note: "Met at Devcon",
      checkedOutsideWrenAt: UPDATED_AT,
      ...TIMES,
    });
    assert.equal(Object.isFrozen(contact), true);
    assert.equal(contactAddressKey(contact.address), ADDRESS_A.toLowerCase());

    const edited = createContact({
      id: contact.id,
      label: "Alice",
      address: contact.address,
      createdAt: contact.createdAt,
      updatedAt: UPDATED_AT + 1,
    });
    assert.equal(edited.id, contact.id);
    assert.equal(Object.hasOwn(edited, "note"), false);
  });

  test("is chain-agnostic and rejects extra entity fields", () => {
    const contact = createContact({
      id: ID_A,
      label: "Alice",
      address: ADDRESS_A,
      ...TIMES,
    });
    assert.equal(Object.hasOwn(contact, "chainId"), false);
    assert.throws(() =>
      createContact({
        id: ID_A,
        label: "Alice",
        address: ADDRESS_A,
        ...TIMES,
        chainId: "eip155:1",
      } as unknown as Parameters<typeof createContact>[0]),
    );
  });

  test("rejects malformed addresses and unsafe or overlong text", () => {
    for (const address of [
      "0x1234",
      "0x52908400098527886E0F7030069857D2E4169Ee7",
      `${ADDRESS_A}\u202e`,
    ]) {
      assert.throws(() =>
        createContact({ id: ID_A, label: "Alice", address, ...TIMES }),
      );
    }

    for (const label of [
      "",
      "Alice\nSmith",
      "Alice\u2066Smith",
      "Alice\ud800Smith",
      "Alice\ufdd0Smith",
      "x".repeat(MAX_CONTACT_LABEL_LENGTH + 1),
    ]) {
      assert.throws(() =>
        createContact({ id: ID_A, label, address: ADDRESS_A, ...TIMES }),
      );
    }
    assert.throws(() =>
      createContact({
        id: ID_A,
        label: "Alice",
        address: ADDRESS_A,
        note: "x".repeat(MAX_CONTACT_NOTE_LENGTH + 1),
        ...TIMES,
      }),
    );
  });

  test("strictly revalidates exact canonical persisted data", () => {
    const canonical = {
      id: ID_A,
      label: "Alice Smith",
      address: ADDRESS_A,
      note: "Met at Devcon",
      ...TIMES,
    };
    assert.deepEqual(revalidateContact(canonical), canonical);

    for (const candidate of [
      { ...canonical, address: ADDRESS_A.toLowerCase() },
      { ...canonical, address: ` ${ADDRESS_A}` },
      { ...canonical, label: " Alice Smith" },
      { ...canonical, label: "A\u0301lice" },
      { ...canonical, note: "" },
      { ...canonical, createdAt: 0 },
      { ...canonical, updatedAt: CREATED_AT - 1 },
      { ...canonical, updatedAt: 1.5 },
      { ...canonical, unexpected: true },
      [canonical],
    ]) {
      assert.throws(() => revalidateContact(candidate));
    }

    let getterRead = false;
    const accessor = { ...canonical } as Record<string, unknown>;
    Object.defineProperty(accessor, "label", {
      enumerable: true,
      get: () => {
        getterRead = true;
        return "Alice Smith";
      },
    });
    assert.throws(() => revalidateContact(accessor));
    assert.equal(getterRead, false);
  });

  test("records only a bounded, exact user outside-check timestamp", () => {
    const checked = createContact({
      id: ID_A,
      label: "Alice",
      address: ADDRESS_A,
      checkedOutsideWrenAt: CREATED_AT,
      ...TIMES,
    });
    assert.equal(checked.checkedOutsideWrenAt, CREATED_AT);
    assert.equal(Object.isFrozen(checked), true);

    for (const checkedOutsideWrenAt of [
      0,
      1.5,
      CREATED_AT - 1,
      UPDATED_AT + 1,
      Number.MAX_SAFE_INTEGER + 1,
    ]) {
      assert.throws(() =>
        createContact({
          id: ID_A,
          label: "Alice",
          address: ADDRESS_A,
          checkedOutsideWrenAt,
          ...TIMES,
        }),
      );
    }
    assert.throws(() =>
      revalidateContact({
        id: ID_A,
        label: "Alice",
        address: ADDRESS_A,
        checkedOutsideWrenAt: "1700000000000",
        ...TIMES,
      }),
    );
  });

  test("books use stable IDs and reject address or normalized-label collisions", () => {
    const alice = revalidateContact({
      id: ID_A,
      label: "Alice",
      address: ADDRESS_A,
      ...TIMES,
    });
    const another = revalidateContact({
      id: ID_B,
      label: "Bob",
      address: ADDRESS_B,
      ...TIMES,
    });
    const book = revalidateContactBook({ [ID_A]: alice, [ID_B]: another });

    assert.equal(Object.isFrozen(book), true);
    assert.equal(Object.isFrozen(book[ID_A]), true);
    assert.equal(book[ID_A]?.label, "Alice");

    assert.throws(() =>
      revalidateContactBook({
        [ID_A]: alice,
        [ID_B]: { ...another, address: ADDRESS_A },
      }),
    );
    assert.throws(() =>
      revalidateContactBook({
        [ID_A]: alice,
        [ID_B]: { ...another, id: ID_A },
      }),
    );
    assert.throws(() =>
      revalidateContactBook({
        [ID_A]: alice,
        [ID_B]: { ...another, label: "ALICE" },
      }),
    );
  });
});
