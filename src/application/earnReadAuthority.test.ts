import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import type { SQLiteDatabase } from "expo-sqlite";

import { migratePublicDatabase } from "../adapters/sqlite/migrations";
import { clearPendingAccountActivation } from "../adapters/sqlite/pendingAccountActivation";
import { saveWatchOnlyAccount } from "../adapters/sqlite/watchOnlyAccounts";
import { createSecretAccount, createWatchOnlyAccount } from "../domain/account";
import { createEvmChain, DEFAULT_EVM_CHAINS } from "../domain/chain";
import {
  EARN_CATALOG_VERSION,
  getEarnVariants,
  getEarnVault,
} from "../domain/earn";
import type { EarnVaultPositionSnapshot } from "../domain/earnPosition";
import {
  createEarnPositionAuthority,
  hasCurrentEarnPositionAuthority,
  isEarnPositionSnapshotCurrent,
  readEarnReadAuthoritySnapshot,
  sameEarnPositionAuthority,
} from "./earnReadAuthority";

const mainnet = DEFAULT_EVM_CHAINS[0]!;
const vaultId = "ethereum-yvusds-1";
const watch = createWatchOnlyAccount(
  "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045",
);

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

function snapshot(accountAddress = watch.address): EarnVaultPositionSnapshot {
  const vault = getEarnVault(vaultId)!;
  const variants = getEarnVariants(vaultId)!;
  return {
    kind: "yearn-vault-position",
    catalogVersion: EARN_CATALOG_VERSION,
    vaultId,
    chainId: vault.chainId,
    vaultAddress: vault.address,
    accountAddress,
    assetAddress: vault.asset.address,
    assetBalanceBaseUnits: 0n,
    variants: variants.map((variant) => ({
      id: variant.id,
      address: variant.address,
      assetAddress: variant.asset.address,
      sharesBaseUnits: 0n,
      assetsBaseUnits: 0n,
      cooldown: null,
    })),
    hasPosition: false,
    anchor: { number: 1n, hash: `0x${"11".repeat(32)}` },
    retrievedAtMs: 1,
  };
}

test("position evidence renders only for the exact producing authority", () => {
  const authority = createEarnPositionAuthority(watch, mainnet, vaultId);
  assert.equal(
    isEarnPositionSnapshotCurrent(snapshot(), authority, authority),
    true,
  );

  const otherAccount = createWatchOnlyAccount(
    "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
  );
  const changedAccount = createEarnPositionAuthority(
    otherAccount,
    mainnet,
    vaultId,
  );
  assert.equal(
    isEarnPositionSnapshotCurrent(snapshot(), authority, changedAccount),
    false,
  );
  assert.equal(
    isEarnPositionSnapshotCurrent(
      snapshot(otherAccount.address),
      authority,
      authority,
    ),
    false,
  );
});

test("same address with different signer provenance remains a different authority", () => {
  const first = createSecretAccount({
    type: "private-key",
    address: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
    vaultId: "aa".repeat(16),
    derivationPath: null,
  });
  const second = createSecretAccount({
    type: "private-key",
    address: first.address,
    vaultId: "bb".repeat(16),
    derivationPath: null,
  });
  assert.equal(
    sameEarnPositionAuthority(
      createEarnPositionAuthority(first, mainnet, vaultId),
      createEarnPositionAuthority(second, mainnet, vaultId),
    ),
    false,
  );
});

test("chain configuration and retained catalog identity drift fail closed", () => {
  const authority = createEarnPositionAuthority(watch, mainnet, vaultId);
  const changedChain = createEvmChain({
    ...mainnet,
    name: "Changed Mainnet label",
    nativeCurrency: { ...mainnet.nativeCurrency },
    rpcEndpoints: mainnet.rpcEndpoints.map((endpoint) => ({ ...endpoint })),
  });
  const current = createEarnPositionAuthority(watch, changedChain, vaultId);
  assert.equal(
    isEarnPositionSnapshotCurrent(snapshot(), authority, current),
    false,
  );

  const vaultDrift = {
    ...snapshot(),
    vaultAddress: "0x0000000000000000000000000000000000000001",
  } as EarnVaultPositionSnapshot;
  assert.equal(
    isEarnPositionSnapshotCurrent(vaultDrift, authority, authority),
    false,
  );
  const variantDrift = {
    ...snapshot(),
    variants: snapshot().variants.map((variant, index) =>
      index === 0
        ? { ...variant, address: "0x0000000000000000000000000000000000000001" }
        : variant,
    ),
  } as EarnVaultPositionSnapshot;
  assert.equal(
    isEarnPositionSnapshotCurrent(variantDrift, authority, authority),
    false,
  );
});

test("disabled and wrong-chain vault authority is unavailable", () => {
  const disabled = createEvmChain({
    ...mainnet,
    nativeCurrency: { ...mainnet.nativeCurrency },
    rpcEndpoints: mainnet.rpcEndpoints.map((endpoint) => ({ ...endpoint })),
    enabled: false,
  });
  assert.throws(() => createEarnPositionAuthority(watch, disabled, vaultId));
  assert.throws(() =>
    createEarnPositionAuthority(
      watch,
      DEFAULT_EVM_CHAINS.find(({ id }) => id === "eip155:8453")!,
      vaultId,
    ),
  );
});

test("fresh atomic persistence authority is required after RPC completion", async () => {
  const sqlite = new DatabaseSync(":memory:");
  const database = sqliteAdapter(sqlite);
  await migratePublicDatabase(database);
  await saveWatchOnlyAccount(database, watch);
  await clearPendingAccountActivation(database, watch.id);
  const initial = await readEarnReadAuthoritySnapshot(database);
  const persistedAccount = initial.accounts.find(({ id }) => id === watch.id);
  const persistedChain = initial.chains.find(({ id }) => id === mainnet.id);
  assert.ok(persistedAccount);
  assert.ok(persistedChain);
  const authority = createEarnPositionAuthority(
    persistedAccount,
    persistedChain,
    vaultId,
  );
  assert.equal(
    await hasCurrentEarnPositionAuthority(database, authority),
    true,
  );

  sqlite
    .prepare("UPDATE chains SET name = 'Changed Mainnet' WHERE id = ?")
    .run(mainnet.id);
  assert.equal(
    await hasCurrentEarnPositionAuthority(database, authority),
    false,
  );
  sqlite
    .prepare("UPDATE chains SET name = ? WHERE id = ?")
    .run(mainnet.name, mainnet.id);
  sqlite.exec("BEGIN EXCLUSIVE");
  sqlite
    .prepare(
      "UPDATE account_settings SET selected_account_id = NULL WHERE singleton = 1",
    )
    .run();
  sqlite.prepare("DELETE FROM accounts WHERE id = ?").run(watch.id);
  sqlite.exec("COMMIT");
  assert.equal(
    await hasCurrentEarnPositionAuthority(database, authority),
    false,
  );
  sqlite.close();
});
