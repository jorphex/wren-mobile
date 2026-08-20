import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { createContact, MAX_CONTACTS, type Contact } from "../domain/contact";
import { ContactPreparationError, prepareNewContact } from "./prepareContact";

const existing = createContact({
  id: "contact:00000000000000000000000000000001",
  label: "Alice",
  address: "0x0000000000000000000000000000000000000001",
  createdAt: 1,
  updatedAt: 1,
});

function bytes(value: number): Uint8Array {
  const result = new Uint8Array(16);
  result[15] = value;
  return result;
}

describe("new contact preparation", () => {
  test("canonicalizes the address and retries a real identity collision", async () => {
    let calls = 0;
    const contact = await prepareNewContact(
      {
        label: " Bob ",
        address: "0x00000000000000000000000000000000000000aa",
        note: " work ",
        checkedOutsideWren: true,
      },
      [existing],
      2,
      async () => bytes(++calls),
    );
    assert.equal(calls, 2);
    assert.equal(contact.id, "contact:00000000000000000000000000000002");
    assert.equal(contact.address, "0x00000000000000000000000000000000000000AA");
    assert.equal(contact.label, "Bob");
    assert.equal(contact.note, "work");
    assert.equal(contact.checkedOutsideWrenAt, 2);
  });

  test("classifies duplicate address and label without parsing error text", async () => {
    await assert.rejects(
      prepareNewContact(
        {
          label: "Else",
          address: existing.address,
          note: "",
          checkedOutsideWren: false,
        },
        [existing],
        2,
        async () => bytes(2),
      ),
      (error: unknown) =>
        error instanceof ContactPreparationError &&
        error.code === "duplicate-address",
    );
    await assert.rejects(
      prepareNewContact(
        {
          label: "ALICE",
          address: "0x0000000000000000000000000000000000000002",
          note: "",
          checkedOutsideWren: false,
        },
        [existing],
        2,
        async () => bytes(2),
      ),
      (error: unknown) =>
        error instanceof ContactPreparationError &&
        error.code === "duplicate-label",
    );
  });

  test("fails closed when native secure randomness is unavailable", async () => {
    await assert.rejects(
      prepareNewContact(
        {
          label: "Bob",
          address: "0x0000000000000000000000000000000000000002",
          note: "",
          checkedOutsideWren: false,
        },
        [existing],
        2,
        async () => {
          throw new Error("unavailable");
        },
      ),
      (error: unknown) =>
        error instanceof ContactPreparationError &&
        error.code === "secure-random-unavailable",
    );
  });

  test("classifies capacity before preparing another contact", async () => {
    await assert.rejects(
      prepareNewContact(
        {
          label: "Bob",
          address: "0x0000000000000000000000000000000000000002",
          note: "",
          checkedOutsideWren: false,
        },
        Array<Contact>(MAX_CONTACTS).fill(existing),
        2,
        async () => bytes(2),
      ),
      (error: unknown) =>
        error instanceof ContactPreparationError &&
        error.code === "capacity-reached",
    );
  });

  test("rejects a malformed attestation flag instead of inferring one", async () => {
    await assert.rejects(
      prepareNewContact(
        {
          label: "Bob",
          address: "0x0000000000000000000000000000000000000002",
          note: "",
          checkedOutsideWren: "yes",
        } as unknown as Parameters<typeof prepareNewContact>[0],
        [existing],
        2,
        async () => bytes(2),
      ),
      (error: unknown) =>
        error instanceof ContactPreparationError &&
        error.code === "invalid-input",
    );
  });
});
