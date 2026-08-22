import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, test } from "node:test";

import type { SQLiteDatabase } from "expo-sqlite";

import { createContact, MAX_CONTACTS } from "../../domain/contact";
import {
  ContactImportAuthorityExpiredError,
  deleteContact,
  insertContact,
  listContacts,
  mergeImportedContacts,
  updateContactMetadata,
} from "./contacts";
import { migratePublicDatabase } from "./migrations";

function sqliteAdapter(database: DatabaseSync): SQLiteDatabase {
  const adapter = {
    async execAsync(sql: string) {
      database.exec(sql);
    },
    async runAsync(sql: string, parameters?: unknown) {
      const statement = database.prepare(sql);
      return parameters === undefined
        ? statement.run()
        : statement.run(parameters as Record<string, string | number | null>);
    },
    async getFirstAsync(sql: string, parameters?: unknown) {
      const statement = database.prepare(sql);
      return parameters === undefined
        ? statement.get()
        : statement.get(parameters as Record<string, string | number | null>);
    },
    async getAllAsync(sql: string, parameters?: unknown) {
      const statement = database.prepare(sql);
      return parameters === undefined
        ? statement.all()
        : statement.all(parameters as Record<string, string | number | null>);
    },
    async withExclusiveTransactionAsync(
      operation: (transaction: SQLiteDatabase) => Promise<void>,
    ) {
      database.exec("BEGIN EXCLUSIVE");
      try {
        await operation(adapter as unknown as SQLiteDatabase);
        database.exec("COMMIT");
      } catch (error) {
        database.exec("ROLLBACK");
        throw error;
      }
    },
  };
  return adapter as unknown as SQLiteDatabase;
}

function pausedContactInsertAdapter(database: DatabaseSync): Readonly<{
  adapter: SQLiteDatabase;
  insertReached: Promise<void>;
  resumeInsert: () => void;
}> {
  let pauseFirstContactInsert = true;
  let markInsertReached: (() => void) | undefined;
  let releaseInsert: (() => void) | undefined;
  const insertReached = new Promise<void>((resolve) => {
    markInsertReached = resolve;
  });
  const resume = new Promise<void>((resolve) => {
    releaseInsert = resolve;
  });
  const adapter = {
    async execAsync(sql: string) {
      database.exec(sql);
    },
    async runAsync(sql: string, parameters?: unknown) {
      if (pauseFirstContactInsert && /INSERT INTO contacts/u.test(sql)) {
        pauseFirstContactInsert = false;
        if (!markInsertReached) throw new Error("Import pause is unavailable");
        markInsertReached();
        await resume;
      }
      const statement = database.prepare(sql);
      return parameters === undefined
        ? statement.run()
        : statement.run(parameters as Record<string, string | number | null>);
    },
    async getFirstAsync(sql: string, parameters?: unknown) {
      const statement = database.prepare(sql);
      return parameters === undefined
        ? statement.get()
        : statement.get(parameters as Record<string, string | number | null>);
    },
    async getAllAsync(sql: string, parameters?: unknown) {
      const statement = database.prepare(sql);
      return parameters === undefined
        ? statement.all()
        : statement.all(parameters as Record<string, string | number | null>);
    },
    async withExclusiveTransactionAsync(
      operation: (transaction: SQLiteDatabase) => Promise<void>,
    ) {
      database.exec("BEGIN EXCLUSIVE");
      try {
        await operation(adapter as unknown as SQLiteDatabase);
        database.exec("COMMIT");
      } catch (error) {
        database.exec("ROLLBACK");
        throw error;
      }
    },
  };
  return Object.freeze({
    adapter: adapter as unknown as SQLiteDatabase,
    insertReached,
    resumeInsert: () => {
      if (!releaseInsert) throw new Error("Import pause is unavailable");
      releaseInsert();
    },
  });
}

function contact(
  value: number,
  label: string,
  options: {
    readonly note?: string;
    readonly updatedAt?: number;
    readonly checkedOutsideWrenAt?: number;
  } = {},
) {
  const hex = value.toString(16);
  return createContact({
    id: `contact:${hex.padStart(32, "0")}`,
    label,
    address: `0x${hex.padStart(40, "0")}`,
    ...(options.note === undefined ? {} : { note: options.note }),
    ...(options.checkedOutsideWrenAt === undefined
      ? {}
      : { checkedOutsideWrenAt: options.checkedOutsideWrenAt }),
    createdAt: 1_000,
    updatedAt: options.updatedAt ?? 1_000,
  });
}

