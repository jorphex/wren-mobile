import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, test } from "node:test";

import type { SQLiteDatabase } from "expo-sqlite";

import {
  createDappGuardrailScope,
  createDappGuardrailSessionScopeId,
} from "../../domain/dappGuardrail";
import {
  CREATE_SESSION_GUARDRAILS_SCHEMA,
  SESSION_GUARDRAIL_SCHEMA_COLUMNS,
  listSessionGuardrails,
  readSessionGuardrail,
  removeSessionGuardrail,
  removeSessionGuardrailsForSessionScopes,
  saveSessionGuardrail,
  subscribeToSessionGuardrails,
} from "./sessionGuardrails";

function sqlite(
  raw: DatabaseSync,
  afterWrite?: (sql: string) => void,
): SQLiteDatabase {
  const database = {
    async execAsync(sql: string) {
      raw.exec(sql);
    },
    async runAsync(sql: string, parameters?: unknown) {
      const statement = raw.prepare(sql);
      const result =
        parameters === undefined
          ? statement.run()
          : statement.run(parameters as Record<string, string | number | null>);
      afterWrite?.(sql);
      return result;
    },
    async getFirstAsync(sql: string, parameters?: unknown) {
      const statement = raw.prepare(sql);
      return parameters === undefined
        ? statement.get()
        : statement.get(parameters as Record<string, string | number | null>);
    },
    async getAllAsync(sql: string, parameters?: unknown) {
      const statement = raw.prepare(sql);
      return parameters === undefined
        ? statement.all()
        : statement.all(parameters as Record<string, string | number | null>);
    },
    async withExclusiveTransactionAsync(
      operation: (transaction: SQLiteDatabase) => Promise<void>,
    ) {
      raw.exec("BEGIN EXCLUSIVE");
      try {
        await operation(database as unknown as SQLiteDatabase);
        raw.exec("COMMIT");
      } catch (error) {
        raw.exec("ROLLBACK");
        throw error;
      }
    },
  };
  return database as unknown as SQLiteDatabase;
}

const topic = "a".repeat(64);
const account = "0x0000000000000000000000000000000000000001";
const target = "0x0000000000000000000000000000000000000002";

function scope(
  candidateTopic = topic,
  candidateAccount = account,
  chainId = "eip155:1",
) {
  return createDappGuardrailScope({
    sessionScope: createDappGuardrailSessionScopeId(candidateTopic),
    account: candidateAccount,
    chainId,
  });
}

function body(overrides: Record<string, unknown> = {}) {
  return {
    mode: "warn" as const,
    targets: [target],
    ...overrides,
  };
}

function openDatabase() {
  const raw = new DatabaseSync(":memory:");
  raw.exec(CREATE_SESSION_GUARDRAILS_SCHEMA);
  return { raw, sqlite: sqlite(raw) };
}

