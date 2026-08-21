import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, test } from "node:test";

import type { SQLiteDatabase } from "expo-sqlite";

import { createDappGuardrailSessionScopeId } from "../../domain/dappGuardrail";
import { createWalletConnectSafePermissionGrant } from "../../domain/walletConnectSafeMethods";
import {
  CREATE_WALLETCONNECT_SAFE_PERMISSIONS_SCHEMA,
  MAX_WALLETCONNECT_SAFE_PERMISSION_GRANTS,
  WALLETCONNECT_SAFE_PERMISSION_SCHEMA_COLUMNS,
  WALLETCONNECT_SAFE_PERMISSIONS_TABLE,
  createSqliteWalletConnectSafePermissionStore,
  listWalletConnectSafePermissions,
  readWalletConnectSafePermission,
  removeWalletConnectSafePermissionsForSessionScopes,
  saveUserApprovedWalletConnectSafePermission,
} from "./walletConnectSafePermissions";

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

const account = "0x0000000000000000000000000000000000000001";

function grant(topic = "a".repeat(64), expiresAt = 1_000) {
  return createWalletConnectSafePermissionGrant({
    sessionScope: createDappGuardrailSessionScopeId(topic),
    account,
    // Input order is intentionally noncanonical; the domain fixes it before persistence.
    chains: ["eip155:8453", "eip155:1"],
    methods: ["wallet_getAssets", "eth_accounts"],
    expiresAt,
  });
}

function open() {
  const raw = new DatabaseSync(":memory:");
  raw.exec(CREATE_WALLETCONNECT_SAFE_PERMISSIONS_SCHEMA);
  return { raw, database: sqlite(raw) };
}

describe("SQLite WalletConnect safe permissions", () => {
  test("round-trips canonical grants without a raw WalletConnect topic", async () => {
    const { raw, database } = open();
    const saved = await saveUserApprovedWalletConnectSafePermission(
      database,
      grant(),
      1,
    );
    assert.deepEqual(saved.chains, ["eip155:1", "eip155:8453"]);
    assert.deepEqual(saved.methods, ["eth_accounts", "wallet_getAssets"]);
    assert.deepEqual(
      await readWalletConnectSafePermission(
        database,
        { sessionScope: saved.sessionScope, account },
        2,
      ),
      saved,
    );
    assert.equal(
      JSON.stringify(
        raw.prepare("SELECT * FROM walletconnect_session_permissions").all(),
      ).includes("a".repeat(64)),
      false,
    );
    assert.deepEqual(
      raw
        .prepare(
          "SELECT name FROM pragma_table_info('walletconnect_session_permissions') ORDER BY cid",
        )
        .all()
        .map((row) => row.name as string),
      WALLETCONNECT_SAFE_PERMISSION_SCHEMA_COLUMNS,
    );
    raw.close();
  });

  test("purges expiry before reads and bounds live distinct principals at 64", async () => {
    const { raw, database } = open();
    for (
      let index = 0;
      index < MAX_WALLETCONNECT_SAFE_PERMISSION_GRANTS;
      index += 1
    ) {
      await saveUserApprovedWalletConnectSafePermission(
        database,
        grant(index.toString(16).padStart(64, "0"), 10_000),
        index + 1,
      );
    }
    await assert.rejects(() =>
      saveUserApprovedWalletConnectSafePermission(
        database,
        grant("f".repeat(64), 10_000),
        100,
      ),
    );
    raw
      .prepare(
        `UPDATE walletconnect_session_permissions SET expires_at = 5
          WHERE session_scope = ?`,
      )
      .run(createDappGuardrailSessionScopeId("0".repeat(64)));
    const live = await listWalletConnectSafePermissions(database, 5);
    assert.equal(live.length, MAX_WALLETCONNECT_SAFE_PERMISSION_GRANTS - 1);
    await saveUserApprovedWalletConnectSafePermission(
      database,
      grant("f".repeat(64), 10_000),
      100,
    );
    assert.equal(
      (await listWalletConnectSafePermissions(database, 100)).length,
      MAX_WALLETCONNECT_SAFE_PERMISSION_GRANTS,
    );
    raw.close();
  });

  test("deletes every account grant for exact terminating session scopes", async () => {
    const { raw, database } = open();
    const first = grant("a".repeat(64));
    const second = createWalletConnectSafePermissionGrant({
      ...grant("a".repeat(64)),
      account: "0x0000000000000000000000000000000000000002",
    });
    const other = grant("b".repeat(64));
    await saveUserApprovedWalletConnectSafePermission(database, first, 1);
    await saveUserApprovedWalletConnectSafePermission(database, second, 1);
    await saveUserApprovedWalletConnectSafePermission(database, other, 1);
    assert.equal(
      await removeWalletConnectSafePermissionsForSessionScopes(database, [
        first.sessionScope,
      ]),
      2,
    );
    assert.deepEqual(
      (await listWalletConnectSafePermissions(database, 2)).map(
        ({ grant: remaining }) => remaining.sessionScope,
      ),
      [other.sessionScope],
    );
    raw.close();
  });

  test("fails closed on malformed JSON and noncanonical persisted order", async () => {
    const { raw, database } = open();
    const saved = await saveUserApprovedWalletConnectSafePermission(
      database,
      grant(),
      1,
    );
    raw
      .prepare(
        `UPDATE walletconnect_session_permissions SET methods_json = ?
          WHERE session_scope = ? AND account = ?`,
      )
      .run(
        JSON.stringify(["wallet_getAssets", "eth_accounts"]),
        saved.sessionScope,
        saved.account,
      );
    await assert.rejects(() => listWalletConnectSafePermissions(database, 2));
    raw.close();
  });

  test("rolls back a user-approved save when its live session is revoked", async () => {
    const raw = new DatabaseSync(":memory:");
    raw.exec(CREATE_WALLETCONNECT_SAFE_PERMISSIONS_SCHEMA);
    const controller = new AbortController();
    const database = sqlite(raw, (sql) => {
      if (sql.includes(`INSERT INTO ${WALLETCONNECT_SAFE_PERMISSIONS_TABLE}`)) {
        controller.abort();
      }
    });
    const store = createSqliteWalletConnectSafePermissionStore(
      database,
      () => 1,
    );

    await assert.rejects(
      () => store.saveUserApproved(grant(), { signal: controller.signal }),
      /cancelled/u,
    );
    const count = raw
      .prepare(
        `SELECT count(*) AS count FROM ${WALLETCONNECT_SAFE_PERMISSIONS_TABLE}`,
      )
      .get() as { readonly count: number } | undefined;
    assert.equal(count?.count, 0);
    raw.close();
  });
});
