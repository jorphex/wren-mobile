import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import type { SQLiteDatabase } from "expo-sqlite";

import type { RpcPort } from "../ports/rpc";
import {
  EIP7702_REVOCATION_EXECUTION_ENABLED,
  executeProductionEip7702Revocation,
} from "./eip7702Revocation";

const source = readFileSync("src/application/eip7702Revocation.ts", "utf8");

test("distribution EIP-7702 gate rejects before database, RPC, or native access", async () => {
  assert.equal(EIP7702_REVOCATION_EXECUTION_ENABLED, false);
  const touched: string[] = [];
  const trap = new Proxy(
    {},
    {
      get(_target, key) {
        touched.push(String(key));
        throw new Error("boundary crossed");
      },
    },
  );
  await assert.rejects(
    () =>
      executeProductionEip7702Revocation(
        trap as SQLiteDatabase,
        trap as RpcPort,
        trap as never,
        {
          qualificationBuild: false,
          randomBytes: async () => new Uint8Array(16),
          target: {
            accountId: "account:unreachable",
            address: "0x0000000000000000000000000000000000000001",
          },
        },
      ),
    /unavailable/u,
  );
  assert.deepEqual(touched, []);
});

test("revocation binds the viewed account and revalidates code, nonce, balance, and authority after native signing", () => {
  assert.match(source, /initial\.signer\.id !== options\.target\.accountId/u);
  assert.match(
    source,
    /initial\.signer\.address !== options\.target\.address/u,
  );
  const revalidation = source.indexOf(
    "await revalidateSignedEvidence(database, rpc, preflight, options.signal)",
  );
  const persistence = source.indexOf("await recordSignedTransaction(database");
  assert.ok(revalidation > 0 && persistence > revalidation);
  assert.match(source, /pendingNonce !== preflight\.transaction\.nonce/u);
  assert.match(
    source,
    /keccak256\(delegateCode\) !== preflight\.evidence\.delegateCodeHash/u,
  );
  assert.match(
    source,
    /pendingBalance < preflight\.evidence\.maximumNativeFee/u,
  );
  assert.match(source, /await authority\(database, expected\)/u);
  assert.match(source, /\[signer\]: Object\.freeze\(\{ code: "0x" \}\)/u);
});
