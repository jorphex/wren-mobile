import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { describe, test } from "node:test";

import type { SQLiteDatabase } from "expo-sqlite";
import { keccak256, toBeHex, Transaction, Wallet } from "ethers";

import {
  archiveActivityOperation,
  clearCompletedActivityHistory,
  listArchivedActivityOperationIds,
  restoreArchivedActivityOperation,
} from "./activityArchive";
import { migratePublicDatabase } from "./migrations";
import {
  beginTransactionReview,
  beginTransactionSubmission,
  interruptTransactionReview,
  markTransactionSubmitted,
  recordSignedTransaction,
} from "./transactionOperations";

import { createWatchOnlyAccount } from "../../domain/account";
import { readActivityTimeline } from "../../application/activityTimeline";
import {
  checkHeldTokenPage,
  readHeldTokenDiscoveryScope,
} from "../../application/heldTokenDiscovery";
import {
  listObservedTokenApprovals,
  MAX_OBSERVED_TOKEN_APPROVALS,
} from "../../application/tokenApprovals";
import {
  MAX_HISTORY_PERMISSIONS,
  type OnchainObservation,
} from "../../domain/onchainActivity";
import { RpcRouter } from "../rpc/router";
import { setSelectedAccount } from "./accountRegistry";
import { clearPendingAccountActivation } from "./pendingAccountActivation";
import { readEvmChainRegistry } from "./chains";
import { saveWatchOnlyAccount } from "./watchOnlyAccounts";
import {
  onchainConfigFingerprint,
  storeOnchainHistoryPage,
} from "./onchainActivity";
import { sqliteAdapter } from "./testing/sqliteAdapter";

const signer = new Wallet(
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
);
const unsigned = Transaction.from({
  type: 2,
  chainId: 1,
  nonce: 1,
  to: "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045",
  value: 1n,
  gasLimit: 21_000n,
  maxFeePerGas: 2_000_000_000n,
  maxPriorityFeePerGas: 1_000_000_000n,
  data: "0x",
  accessList: [],
}).unsignedSerialized;

async function readyOperation(
  database: SQLiteDatabase,
  operationId: `txop:${string}`,
  state: "interrupted" | "submitted",
) {
  const review = await beginTransactionReview(database, {
    operationId,
    profile: "native-transfer-type2-v1",
    chainId: "eip155:1",
    configFingerprint: `0x${"1".repeat(64)}`,
    preflightFingerprint: `0x${"2".repeat(64)}`,
    signerId: `local:${"3".repeat(32)}:${signer.address.toLowerCase()}`,
    signerAddress: signer.address,
    unsignedTransaction: unsigned,
    createdAt: 1,
    updatedAt: 1,
  });
  if (state === "interrupted") {
    return interruptTransactionReview(database, {
      operationId,
      expectedUpdatedAt: review.updatedAt,
      updatedAt: 2,
    });
  }
  const signed = Transaction.from(unsigned);
  signed.signature = signer.signingKey.sign(signed.unsignedHash);
  const signedRow = await recordSignedTransaction(database, {
    operationId,
    expectedUpdatedAt: review.updatedAt,
    rawTransaction: signed.serialized,
    hash: keccak256(signed.serialized),
    updatedAt: 2,
  });
  const submitting = await beginTransactionSubmission(database, {
    operationId,
    expectedUpdatedAt: signedRow.updatedAt,
    expectedState: "signed",
    updatedAt: 3,
  });
  return markTransactionSubmitted(database, {
    operationId,
    expectedUpdatedAt: submitting.updatedAt,
    updatedAt: 4,
  });
}

async function setup() {
  const raw = new DatabaseSync(":memory:");
  const database = sqliteAdapter(raw);
  // Activity reads several registries concurrently on this one test connection.
  const runExclusive = database.withExclusiveTransactionAsync.bind(database);
  let transactionTail = Promise.resolve();
  database.withExclusiveTransactionAsync = (operation) => {
    const run = transactionTail.then(() => runExclusive(operation));
    transactionTail = run.catch(() => undefined);
    return run;
  };
  await migratePublicDatabase(database);
  return { raw, database };
}