describe("SQLite contact repository", () => {
  test("creates, reads, and deterministically sorts exact contacts", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    const beta = contact(2, "beta", { note: "Known from work" });
    const alpha = contact(1, "Alpha");

    assert.deepEqual(await insertContact(adapter, beta), beta);
    assert.deepEqual(await insertContact(adapter, alpha), alpha);
    const contacts = await listContacts(adapter);

    assert.ok(Object.isFrozen(contacts));
    assert.deepEqual(contacts, [alpha, beta]);
    assert.equal(
      database.prepare("SELECT note FROM contacts WHERE id = ?").get(alpha.id)
        ?.note,
      null,
    );
    database.close();
  });

  test("updates metadata while preserving identity, address, and creation time", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    const original = contact(1, "Alice", { note: "Old note" });
    await insertContact(adapter, original);

    const updated = await updateContactMetadata(adapter, original.id, {
      label: "Alice Cooper",
      note: undefined,
      expectedUpdatedAt: 1_000,
      updatedAt: 2_000,
      checkedOutsideWrenAt: undefined,
    });

    assert.deepEqual(updated, {
      id: original.id,
      label: "Alice Cooper",
      address: original.address,
      createdAt: original.createdAt,
      updatedAt: 2_000,
    });
    assert.equal(
      database
        .prepare("SELECT note FROM contacts WHERE id = ?")
        .get(original.id)?.note,
      null,
    );
    await assert.rejects(() =>
      updateContactMetadata(adapter, original.id, {
        label: "Alice Cooper",
        expectedUpdatedAt: 2_000,
        updatedAt: 2_000,
        checkedOutsideWrenAt: undefined,
      }),
    );
    database.close();
  });

  test("preserves or removes only the user's bounded outside-check attestation", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    const original = contact(1, "Alice", {
      checkedOutsideWrenAt: 1_000,
    });
    await insertContact(adapter, original);

    const preserved = await updateContactMetadata(adapter, original.id, {
      label: "Alice",
      expectedUpdatedAt: original.updatedAt,
      updatedAt: 2_000,
      checkedOutsideWrenAt: original.checkedOutsideWrenAt,
    });
    assert.equal(preserved.checkedOutsideWrenAt, 1_000);
    assert.equal(preserved.address, original.address);
    assert.equal(preserved.createdAt, original.createdAt);

    const unchecked = await updateContactMetadata(adapter, original.id, {
      label: "Alice",
      expectedUpdatedAt: preserved.updatedAt,
      updatedAt: 3_000,
      checkedOutsideWrenAt: undefined,
    });
    assert.equal(unchecked.checkedOutsideWrenAt, undefined);
    assert.equal(
      database
        .prepare("SELECT checked_outside_wren_at FROM contacts WHERE id = ?")
        .get(original.id)?.checked_outside_wren_at,
      null,
    );

    await assert.rejects(() =>
      updateContactMetadata(adapter, original.id, {
        label: "Alice",
        expectedUpdatedAt: unchecked.updatedAt,
        updatedAt: 4_000,
        checkedOutsideWrenAt: 4_001,
      }),
    );
    await assert.rejects(
      () =>
        updateContactMetadata(adapter, original.id, {
          label: "Alice",
          expectedUpdatedAt: unchecked.updatedAt,
          updatedAt: 4_000,
          checkedOutsideWrenAt: unchecked.updatedAt,
        }),
      /transition/u,
    );
    const rechecked = await updateContactMetadata(adapter, original.id, {
      label: "Alice",
      expectedUpdatedAt: unchecked.updatedAt,
      updatedAt: 4_000,
      checkedOutsideWrenAt: 4_000,
    });
    assert.equal(rechecked.checkedOutsideWrenAt, 4_000);
    database.close();
  });

  test("rejects a backdated attestation on first persistence", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    await assert.rejects(
      () =>
        insertContact(
          adapter,
          contact(1, "Alice", {
            updatedAt: 2_000,
            checkedOutsideWrenAt: 1_000,
          }),
        ),
      /transition/u,
    );
    database.close();
  });

  test("rejects duplicate identities, addresses, and case-insensitive labels", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    const alice = contact(1, "Ålice");
    await insertContact(adapter, alice);

    await assert.rejects(() => insertContact(adapter, alice));
    await assert.rejects(() =>
      insertContact(
        adapter,
        createContact({
          ...contact(2, "Bob"),
          address: alice.address.toLowerCase(),
        }),
      ),
    );
    await assert.rejects(() => insertContact(adapter, contact(3, "åLICE")));
    await insertContact(adapter, contact(4, "Bob"));
    await assert.rejects(() =>
      updateContactMetadata(adapter, alice.id, {
        label: "bob",
        expectedUpdatedAt: 1_000,
        updatedAt: 2_000,
        checkedOutsideWrenAt: undefined,
      }),
    );
    assert.deepEqual(
      (await listContacts(adapter)).map((entry) => entry.label),
      ["Bob", "Ålice"],
    );
    database.close();
  });

  test("rejects stale editors without overwriting the newer contact", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    const alice = contact(1, "Alice");
    await insertContact(adapter, alice);

    await updateContactMetadata(adapter, alice.id, {
      label: "Alice One",
      expectedUpdatedAt: alice.updatedAt,
      updatedAt: alice.updatedAt + 1,
      checkedOutsideWrenAt: undefined,
    });
    await assert.rejects(
      () =>
        updateContactMetadata(adapter, alice.id, {
          label: "Alice Two",
          expectedUpdatedAt: alice.updatedAt,
          updatedAt: alice.updatedAt + 2,
          checkedOutsideWrenAt: undefined,
        }),
      /changed since/i,
    );
    assert.equal((await listContacts(adapter))[0]?.label, "Alice One");
    database.close();
  });

  test("deletes only an exact existing contact identity", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    const alice = contact(1, "Alice");
    await insertContact(adapter, alice);

    await assert.rejects(() =>
      deleteContact(adapter, "contact:00000000000000000000000000000002"),
    );
    const updated = await updateContactMetadata(adapter, alice.id, {
      label: "Alice updated",
      expectedUpdatedAt: alice.updatedAt,
      updatedAt: alice.updatedAt + 1,
      checkedOutsideWrenAt: undefined,
    });
    await assert.rejects(() =>
      deleteContact(adapter, alice.id, alice.updatedAt),
    );
    await deleteContact(adapter, updated.id, updated.updatedAt);
    assert.deepEqual(await listContacts(adapter), []);
    await assert.rejects(() => deleteContact(adapter, alice.id));
    database.close();
  });

  test("fails closed on corrupt rows before reads or writes", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    const alice = contact(1, "Alice");
    await insertContact(adapter, alice);
    database.exec(`
      PRAGMA ignore_check_constraints = ON;
      UPDATE contacts SET label = ' Alice ' WHERE id = '${alice.id}';
      PRAGMA ignore_check_constraints = OFF;
    `);

    await assert.rejects(() => listContacts(adapter));
    await assert.rejects(() => insertContact(adapter, contact(2, "Bob")));
    assert.equal(
      database.prepare("SELECT count(*) AS count FROM contacts").get()?.count,
      1,
    );
    database.close();
  });

  test("enforces the 1,000-contact capacity before inserting", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    const statement = database.prepare(
      `INSERT INTO contacts (id, label, address, note, created_at, updated_at)
       VALUES (?, ?, ?, NULL, 1000, 1000)`,
    );
    for (let value = 1; value <= MAX_CONTACTS; value += 1) {
      const entry = contact(
        value,
        `Contact ${value.toString().padStart(4, "0")}`,
      );
      statement.run(entry.id, entry.label, entry.address);
    }

    await assert.rejects(
      () => insertContact(adapter, contact(MAX_CONTACTS + 1, "Overflow")),
      /capacity/i,
    );
    assert.equal((await listContacts(adapter)).length, MAX_CONTACTS);
    database.close();
  });

  test("merges a confirmed import atomically while skipping existing duplicates", async () => {
    const database = new DatabaseSync(":memory:");
    const adapter = sqliteAdapter(database);
    await migratePublicDatabase(adapter);
    const alice = contact(1, "Alice");
    const bob = contact(2, "Bob", { updatedAt: 2_000 });
    await insertContact(adapter, alice);

    const result = await mergeImportedContacts(adapter, [alice, bob]);
    assert.deepEqual(result, { inserted: [bob], skippedDuplicateCount: 1 });
    assert.deepEqual(await listContacts(adapter), [alice, bob]);

    await assert.rejects(
      () =>
        mergeImportedContacts(adapter, [
          contact(3, "Carol"),
          contact(4, "Carol"),
        ]),
      /invalid/u,
    );
    assert.deepEqual(
      (await listContacts(adapter)).map((entry) => entry.label),
      ["Alice", "Bob"],
    );
    database.close();
  });

  test("rolls back an import when the route-owned authority expires during a paused write", async () => {
    const database = new DatabaseSync(":memory:");
    const setupAdapter = sqliteAdapter(database);
    await migratePublicDatabase(setupAdapter);
    const paused = pausedContactInsertAdapter(database);
    const controller = new AbortController();
    let focused = true;

    const importing = mergeImportedContacts(
      paused.adapter,
      [contact(1, "Blurred import")],
      {
        isCurrent: () => focused,
        signal: controller.signal,
      },
    );
    await paused.insertReached;
    focused = false;
    controller.abort();
    paused.resumeInsert();

    await assert.rejects(importing, ContactImportAuthorityExpiredError);
    assert.deepEqual(await listContacts(setupAdapter), []);
    database.close();
  });
});
