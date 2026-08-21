import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import type { SQLiteDatabase } from "expo-sqlite";

import { createDappGuardrailSessionScopeId } from "../../domain/dappGuardrail";
import { createWalletConnectSafePermissionGrant } from "../../domain/walletConnectSafeMethods";
import { CREATE_SESSION_GUARDRAILS_SCHEMA } from "./sessionGuardrails";
import {
  CREATE_WALLETCONNECT_SAFE_PERMISSIONS_SCHEMA,
  saveUserApprovedWalletConnectSafePermission,
} from "./walletConnectSafePermissions";
import { createSqliteWalletConnectSafeGuardrailRevocationStore } from "./walletConnectSafeGuardrailRevocation";

function sqlite(raw: DatabaseSync): SQLiteDatabase {
  const database = {
    async runAsync(sql: string, parameters?: unknown) {
      const statement = raw.prepare(sql);
      return parameters === undefined
        ? statement.run()
        : statement.run(parameters as Record<string, string | number | null>);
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

test("paired local revocation rolls back permission deletion when guardrail deletion fails", async () => {
  const raw = new DatabaseSync(":memory:");
  raw.exec(CREATE_WALLETCONNECT_SAFE_PERMISSIONS_SCHEMA);
  raw.exec(CREATE_SESSION_GUARDRAILS_SCHEMA);
  const database = sqlite(raw);
  const topic = "a".repeat(64);
  const sessionScope = createDappGuardrailSessionScopeId(topic);
  await saveUserApprovedWalletConnectSafePermission(
    database,
    createWalletConnectSafePermissionGrant({
      sessionScope,
      account: "0x0000000000000000000000000000000000000001",
      chains: ["eip155:1"],
      methods: ["eth_accounts", "wallet_getAssets"],
      expiresAt: 100,
    }),
    1,
  );
  raw.exec("DROP TABLE session_guardrails");

  const store = createSqliteWalletConnectSafeGuardrailRevocationStore(database);
  await assert.rejects(() =>
    store.removeForSessionScopesAtomically([sessionScope]),
  );
  assert.equal(
    raw
      .prepare(
        "SELECT count(*) AS count FROM walletconnect_session_permissions",
      )
      .get()?.count,
    1,
  );
  raw.close();
});