describe("SQLite Activity archives", () => {
  test("archives/restores only settled operations and cascades with the operation", async () => {
    const { raw, database } = await setup();
    const id = `txop:${"a".repeat(32)}` as const;
    const row = await readyOperation(database, id, "submitted");
    assert.equal(
      await archiveActivityOperation(database, {
        operationId: id,
        expectedUpdatedAt: row.updatedAt,
        archivedAtMs: 4,
      }),
      true,
    );
    assert.deepEqual(
      await listArchivedActivityOperationIds(database),
      new Set([id]),
    );
    assert.equal(await restoreArchivedActivityOperation(database, id), true);
    assert.deepEqual(
      await listArchivedActivityOperationIds(database),
      new Set(),
    );
    raw.close();
  });

  test("refuses active signed recovery and atomically clears completed history plus risk memory", async () => {
    const { raw, database } = await setup();
    const submittedId = `txop:${"b".repeat(32)}` as const;
    const interruptedId = `txop:${"c".repeat(32)}` as const;
    const submitted = await readyOperation(database, submittedId, "submitted");
    const interrupted = await readyOperation(
      database,
      interruptedId,
      "interrupted",
    );
    raw.exec(`INSERT INTO accounts (id, type, address, vault_id, derivation_path, created_at)
      VALUES ('local:${"3".repeat(32)}:${signer.address.toLowerCase()}', 'watch',
        '${signer.address}', NULL, NULL, 1);
    INSERT INTO outbound_target_memory (
      account_id, chain_id, profile, target_hash, first_submitted_at, last_submitted_at
    ) VALUES ('local:${"3".repeat(32)}:${signer.address.toLowerCase()}', 'eip155:1',
      'native-transfer-type2-v1', '0x${"4".repeat(64)}', 1, 1);`);
    assert.deepEqual(
      await clearCompletedActivityHistory(database, [
        { operationId: submittedId, expectedUpdatedAt: submitted.updatedAt },
        {
          operationId: interruptedId,
          expectedUpdatedAt: interrupted.updatedAt,
        },
      ]),
      { cleared: 2, skipped: 0 },
    );
    assert.equal(
      raw.prepare("SELECT count(*) AS count FROM transaction_operations").get()
        ?.count,
      0,
    );
    assert.equal(
      raw.prepare("SELECT count(*) AS count FROM outbound_target_memory").get()
        ?.count,
      0,
    );
    raw.close();
  });

  test("counts settled WalletConnect and incoming-transfer presentation rows while keeping discovery cursors", async () => {
    const { raw, database } = await setup();
    const accountId = `local:${"3".repeat(32)}:${signer.address.toLowerCase()}`;
    raw.exec(`INSERT INTO accounts (id, type, address, vault_id, derivation_path, created_at)
      VALUES ('${accountId}', 'watch', '${signer.address}', NULL, NULL, 1);
    INSERT INTO wallet_connect_request_events (
      event_id, account_id, account_address, chain_id, method_class, outcome, occurred_at
    ) VALUES (
      'wcevt:${"a".repeat(32)}', '${accountId}', '${signer.address}', 'eip155:1',
      'personal-sign', 'approved', 1
    );
    INSERT INTO incoming_erc20_activity_cursors (
      account_id, account_address, chain_id, config_fingerprint, next_block_number, updated_at
    ) VALUES (
      '${accountId}', '${signer.address}', 'eip155:1', '0x${"b".repeat(64)}', '0x1', 1
    );
    INSERT INTO incoming_erc20_activity (
      activity_id, account_id, account_address, chain_id, config_fingerprint,
      contract_address_key, contract_address, amount_base_units, transaction_hash,
      log_index, block_number, block_hash, observed_at
    ) VALUES (
      'inc20:${"c".repeat(64)}:0', '${accountId}', '${signer.address}', 'eip155:1',
      '0x${"b".repeat(64)}', '0x${"d".repeat(40)}', '0x${"D".repeat(40)}', '1',
      '0x${"e".repeat(64)}', '0x0', '0x1', '0x${"f".repeat(64)}', 1
    );`);

    assert.deepEqual(await clearCompletedActivityHistory(database, []), {
      cleared: 2,
      skipped: 0,
    });
    assert.equal(
      raw
        .prepare("SELECT count(*) AS count FROM wallet_connect_request_events")
        .get()?.count,
      0,
    );
    assert.equal(
      raw.prepare("SELECT count(*) AS count FROM incoming_erc20_activity").get()
        ?.count,
      0,
    );
    assert.equal(
      raw
        .prepare(
          "SELECT count(*) AS count FROM incoming_erc20_activity_cursors",
        )
        .get()?.count,
      1,
    );
    raw.close();
  });

  test("skips WalletConnect-owned history without rolling back unrelated explicit clears", async () => {
    const { raw, database } = await setup();
    const protectedId = `txop:${"d".repeat(32)}` as const;
    const ordinaryId = `txop:${"e".repeat(32)}` as const;
    const protectedRow = await readyOperation(
      database,
      protectedId,
      "submitted",
    );
    const ordinaryRow = await readyOperation(
      database,
      ordinaryId,
      "interrupted",
    );
    raw.exec(`INSERT INTO wallet_call_bundles (
      topic, account, chain_id, id, authority_expires_at, call_count, status,
      created_at, updated_at, expires_at
    ) VALUES ('${"1".repeat(64)}', '${signer.address}', 'eip155:1', 'bundle',
      10, 1, 200, 1, 1, 86401);
    INSERT INTO wallet_call_bundle_operations (
      topic, account, chain_id, id, call_index, operation_id
    ) VALUES ('${"1".repeat(64)}', '${signer.address}', 'eip155:1', 'bundle',
      0, '${protectedId}');`);
    assert.deepEqual(
      await clearCompletedActivityHistory(database, [
        { operationId: protectedId, expectedUpdatedAt: protectedRow.updatedAt },
        { operationId: ordinaryId, expectedUpdatedAt: ordinaryRow.updatedAt },
      ]),
      { cleared: 1, skipped: 1 },
    );
    assert.equal(
      raw
        .prepare(
          "SELECT count(*) AS count FROM transaction_operations WHERE operation_id = ?",
        )
        .get(protectedId)?.count,
      1,
    );
    raw.close();
  });

  test("skips Sweep and replacement-owned history without rolling back unrelated clears", async () => {
    const { raw, database } = await setup();
    const sweepOperationId = `txop:${"6".repeat(32)}` as const;
    const replacementOperationId = `txop:${"7".repeat(32)}` as const;
    const ordinaryId = `txop:${"8".repeat(32)}` as const;
    const sweepOperation = await readyOperation(
      database,
      sweepOperationId,
      "submitted",
    );
    const replacementOperation = await readyOperation(
      database,
      replacementOperationId,
      "submitted",
    );
    const ordinary = await readyOperation(database, ordinaryId, "interrupted");
    const signed = Transaction.from(unsigned);
    signed.signature = signer.signingKey.sign(signed.unsignedHash);
    raw.exec(`INSERT INTO sweep_operations (
      sweep_id, account, chain_id, recipient, call_count, evidence_fingerprint,
      evidence_json, config_fingerprint, created_at, updated_at, expires_at
    ) VALUES (
      'sweep:${"9".repeat(32)}', '${signer.address}', 'eip155:1',
      '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045', 1, '0x${"a".repeat(64)}',
      '{}', '0x${"b".repeat(64)}', 1, 1, 2
    );
    INSERT INTO sweep_operation_calls (
      sweep_id, call_index, call_fingerprint, transaction_operation_id,
      created_at, updated_at
    ) VALUES (
      'sweep:${"9".repeat(32)}', 0, '0x${"c".repeat(64)}',
      '${sweepOperationId}', 1, 1
    );
    INSERT INTO transaction_replacement_lineages (
      lineage_id, original_operation_id, original_hash, chain_id, signer_address,
      signer_account_id, config_fingerprint, original_unsigned_transaction,
      original_raw_transaction, original_envelope_fingerprint, created_at
    ) VALUES (
      'txrl:${"d".repeat(64)}', '${replacementOperationId}',
      '${keccak256(signed.serialized)}', 'eip155:1', '${signer.address}',
      'local:${"3".repeat(32)}:${signer.address.toLowerCase()}',
      '0x${"e".repeat(64)}', '${unsigned}', '${signed.serialized}',
      '0x${"f".repeat(64)}', 1
    );`);

    assert.deepEqual(
      await clearCompletedActivityHistory(database, [
        {
          operationId: sweepOperationId,
          expectedUpdatedAt: sweepOperation.updatedAt,
        },
        {
          operationId: replacementOperationId,
          expectedUpdatedAt: replacementOperation.updatedAt,
        },
        { operationId: ordinaryId, expectedUpdatedAt: ordinary.updatedAt },
      ]),
      { cleared: 1, skipped: 2 },
    );
    assert.equal(
      raw
        .prepare(
          "SELECT count(*) AS count FROM transaction_operations WHERE operation_id IN (?, ?)",
        )
        .get(sweepOperationId, replacementOperationId)?.count,
      2,
    );
    raw.close();
  });

  test("skips a stale candidate while clearing other completed local history", async () => {
    const { raw, database } = await setup();
    const staleId = `txop:${"f".repeat(32)}` as const;
    const ordinaryId = `txop:${"0".repeat(32)}` as const;
    const stale = await readyOperation(database, staleId, "submitted");
    const ordinary = await readyOperation(database, ordinaryId, "interrupted");
    assert.deepEqual(
      await clearCompletedActivityHistory(database, [
        { operationId: staleId, expectedUpdatedAt: stale.updatedAt - 1 },
        { operationId: ordinaryId, expectedUpdatedAt: ordinary.updatedAt },
      ]),
      { cleared: 1, skipped: 1 },
    );
    assert.equal(
      raw
        .prepare(
          "SELECT count(*) AS count FROM transaction_operations WHERE operation_id = ?",
        )
        .get(staleId)?.count,
      1,
    );
    raw.close();
  });
});

