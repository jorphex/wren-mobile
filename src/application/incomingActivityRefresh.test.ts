import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, test, type TestContext } from "node:test";

import { computeRpcConfigFingerprint } from "../adapters/rpc/router";
import { setSelectedAccount } from "../adapters/sqlite/accountRegistry";
import { clearCompletedActivityHistory } from "../adapters/sqlite/activityArchive";
import {
  saveEvmChainConfig,
  setSelectedEvmChain,
} from "../adapters/sqlite/chains";
import { insertAcceptedCustomErc20Definition } from "../adapters/sqlite/customErc20Definitions";
import { migratePublicDatabase } from "../adapters/sqlite/migrations";
import { clearPendingAccountActivation } from "../adapters/sqlite/pendingAccountActivation";
import { sqliteAdapter } from "../adapters/sqlite/testing/sqliteAdapter";
import { saveWatchOnlyAccount } from "../adapters/sqlite/watchOnlyAccounts";
import { createWatchOnlyAccount } from "../domain/account";
import { createUnverifiedErc20AssetDefinition } from "../domain/asset";
import { createEvmChain } from "../domain/chain";
import { createCustomErc20MetadataObservation } from "../domain/customErc20Metadata";
import { createIncomingActivityRefresh } from "./incomingActivityRefresh";
import { refreshConfiguredIncomingErc20Activity } from "./incomingErc20Activity";

const rpcUrl = "https://incoming.example/";
const chain = createEvmChain({
  id: "eip155:31337",
  name: "Incoming fixture",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcEndpoints: [{ id: "fixture", url: rpcUrl, enabled: true }],
  source: "custom",
  enabled: true,
  testnet: true,
});
const account = createWatchOnlyAccount(`0x${"11".repeat(20)}`);
const contract = `0x${"22".repeat(20)}`;
const blockHash = `0x${"ab".repeat(32)}` as const;
const transferTopic =
  "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const recipientTopic = `0x${account.address.slice(2).padStart(64, "0")}`;
const hex = (height: number) => `0x${height.toString(16)}`;

async function setup(t: TestContext) {
  const raw = new DatabaseSync(":memory:");
  t.after(() => raw.close());
  const database = sqliteAdapter(raw);
  await migratePublicDatabase(database);
  await saveWatchOnlyAccount(database, account);
  await clearPendingAccountActivation(database, account.id);
  await saveEvmChainConfig(database, chain);
  await setSelectedEvmChain(database, chain.id);
  await database.runAsync("UPDATE chains SET enabled = 0 WHERE id <> $id", {
    $id: chain.id,
  });
  const observedAtMs = 1_700_000_000_000;
  await insertAcceptedCustomErc20Definition(
    database,
    createCustomErc20MetadataObservation({
      definition: createUnverifiedErc20AssetDefinition({
        chainId: chain.id,
        contractAddress: contract,
        name: "Fixture token",
        symbol: "FIX",
        decimals: 6,
      }),
      totalSupplyBaseUnits: 1_000_000n,
      configFingerprint: computeRpcConfigFingerprint({
        chainId: chain.id,
        endpoints: chain.rpcEndpoints,
      }),
      anchor: { number: 500n, hash: blockHash },
      observedAtMs,
    }),
    observedAtMs + 1,
  );

  const rpc = {
    safe: 500,
    hasTransfer: false,
    recipients: [] as string[],
    ranges: [] as { fromBlock: string; toBlock: string }[],
    holdLog: undefined as ((signal: AbortSignal) => Promise<void>) | undefined,
  };
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(url, rpcUrl);
    const { id, method, params } = JSON.parse(String(init.body));
    let result: unknown;
    switch (method) {
      case "eth_chainId":
        result = "0x7a69";
        break;
      case "eth_getBlockByNumber":
        result = {
          number: params[0] === "safe" ? hex(rpc.safe) : params[0],
          hash: blockHash,
        };
        break;
      case "eth_getLogs": {
        const { address, fromBlock, toBlock, topics } = params[0];
        assert.deepEqual(address, [contract]);
        assert.deepEqual(topics.slice(0, 2), [transferTopic, null]);
        rpc.recipients.push(topics[2]);
        rpc.ranges.push({ fromBlock, toBlock });
        await rpc.holdLog?.(init.signal!);
        result = rpc.hasTransfer
          ? [
              {
                address: contract,
                topics: [transferTopic, `0x${"0".repeat(64)}`, recipientTopic],
                data: `0x${"0".repeat(63)}1`,
                transactionHash: `0x${rpc.safe.toString(16).padStart(64, "0")}`,
                logIndex: "0x0",
                blockNumber: hex(rpc.safe),
                blockHash,
              },
            ]
          : [];
        break;
      }
      default:
        assert.fail(`Unexpected incoming RPC method ${method}`);
    }
    return new Response(JSON.stringify({ jsonrpc: "2.0", id, result }));
  });

  const incoming = createIncomingActivityRefresh((signal, selectedOnly) =>
    refreshConfiguredIncomingErc20Activity(database, { signal, selectedOnly }),
  );
  return {
    database,
    incoming,
    rpc,
    cursor: () =>
      raw
        .prepare(
          "SELECT next_block_number FROM incoming_erc20_activity_cursors WHERE account_id = ?",
        )
        .get(account.id)?.next_block_number,
    rows: () =>
      raw.prepare("SELECT count(*) AS count FROM incoming_erc20_activity").get()
        ?.count,
  };
}

