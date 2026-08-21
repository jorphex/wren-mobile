import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  ERC20_TRANSFER_EXECUTION_ENABLED,
  Erc20TransferExecutionError,
  executeProductionErc20Transfer,
} from "./erc20TransferExecution";

test("ERC-20 public execution gate rejects before authority, RPC, outbox, or native work", async () => {
  assert.equal(ERC20_TRANSFER_EXECUTION_ENABLED, false);
  let databaseReads = 0;
  let rpcReads = 0;
  const database = new Proxy(
    {},
    {
      get() {
        databaseReads += 1;
        throw new Error("database accessed");
      },
    },
  );
  const rpc = new Proxy(
    {},
    {
      get() {
        rpcReads += 1;
        throw new Error("rpc accessed");
      },
    },
  );
  await assert.rejects(
    () =>
      executeProductionErc20Transfer(
        database as never,
        rpc as never,
        new Proxy(
          {},
          {
            get: () => {
              throw new Error("native accessed");
            },
          },
        ) as never,
        {
          signerId: `local:${"1".repeat(32)}:0x000000000000000000000000000000000000dead`,
          contractAddress: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
          recipient: "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045",
          amountBaseUnits: 1n,
        },
        {
          randomBytes: async () => new Uint8Array(16),
          qualificationBuild: false,
        },
      ),
    (error: unknown) =>
      error instanceof Erc20TransferExecutionError &&
      error.code === "unavailable",
  );
  assert.equal(databaseReads, 0);
  assert.equal(rpcReads, 0);
});

test("ERC-20 production runtime gates before constructing selected-chain RPC", async () => {
  const source = await readFile(
    fileURLToPath(
      new URL("./transactionExecutionRuntime.native.ts", import.meta.url),
    ),
    "utf8",
  );
  const entry = source.slice(
    source.indexOf("export async function executeAndSubmitErc20Transfer"),
    source.indexOf(
      "export async function reconcileProductionUncertainTransaction",
    ),
  );
  assert.ok(entry.indexOf("ERC20_TRANSFER_EXECUTION_ENABLED !== true") >= 0);
  assert.ok(entry.indexOf("nativeVault.getStatus()") >= 0);
  assert.ok(
    entry.indexOf("ERC20_TRANSFER_EXECUTION_ENABLED !== true") <
      entry.indexOf("currentRpc(database)"),
  );
});

test("native-transfer runtime requires its exact capability before constructing selected-chain RPC", async () => {
  const source = await readFile(
    fileURLToPath(
      new URL("./transactionExecutionRuntime.native.ts", import.meta.url),
    ),
    "utf8",
  );
  const entry = source.slice(
    source.indexOf("export async function executeAndSubmitNativeTransfer"),
    source.indexOf("export async function executeAndSubmitContractCall"),
  );
  assert.ok(entry.indexOf("NATIVE_TRANSFER_EXECUTION_ENABLED !== true") >= 0);
  assert.ok(entry.indexOf("status.canSignNativeTransfer !== true") >= 0);
  assert.ok(
    entry.indexOf("NATIVE_TRANSFER_EXECUTION_ENABLED !== true") <
      entry.indexOf("currentRpc(database)"),
  );
});