test("targeted approvals survive the list cap and a second search of the same capped receipt", async (t) => {
  const { raw, database } = await setup();
  t.after(() => raw.close());
  const account = createWatchOnlyAccount(signer.address);
  await saveWatchOnlyAccount(database, account);
  const { selected: chain } = await readEvmChainRegistry(database);
  const signal = new AbortController().signal;
  const spender = toBeHex(1, 20);
  const permission = (token: number) => ({
    kind: "erc20" as const,
    token: toBeHex(token, 20),
    spender,
  });
  const observation = (
    blockNumber: number,
    approvals: OnchainObservation["approvals"],
  ): OnchainObservation => ({
    transactionHash: toBeHex(blockNumber, 32),
    blockHash: toBeHex(blockNumber + 100, 32),
    blockNumber,
    timestampMs: blockNumber * 1_000,
    from: account.address.toLowerCase(),
    to: spender,
    value: "0x0",
    success: true,
    action: "Approve token",
    approvals,
  });
  const target = permission(1_000);
  const other = permission(1_001);
  const common = Array.from({ length: MAX_HISTORY_PERMISSIONS - 1 }, (_, i) =>
    permission(i + 2),
  );
  const older = observation(1, [target, ...common]);
  const second = { ...older, approvals: [other, ...common] };
  const newer = Array.from(
    {
      length: Math.ceil(MAX_OBSERVED_TOKEN_APPROVALS / MAX_HISTORY_PERMISSIONS),
    },
    (_, index) =>
      observation(
        index + 2,
        Array.from({ length: MAX_HISTORY_PERMISSIONS }, (_, offset) => ({
          ...target,
          spender: toBeHex(index * MAX_HISTORY_PERMISSIONS + offset + 2, 20),
        })),
      ),
  );

  const store = (observations: OnchainObservation[], contract?: string) =>
    storeOnchainHistoryPage(
      database,
      account,
      chain,
      {
        mode: "approvals",
        from: 1,
        to: newer.length + 1,
        ...(contract && { contract }),
        observations,
        partial: contract !== undefined,
      },
      signal,
    );
  await store(newer);
  await store([older], target.token);
  const list = async (contract: string) =>
    (await listObservedTokenApprovals(database, { contract, from: 1, to: 1 }))
      .entries;
  const matches = await list(target.token);
  assert.equal(matches.length, MAX_OBSERVED_TOKEN_APPROVALS);
  assert.equal(matches[0]?.transactionHash, older.transactionHash);

  await store([second], other.token);
  assert.equal(
    (await list(target.token))[0]?.transactionHash,
    older.transactionHash,
  );
  assert.deepEqual(
    (await list(other.token)).map(({ token }) => token),
    [other.token],
  );

  await store([{ ...second, blockHash: toBeHex(999, 32) }], other.token);
  assert.ok(
    (await list(target.token)).every(
      (entry) => entry.transactionHash !== older.transactionHash,
    ),
  );
});

