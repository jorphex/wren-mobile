import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, test } from "node:test";

import type { SQLiteDatabase } from "expo-sqlite";

import { computeRpcConfigFingerprint } from "../adapters/rpc/router";
import {
  insertContact,
  updateContactMetadata,
} from "../adapters/sqlite/contacts";
import { migratePublicDatabase } from "../adapters/sqlite/migrations";
import { admitSecretAccount } from "../adapters/sqlite/secretAccounts";
import { createSecretAccount } from "../domain/account";
import { createContact } from "../domain/contact";
import type { RpcEndpointHealth, RpcPort, RpcReadSession } from "../ports/rpc";
import {
  buildNativeSendReview,
  NativeSendAuthorityError,
} from "./nativeSendReview";
import { resolveSendRecipient } from "./sendRecipient";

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

class BalanceRpc implements RpcPort {
  calls = 0;

  constructor(private readonly chainId = "eip155:1") {}

  getChainId(): string {
    return this.chainId;
  }

  getConfigFingerprint(): string {
    return computeRpcConfigFingerprint({
      chainId: this.chainId,
      endpoints: [
        {
          id: "rpc-1",
          url: "https://ethereum-rpc.publicnode.com",
          enabled: true,
        },
      ],
    });
  }

  async request(method: string, params?: unknown): Promise<unknown> {
    this.calls += 1;
    assert.equal(method, "eth_getBalance");
    assert.ok(Array.isArray(params));
    return "0x1bc16d674ec80000";
  }

  async probe(): Promise<readonly RpcEndpointHealth[]> {
    return [];
  }

  getHealth(): readonly RpcEndpointHealth[] {
    return [];
  }

  getActiveEndpointId(): string | null {
    return null;
  }

  cancelPending(): void {}

  async openReadSession(
    _allowedMethods: readonly string[],
  ): Promise<RpcReadSession> {
    throw new Error("unused");
  }
}

async function fixture() {
  const sqlite = new DatabaseSync(":memory:");
  const database = sqliteAdapter(sqlite);
  await migratePublicDatabase(database);
  const signer = createSecretAccount({
    type: "seed",
    address: "0x000000000000000000000000000000000000dEaD",
    vaultId: "1".repeat(32),
    derivationPath: "m/44'/60'/1'/0/7",
  });
  const contact = createContact({
    id: `contact:${"2".repeat(32)}`,
    label: "Recipient",
    address: "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045",
    createdAt: 1,
    updatedAt: 1,
  });
  await admitSecretAccount(database, signer);
  await insertContact(database, contact);
  return { sqlite, database, signer, contact };
}

describe("repository-backed native Send review", () => {
  test("derives signer, network, contact, and balance authority", async () => {
    const { sqlite, database, signer, contact } = await fixture();
    const rpc = new BalanceRpc();
    const recipient = resolveSendRecipient(
      { kind: "contact", contactId: contact.id },
      [contact],
    );

    const review = await buildNativeSendReview(
      database,
      rpc,
      { signerId: signer.id, recipient, amountDecimal: "1" },
      () => 123,
    );

    assert.equal(review.signer.derivationPath, "m/44'/60'/1'/0/7");
    assert.equal(review.chain.id, "eip155:1");
    assert.equal(review.chain.name, "Mainnet");
    assert.equal(review.chain.testnet, false);
    assert.equal(review.recipient.contact?.contactUpdatedAt, 1);
    assert.equal(review.balance.retrievedAtMs, 123);
    assert.equal(review.confirmable, false);
    assert.equal(rpc.calls, 1);
    sqlite.close();
  });

  test("rejects an unadmitted signer before any RPC request", async () => {
    const { sqlite, database, contact } = await fixture();
    const rpc = new BalanceRpc();
    const recipient = resolveSendRecipient(
      { kind: "contact", contactId: contact.id },
      [contact],
    );

    await assert.rejects(
      () =>
        buildNativeSendReview(database, rpc, {
          signerId: `local:${"3".repeat(32)}:${contact.address.toLowerCase()}`,
          recipient,
          amountDecimal: "1",
        }),
      (error: unknown) =>
        error instanceof NativeSendAuthorityError &&
        error.code === "signer-unavailable",
    );
    assert.equal(rpc.calls, 0);
    sqlite.close();
  });

  test("rejects an RPC port configured for another chain", async () => {
    const { sqlite, database, signer, contact } = await fixture();
    const rpc = new BalanceRpc("eip155:10");
    const recipient = resolveSendRecipient(
      { kind: "contact", contactId: contact.id },
      [contact],
    );

    await assert.rejects(
      () =>
        buildNativeSendReview(database, rpc, {
          signerId: signer.id,
          recipient,
          amountDecimal: "1",
        }),
      (error: unknown) =>
        error instanceof NativeSendAuthorityError &&
        error.code === "network-changed",
    );
    assert.equal(rpc.calls, 0);
    sqlite.close();
  });

  test("rejects a stale contact revision before review", async () => {
    const { sqlite, database, signer, contact } = await fixture();
    const rpc = new BalanceRpc();
    const recipient = resolveSendRecipient(
      { kind: "contact", contactId: contact.id },
      [contact],
    );
    await updateContactMetadata(database, contact.id, {
      label: "Updated recipient",
      expectedUpdatedAt: 1,
      updatedAt: 2,
      checkedOutsideWrenAt: undefined,
    });

    await assert.rejects(() =>
      buildNativeSendReview(database, rpc, {
        signerId: signer.id,
        recipient,
        amountDecimal: "1",
      }),
    );
    assert.equal(rpc.calls, 0);
    sqlite.close();
  });
});
