import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import type { SQLiteDatabase } from "expo-sqlite";

import { serializeWrenMobileSettingsExport } from "../domain/settingsBackup";
import { migratePublicDatabase } from "../adapters/sqlite/migrations";
import { subscribeToChainRegistry } from "./chainRegistry";
import {
  applyWrenMobileSettingsExportRestore,
  createWrenMobileSettingsExport,
  createSqliteWrenMobileSettingsBackupPort,
  previewWrenMobileSettingsExportRestore,
  type WrenMobileSettingsRestorePort,
} from "./settingsBackup";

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

const revision = `wren-mobile-settings-target-v1:${"b".repeat(64)}`;
const nextRevision = `wren-mobile-settings-target-v1:${"c".repeat(64)}`;

const settings = {
  balancePrivacy: "visible",
  appPrivacyCover: "off",
  transactionNotifications: "on",
  enabledBuiltInChainIds: ["eip155:1", "eip155:10"],
  selectedBuiltInChainId: "eip155:1",
} as const;

const target = {
  revision,
  builtInChainIds: ["eip155:1", "eip155:10"],
  enabledBuiltInChainIds: ["eip155:1"],
  selectedChainId: "eip155:1",
  balancePrivacy: "hidden",
  appPrivacyCover: "on",
  transactionNotifications: "off",
} as const;

test("creates only the deterministic settings projection", async () => {
  const exported = await createWrenMobileSettingsExport(
    {
      async readWrenMobileSettingsExportSettings() {
        return settings;
      },
    },
    9,
  );
  assert.deepEqual(exported.archive, {
    format: "wren-mobile-settings-export",
    version: 1,
    exportedAtMs: 9,
    settings,
  });
  assert.doesNotMatch(exported.text, /vault|secret|rpc|activity|contact/iu);
});

test("preview is dry-run only and returns explicit merge effects", async () => {
  const exported = await createWrenMobileSettingsExport(
    {
      async readWrenMobileSettingsExportSettings() {
        return settings;
      },
    },
    9,
  );
  let applyCalls = 0;
  const port: WrenMobileSettingsRestorePort = {
    async readWrenMobileSettingsRestoreTarget() {
      return target;
    },
    async applyWrenMobileSettingsRestoreAtomically() {
      applyCalls += 1;
      return { status: "applied", targetRevision: revision };
    },
  };
  const preview = await previewWrenMobileSettingsExportRestore(
    exported.text,
    "merge",
    port,
  );
  assert.equal(applyCalls, 0);
  assert.equal(preview.status, "ready");
  if (preview.status !== "ready") throw new Error("expected ready preview");
  assert.deepEqual(preview.changes.enableBuiltInChainIds, ["eip155:10"]);
  assert.deepEqual(preview.changes.disableBuiltInChainIds, []);
});

test("apply sends only a narrow request and treats a stale target as non-success", async () => {
  const exported = await createWrenMobileSettingsExport(
    {
      async readWrenMobileSettingsExportSettings() {
        return settings;
      },
    },
    9,
  );
  let request: unknown;
  const port: WrenMobileSettingsRestorePort = {
    async readWrenMobileSettingsRestoreTarget() {
      return target;
    },
    async applyWrenMobileSettingsRestoreAtomically(candidate) {
      request = candidate;
      return { status: "target-changed", targetRevision: nextRevision };
    },
  };
  const result = await applyWrenMobileSettingsExportRestore(
    exported.text,
    "replace",
    revision,
    port,
  );
  assert.deepEqual(result, {
    status: "target-changed",
    targetRevision: nextRevision,
  });
  assert.deepEqual(Object.keys(request as object).sort(), [
    "mode",
    "settings",
    "targetRevision",
  ]);
  assert.doesNotMatch(
    JSON.stringify(request),
    /exportedAt|raw|rpc|contact|vault/iu,
  );
});

test("apply binds the reviewed revision and reaches no write seam when it changed", async () => {
  const exported = await createWrenMobileSettingsExport(
    {
      async readWrenMobileSettingsExportSettings() {
        return settings;
      },
    },
    9,
  );
  let reads = 0;
  let writes = 0;
  const port: WrenMobileSettingsRestorePort = {
    async readWrenMobileSettingsRestoreTarget() {
      reads += 1;
      return { ...target, revision: reads === 1 ? revision : nextRevision };
    },
    async applyWrenMobileSettingsRestoreAtomically() {
      writes += 1;
      return { status: "applied", targetRevision: revision };
    },
  };
  const preview = await previewWrenMobileSettingsExportRestore(
    exported.text,
    "merge",
    port,
  );
  assert.equal(preview.status, "ready");
  if (preview.status !== "ready") throw new Error("expected ready preview");

  const result = await applyWrenMobileSettingsExportRestore(
    exported.text,
    "merge",
    preview.targetRevision,
    port,
  );

  assert.deepEqual(result, {
    status: "target-changed",
    targetRevision: nextRevision,
  });
  assert.equal(writes, 0, "a changed target must be rejected before any write");
});

test("apply requires a conforming atomic receipt", async () => {
  const exported = await createWrenMobileSettingsExport(
    {
      async readWrenMobileSettingsExportSettings() {
        return settings;
      },
    },
    9,
  );
  const port: WrenMobileSettingsRestorePort = {
    async readWrenMobileSettingsRestoreTarget() {
      return target;
    },
    async applyWrenMobileSettingsRestoreAtomically() {
      return { status: "applied", targetRevision: nextRevision };
    },
  };
  await assert.rejects(
    applyWrenMobileSettingsExportRestore(
      exported.text,
      "merge",
      revision,
      port,
    ),
    /invalid-restore-receipt/u,
  );
});

test("SQLite port refreshes chains only after its atomic restore commits", async () => {
  const native = new DatabaseSync(":memory:");
  const database = sqliteAdapter(native);
  await migratePublicDatabase(database);
  const port = createSqliteWrenMobileSettingsBackupPort(database, {
    now: () => 100,
  });
  const source = serializeWrenMobileSettingsExport({
    format: "wren-mobile-settings-export",
    version: 1,
    exportedAtMs: 9,
    settings: {
      balancePrivacy: "visible",
      appPrivacyCover: "off",
      transactionNotifications: "off",
      enabledBuiltInChainIds: ["eip155:1", "eip155:10"],
      selectedBuiltInChainId: "eip155:10",
    },
  });
  let notifications = 0;
  const unsubscribe = subscribeToChainRegistry(() => {
    notifications += 1;
  });
  try {
    const preview = await previewWrenMobileSettingsExportRestore(
      source,
      "merge",
      port,
    );
    assert.equal(preview.status, "ready");
    if (preview.status !== "ready") throw new Error("expected ready preview");
    const result = await applyWrenMobileSettingsExportRestore(
      source,
      "merge",
      preview.targetRevision,
      port,
    );
    assert.equal(result.status, "applied");
    if (result.status !== "applied")
      throw new Error("expected applied restore");
    assert.equal(result.request.targetRevision, preview.targetRevision);
    assert.equal(notifications, 1);
    const currentPreview = await previewWrenMobileSettingsExportRestore(
      source,
      "merge",
      port,
    );
    assert.equal(currentPreview.status, "ready");
    if (currentPreview.status !== "ready") {
      throw new Error("expected ready preview");
    }
    const unchanged = await applyWrenMobileSettingsExportRestore(
      source,
      "merge",
      currentPreview.targetRevision,
      port,
    );
    assert.equal(unchanged.status, "applied");
    assert.equal(
      notifications,
      1,
      "an already-applied restore must not publish another chain refresh",
    );
  } finally {
    unsubscribe();
    native.close();
  }
});