test("upgrades v36 and shares scoped onchain evidence between Activity and Approvals until a privacy clear", async () => {
  const { raw, database } = await setup();
  raw.exec("DROP TABLE onchain_activity; PRAGMA user_version = 36;");
  await migratePublicDatabase(database);
  const chain = (await readEvmChainRegistry(database)).selected;
  const account = createWatchOnlyAccount(signer.address);
  await saveWatchOnlyAccount(database, account);
  const other = createWatchOnlyAccount("0x" + "2".repeat(40));
  const transactionHash = `0x${"a".repeat(64)}`;
  const spender = "0x" + "3".repeat(40);
  const token = "0x" + "4".repeat(40);
  const page = {
    from: 1,
    to: 20,
    mode: "activity",
    partial: false,
    observations: [
      {
        transactionHash,
        blockHash: `0x${"b".repeat(64)}`,
        blockNumber: 20,
        timestampMs: 12345,
        from: account.address.toLowerCase(),
        to: token,
        value: "0x0",
        success: true,
        action: "Approve token",
        approvals: [{ kind: "erc20", token, spender }],
      },
    ],
  } as const;
  const signal = new AbortController().signal;
  const mutablePage = {
    ...page,
    observations: page.observations.map((entry) => ({
      ...entry,
      approvals: [...entry.approvals],
    })),
  };
  await assert.rejects(
    storeOnchainHistoryPage(database, other, chain, mutablePage, signal),
    /scope changed/,
  );
  await storeOnchainHistoryPage(database, account, chain, mutablePage, signal);
  await storeOnchainHistoryPage(database, account, chain, mutablePage, signal);
  const { snapshot } = await readActivityTimeline(database);
  assert.deepEqual(
    snapshot.entries.map((entry) => [entry.kind, entry.operationId]),
    [["onchain", `onchain:${chain.id}/${transactionHash}`]],
  );
  const approvals = await listObservedTokenApprovals(database);
  assert.deepEqual(
    approvals.entries.map((entry) => [
      entry.kind,
      entry.spender,
      entry.transactionHash,
    ]),
    [["erc20", spender, transactionHash]],
  );
  assert.equal((await clearCompletedActivityHistory(database, [])).cleared, 1);
  assert.equal((await listObservedTokenApprovals(database)).entries.length, 0);
  assert.deepEqual(raw.prepare("PRAGMA foreign_key_check").all(), []);
  raw.close();
});