describe("SQLite session guardrails", () => {
  test("stores only the canonical hashed session scope, validates rows, and signals committed changes", async () => {
    const { raw, sqlite: database } = openDatabase();
    let notifications = 0;
    const unsubscribe = subscribeToSessionGuardrails(() => {
      notifications += 1;
    });

    const saved = await saveSessionGuardrail(database, {
      scope: scope(),
      body: body(),
      nowSeconds: 10,
    });
    assert.equal(saved.sessionScope, createDappGuardrailSessionScopeId(topic));
    assert.equal(saved.revision, 1);
    assert.equal(saved.createdAt, 10);
    assert.equal(saved.updatedAt, 10);
    assert.equal(
      raw
        .prepare("SELECT session_scope, targets_json FROM session_guardrails")
        .get()?.session_scope,
      saved.sessionScope,
    );
    assert.equal(
      JSON.stringify(
        raw.prepare("SELECT * FROM session_guardrails").all(),
      ).includes(topic),
      false,
    );

    const updated = await saveSessionGuardrail(database, {
      scope: scope(),
      body: body({ mode: "block", nativeValueCeiling: "7" }),
      nowSeconds: 11,
    });
    assert.equal(updated.revision, 2);
    assert.equal(updated.createdAt, 10);
    assert.equal(updated.updatedAt, 11);
    assert.equal(updated.mode, "block");
    assert.equal(notifications, 2);
    assert.deepEqual(await readSessionGuardrail(database, scope()), updated);
    assert.equal(await removeSessionGuardrail(database, scope()), true);
    assert.equal(notifications, 3);
    unsubscribe();
    raw.close();
  });

  test("bounds capacity, rejects corrupt JSON policy rows, and exposes migration columns", async () => {
    const { raw, sqlite: database } = openDatabase();
    for (let index = 0; index < 64; index += 1) {
      const candidateTopic = index.toString(16).padStart(64, "0");
      await saveSessionGuardrail(database, {
        scope: scope(candidateTopic),
        body: body(),
        nowSeconds: index,
      });
    }
    await assert.rejects(() =>
      saveSessionGuardrail(database, {
        scope: scope("f".repeat(64)),
        body: body(),
        nowSeconds: 100,
      }),
    );
    assert.equal((await listSessionGuardrails(database)).length, 64);
    assert.deepEqual(
      raw
        .prepare(
          "SELECT name FROM pragma_table_info('session_guardrails') ORDER BY cid",
        )
        .all()
        .map((row) => row["name"] as string),
      SESSION_GUARDRAIL_SCHEMA_COLUMNS,
    );
    const corrupt = raw
      .prepare(
        "SELECT session_scope, account, chain_id FROM session_guardrails LIMIT 1",
      )
      .get();
    assert.ok(corrupt);
    raw
      .prepare(
        `UPDATE session_guardrails SET targets_json = '["not-an-address"]'
          WHERE session_scope = ? AND account = ? AND chain_id = ?`,
      )
      .run(
        corrupt.session_scope as string,
        corrupt.account as string,
        corrupt.chain_id as string,
      );
    await assert.rejects(() => listSessionGuardrails(database));
    raw.close();
  });

  test("deletes every account and chain policy for a terminating session before a reconnect can match", async () => {
    const { raw, sqlite: database } = openDatabase();
    const secondAccount = "0x0000000000000000000000000000000000000003";
    const secondTopic = "b".repeat(64);
    await saveSessionGuardrail(database, {
      scope: scope(topic, account, "eip155:1"),
      body: body(),
      nowSeconds: 1,
    });
    await saveSessionGuardrail(database, {
      scope: scope(topic, secondAccount, "eip155:10"),
      body: body(),
      nowSeconds: 1,
    });
    await saveSessionGuardrail(database, {
      scope: scope(secondTopic),
      body: body(),
      nowSeconds: 1,
    });
    const removed = await removeSessionGuardrailsForSessionScopes(database, [
      createDappGuardrailSessionScopeId(topic),
    ]);
    assert.equal(removed, 2);
    assert.equal((await listSessionGuardrails(database)).length, 1);
    assert.equal(
      await readSessionGuardrail(
        database,
        scope("c".repeat(64), account, "eip155:1"),
      ),
      undefined,
    );
    raw.close();
  });

  test("rolls back a fenced save instead of resurrecting a revoked session policy", async () => {
    const raw = new DatabaseSync(":memory:");
    raw.exec(CREATE_SESSION_GUARDRAILS_SCHEMA);
    const controller = new AbortController();
    const database = sqlite(raw, (sql) => {
      if (sql.includes("INSERT INTO session_guardrails")) controller.abort();
    });
    await assert.rejects(
      () =>
        saveSessionGuardrail(
          database,
          { scope: scope(), body: body(), nowSeconds: 1 },
          { signal: controller.signal },
        ),
      /cancelled/u,
    );
    assert.equal(
      raw.prepare("SELECT count(*) AS count FROM session_guardrails").get()
        ?.count,
      0,
    );
    raw.close();
  });
});
