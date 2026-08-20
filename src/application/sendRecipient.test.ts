import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { createContact } from "../domain/contact";
import {
  classifyManualRecipientInput,
  revalidateSendRecipient,
  resolveSendRecipient,
  SendRecipientError,
} from "./sendRecipient";

const alice = createContact({
  id: "contact:00000000000000000000000000000001",
  label: "Alice",
  address: "0x00000000000000000000000000000000000000aa",
  createdAt: 1,
  updatedAt: 1,
});

describe("Send recipient selection", () => {
  test("does not allow malformed 0x input to fall back to ENS", () => {
    assert.deepEqual(classifyManualRecipientInput("0xnot-an-address.eth"), {
      kind: "invalid",
      reason: "invalid-address",
    });
    assert.deepEqual(classifyManualRecipientInput("vitalik.eth"), {
      kind: "ens",
      name: "vitalik.eth",
    });
  });
  test("resolves an exact contact ID with explicitly unverified provenance", () => {
    const recipient = resolveSendRecipient(
      { kind: "contact", contactId: alice.id },
      [alice],
    );
    assert.deepEqual(recipient, {
      kind: "contact",
      contactId: alice.id,
      label: "Alice",
      address: alice.address,
      contactUpdatedAt: 1,
      trust: "local-unverified",
    });
    assert.ok(Object.isFrozen(recipient));
  });

  test("canonicalizes a manual address without inventing contact identity", () => {
    assert.deepEqual(
      resolveSendRecipient(
        {
          kind: "address",
          address: " 0x00000000000000000000000000000000000000aa ",
        },
        [alice],
      ),
      { kind: "address", address: alice.address },
    );
  });

  test("rejects the zero address instead of treating a burn as a recipient", () => {
    assert.throws(
      () =>
        resolveSendRecipient(
          {
            kind: "address",
            address: "0x0000000000000000000000000000000000000000",
          },
          [alice],
        ),
      (error: unknown) =>
        error instanceof SendRecipientError && error.code === "invalid-address",
    );
    const zeroContact = createContact({
      ...alice,
      id: "contact:00000000000000000000000000000002",
      address: "0x0000000000000000000000000000000000000000",
    });
    assert.throws(
      () =>
        resolveSendRecipient({ kind: "contact", contactId: zeroContact.id }, [
          zeroContact,
        ]),
      (error: unknown) =>
        error instanceof SendRecipientError && error.code === "invalid-address",
    );
  });

  test("fails closed for stale, deleted, and replaced contact revisions", () => {
    const recipient = resolveSendRecipient(
      { kind: "contact", contactId: alice.id },
      [alice],
    );
    assert.throws(
      () => revalidateSendRecipient(recipient, []),
      (error: unknown) =>
        error instanceof SendRecipientError &&
        error.code === "contact-not-found",
    );
    const edited = createContact({
      ...alice,
      label: "Alice edited",
      updatedAt: 2,
    });
    assert.throws(
      () => revalidateSendRecipient(recipient, [edited]),
      (error: unknown) =>
        error instanceof SendRecipientError && error.code === "contact-changed",
    );
    assert.throws(() =>
      revalidateSendRecipient({ ...recipient, trusted: true }, [alice]),
    );
  });

  test("rejects malformed IDs, addresses, extra fields, arrays, and accessors", () => {
    const invalid: unknown[] = [
      { kind: "contact", contactId: "contact:nope" },
      { kind: "address", address: "nope" },
      { kind: "address", address: alice.address, label: "Alice" },
      [],
    ];
    const accessor = { kind: "address" } as Record<string, unknown>;
    Object.defineProperty(accessor, "address", {
      enumerable: true,
      get: () => alice.address,
    });
    invalid.push(accessor);
    for (const candidate of invalid) {
      assert.throws(() => resolveSendRecipient(candidate, [alice]));
    }
    assert.throws(
      () =>
        resolveSendRecipient({ kind: "contact", contactId: alice.id }, [
          { ...alice, label: " Alice " },
        ]),
      (error: unknown) =>
        error instanceof SendRecipientError &&
        error.code === "contact-state-invalid",
    );
  });
});