test("searching onchain history preserves the amount and detail of an existing token receipt", async () => {
  const { raw, database } = await setup();
  try {
    const chain = (await readEvmChainRegistry(database)).selected;
    const account = createWatchOnlyAccount(signer.address);
    await saveWatchOnlyAccount(database, account);
    const token = `0x${"4".repeat(40)}`;
    const transactionHash = `0x${"5".repeat(64)}`;
    const blockHash = `0x${"6".repeat(64)}`;
    const activityId = `inc20:${transactionHash.slice(2)}:0`;
    await database.runAsync(
      `INSERT INTO incoming_erc20_activity VALUES (
        $id, $accountId, $owner, $chainId, $fingerprint, $token, $token, '7',
        $hash, '0x0', '0x14', $blockHash, 12345
      )`,
      {
        $id: activityId,
        $accountId: account.id,
        $owner: account.address,
        $chainId: chain.id,
        $fingerprint: onchainConfigFingerprint(chain),
        $token: token,
        $hash: transactionHash,
        $blockHash: blockHash,
      },
    );
    await storeOnchainHistoryPage(
      database,
      account,
      chain,
      {
        from: 1,
        to: 20,
        mode: "activity",
        partial: false,
        observations: [
          {
            transactionHash,
            blockHash,
            blockNumber: 20,
            timestampMs: 12345,
            from: `0x${"7".repeat(40)}`,
            to: token,
            value: "0x0",
            success: true,
            action: "Receive tokens",
            approvals: [],
          },
        ],
      },
      new AbortController().signal,
    );
    const { snapshot } = await readActivityTimeline(database);
    const [entry] = snapshot.entries;
    assert.equal(snapshot.entries.length, 1);
    assert.equal(entry?.kind, "incoming-erc20");
    assert.equal(entry.operationId, activityId);
    assert.equal(entry.amountBaseUnits, 7n);
  } finally {
    raw.close();
  }
});

