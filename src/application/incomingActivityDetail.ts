import type { SQLiteDatabase } from "expo-sqlite";
import { getAddress } from "ethers";

import { readAccountRegistryInTransaction } from "../adapters/sqlite/accountRegistry";
import { readEvmChainRegistryInTransaction } from "../adapters/sqlite/chains";
import { listCustomErc20DefinitionsInTransaction } from "../adapters/sqlite/customErc20Definitions";
import { computeRpcConfigFingerprint } from "../adapters/rpc/router";
import { findReviewedTokenCatalogEntry } from "../domain/reviewedTokenCatalog";
import type { Erc20AssetDefinition } from "../domain/asset";

const RECEIPT_ID = /^inc20:([0-9a-f]{64}):(0|[1-9][0-9]{0,77})$/u;
const HASH = /^0x[0-9a-f]{64}$/u;
const QUANTITY = /^0x(?:0|[1-9a-f][0-9a-f]{0,63})$/u;
const UINT256_MAX = (1n << 256n) - 1n;

interface ReceiptRow {
  readonly account_address: string;
  readonly chain_id: string;
  readonly config_fingerprint: string;
  readonly contract_address: string;
  readonly amount_base_units: string;
  readonly transaction_hash: string;
  readonly log_index: string;
  readonly block_number: string;
  readonly block_hash: string;
  readonly observed_at: number;
}

export interface IncomingActivityDetail {
  readonly receiptId: string;
  readonly accountId: string;
  readonly accountAddress: string;
  readonly chainId: `eip155:${string}`;
  readonly networkName: string;
  readonly explorer: string | null;
  readonly contractAddress: string;
  readonly amountBaseUnits: bigint;
  readonly transactionHash: `0x${string}`;
  readonly blockNumber: bigint;
  readonly observedAt: number;
  readonly token: Erc20AssetDefinition | undefined;
}

/** Exact selected-account local observation. Never performs RPC or grants authority. */
export async function readIncomingActivityDetail(
  database: SQLiteDatabase,
  receiptId: string,
): Promise<IncomingActivityDetail | null> {
  const identity =
    typeof receiptId === "string" ? RECEIPT_ID.exec(receiptId) : null;
  if (!identity || BigInt(identity[2]!) > UINT256_MAX) return null;
  let result: IncomingActivityDetail | null = null;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const accounts = await readAccountRegistryInTransaction(transaction);
    const account = accounts.selected;
    if (!account) return;
    const row = await transaction.getFirstAsync<ReceiptRow>(
      `SELECT account_address, chain_id, config_fingerprint, contract_address,
              amount_base_units, transaction_hash, log_index, block_number,
              block_hash, observed_at
       FROM incoming_erc20_activity
       WHERE activity_id = $receiptId AND account_id = $accountId
       LIMIT 1`,
      { $receiptId: receiptId, $accountId: account.id },
    );
    if (!row) return;
    const registry = await readEvmChainRegistryInTransaction(transaction);
    const chain = registry.chains.find((entry) => entry.id === row.chain_id);
    if (
      !chain?.enabled ||
      account.address !== row.account_address ||
      row.config_fingerprint !==
        computeRpcConfigFingerprint({
          chainId: chain.id,
          endpoints: chain.rpcEndpoints,
        })
    )
      return;
    if (
      !HASH.test(row.transaction_hash) ||
      row.transaction_hash !== `0x${identity[1]}` ||
      !QUANTITY.test(row.log_index) ||
      BigInt(row.log_index).toString() !== identity[2] ||
      !QUANTITY.test(row.block_number) ||
      !HASH.test(row.block_hash) ||
      !/^[1-9][0-9]{0,77}$/u.test(row.amount_base_units) ||
      BigInt(row.amount_base_units) > UINT256_MAX ||
      !Number.isSafeInteger(row.observed_at) ||
      row.observed_at <= 0 ||
      row.observed_at > 8_640_000_000_000_000
    )
      throw new Error("Stored token receipt is invalid");
    const contractAddress = getAddress(row.contract_address);
    let token = findReviewedTokenCatalogEntry(
      chain.id,
      contractAddress,
    )?.definition;
    if (!token) {
      const custom = await listCustomErc20DefinitionsInTransaction(transaction);
      token = custom.find(
        (entry) =>
          entry.observation.definition.chainId === chain.id &&
          entry.observation.definition.contractAddress === contractAddress,
      )?.observation.definition;
    }
    result = Object.freeze({
      receiptId,
      accountId: account.id,
      accountAddress: account.address,
      chainId: chain.id,
      networkName: chain.name,
      explorer: chain.explorer ?? null,
      contractAddress,
      amountBaseUnits: BigInt(row.amount_base_units),
      transactionHash: row.transaction_hash as `0x${string}`,
      blockNumber: BigInt(row.block_number),
      observedAt: row.observed_at,
      token,
    });
  });
  return result;
}