describe("incoming Activity catch-up", { timeout: 5_000 }, () => {
  test("foreground catch-up reads the selected account and manual refresh can read other accounts", async (t) => {
    const { database, incoming, rpc } = await setup(t);
    const other = createWatchOnlyAccount(`0x${"33".repeat(20)}`);
    await saveWatchOnlyAccount(database, other);
    await setSelectedAccount(database, other.id);
    await clearPendingAccountActivation(database, other.id);
    await setSelectedAccount(database, account.id);
    const otherTopic = `0x${other.address.slice(2).padStart(64, "0")}`;
    incoming.setAccessible(true);
    assert.equal(await incoming.refresh(), "ready");
    assert.deepEqual(rpc.recipients, [recipientTopic]);
    rpc.safe = 501;
    assert.equal(await incoming.refresh(), "ready");
    assert.deepEqual(rpc.recipients, [
      recipientTopic,
      recipientTopic,
      otherTopic,
    ]);
  });

  test("background and registry cancellation stop the transport and resume from the same cursor", async (t) => {
    const { incoming, rpc, cursor, rows } = await setup(t);
    incoming.setAccessible(true);
    assert.equal(await incoming.refresh(), "ready");
    rpc.safe = 501;
    rpc.hasTransfer = true;

    for (const cancel of [
      () => incoming.setAccessible(false),
      incoming.cancel,
    ]) {
      const started = Promise.withResolvers<AbortSignal>();
      const release = Promise.withResolvers<void>();
      rpc.holdLog = async (signal) => {
        started.resolve(signal);
        await release.promise;
      };
      incoming.setAccessible(true);
      const pending = incoming.refresh();
      const signal = await started.promise;
      cancel();
      assert.equal(signal.aborted, true);
      release.resolve();
      assert.equal(await pending, undefined);
      assert.equal(cursor(), hex(501));
      assert.equal(rows(), 0);
    }

    rpc.holdLog = undefined;
    assert.equal(await incoming.refresh(), "ready");
    assert.deepEqual(
      rpc.ranges.slice(1),
      Array(3).fill({
        fromBlock: hex(501),
        toBlock: hex(501),
      }),
    );
    assert.equal(cursor(), hex(502));
    assert.equal(rows(), 1);
  });

  test("rejects cursor writes when selection changes before registry notification", async (t) => {
    for (const scope of ["account", "network"] as const) {
      await t.test(scope, async (t) => {
        const { database, incoming, rpc, cursor, rows } = await setup(t);
        const started = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        rpc.hasTransfer = true;
        rpc.holdLog = async () => {
          started.resolve();
          await release.promise;
        };

        incoming.setAccessible(true);
        const pending = incoming.refresh();
        await started.promise;
        if (scope === "account") {
          const selected = createWatchOnlyAccount(`0x${"33".repeat(20)}`);
          await saveWatchOnlyAccount(database, selected);
          await setSelectedAccount(database, selected.id);
        } else {
          const selected = createEvmChain({ ...chain, id: "eip155:31338" });
          await saveEvmChainConfig(database, selected);
          await setSelectedEvmChain(database, selected.id);
        }
        release.resolve();

        assert.equal(await pending, "unavailable");
        assert.equal(cursor(), undefined);
        assert.equal(rows(), 0);
      });
    }
  });

  test("clear waits for a cancelled SQLite write to roll back and preserves the prior cursor", async (t) => {
    const { database, incoming, rpc, cursor, rows } = await setup(t);
    rpc.hasTransfer = true;
    incoming.setAccessible(true);
    assert.equal(await incoming.refresh(), "ready");
    assert.equal(rows(), 1);
    rpc.safe = 501;

    const writing = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const runAsync = database.runAsync.bind(database);
    t.mock.method(
      database,
      "runAsync",
      async (sql: string, params: Record<string, string | number | null>) => {
        const result = await runAsync(sql, params);
        if (
          sql.includes(
            "ON CONFLICT(account_id, chain_id, config_fingerprint) DO UPDATE",
          )
        ) {
          writing.resolve();
          await release.promise;
        }
        return result;
      },
    );
    const scan = incoming.refresh();
    await writing.promise;
    const clear = incoming.clearHistory(() =>
      clearCompletedActivityHistory(database, []),
    );
    assert.equal(await incoming.refresh(), undefined);
    release.resolve();

    assert.equal(await scan, undefined);
    assert.deepEqual(await clear, { cleared: 1, skipped: 0 });
    assert.equal(cursor(), hex(501));
    assert.equal(rows(), 0);
    assert.equal(await incoming.refresh(), "ready");
    assert.equal(rows(), 1);
  });
});