test("retained Activity receipts let the same account discover an unlisted held token", async () => {
  const { raw, database } = await setup();
  try {
    const chain = (await readEvmChainRegistry(database)).selected;
    const account = createWatchOnlyAccount(signer.address);
    const other = createWatchOnlyAccount(`0x${"2".repeat(40)}`);
    await saveWatchOnlyAccount(database, account);
    await clearPendingAccountActivation(database, account.id);
    const contract = `0x${"4".repeat(40)}`;
    const signal = new AbortController().signal;
    const observation = {
      transactionHash: `0x${"5".repeat(64)}`,
      blockHash: `0x${"6".repeat(64)}`,
      blockNumber: 20,
      timestampMs: 12345,
      from: other.address.toLowerCase(),
      to: contract,
      value: "0x0",
      success: true,
      action: "Receive tokens" as const,
      approvals: [],
      incomingErc20Contracts: [contract],
    };
    await storeOnchainHistoryPage(
      database,
      account,
      chain,
      {
        from: 1,
        to: 20,
        mode: "activity",
        partial: false,
        observations: [observation],
      },
      signal,
    );
    const scope = await readHeldTokenDiscoveryScope(database, chain.id);
    const candidate = scope.candidates[0];
    assert.deepEqual(candidate, {
      contractAddress: contract,
      observedIncoming: true,
    });
    const router = new RpcRouter({
      chainId: chain.id,
      endpoints: chain.rpcEndpoints,
      transport: async (_, init) => {
        const request = JSON.parse(String(init.body));
        if (request.method !== "eth_chainId") {
          assert.equal(request.method, "eth_call");
          assert.deepEqual(request.params, [
            {
              to: contract,
              data: `0x70a08231${account.address.slice(2).toLowerCase().padStart(64, "0")}`,
            },
            "latest",
          ]);
        }
        return Response.json({
          id: request.id,
          jsonrpc: "2.0",
          result:
            request.method === "eth_chainId"
              ? "0x1"
              : `0x${"1".padStart(64, "0")}`,
        });
      },
    });
    assert.deepEqual(
      await checkHeldTokenPage(scope.authority, [candidate], signal, router),
      { held: [candidate], checked: 1 },
    );
    const hasCandidate = async () =>
      (await readHeldTokenDiscoveryScope(database, chain.id)).candidates.some(
        ({ contractAddress }) => contractAddress === contract,
      );
    await saveWatchOnlyAccount(database, other);
    await setSelectedAccount(database, other.id);
    await clearPendingAccountActivation(database, other.id);
    assert.equal(await hasCandidate(), false);
    await setSelectedAccount(database, account.id);
    assert.equal(await hasCandidate(), true);
    await clearCompletedActivityHistory(database, []);
    assert.equal(await hasCandidate(), false);
  } finally {
    raw.close();
  }
});
