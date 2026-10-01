import assert from "node:assert/strict";
import test from "node:test";

import type { SQLiteDatabase } from "expo-sqlite";

import type { RpcPort } from "../ports/rpc";
import {
  EIP7702_REVOCATION_EXECUTION_ENABLED,
  executeProductionEip7702Revocation,
} from "./eip7702Revocation";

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
