import assert from "node:assert/strict";
import test from "node:test";

import type { RpcReadSession } from "../ports/rpc";
import { resolveEnsNameThroughRpc } from "./ensResolution";

const word = (address: string) => `0x${"0".repeat(24)}${address.slice(2)}`;

test("resolves normalized ENS through one pinned onchain read session", async () => {
  const calls: unknown[] = [];
  const results = [
    word("0x0000000000000000000000000000000000000001"),
    word("0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045"),
  ];
  let closed = false;
  const session: RpcReadSession = {
    async request(method, params) {
      calls.push([method, params]);
      return results.shift();
    },
    close() {
      closed = true;
    },
  };
  const observation = await resolveEnsNameThroughRpc(
    "vitalik.eth",
    { openReadSession: async () => session },
    `0x${"11".repeat(32)}`,
    1,
  );
  assert.equal(observation.name, "vitalik.eth");
  assert.equal(
    observation.address,
    "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045",
  );
  assert.equal(calls.length, 2);
  assert.equal(closed, true);
});

test("rejects zero and malformed ENS answers and always closes the session", async () => {
  let closed = false;
  const session: RpcReadSession = {
    async request() {
      return `0x${"0".repeat(64)}`;
    },
    close() {
      closed = true;
    },
  };
  await assert.rejects(() =>
    resolveEnsNameThroughRpc(
      "missing.eth",
      { openReadSession: async () => session },
      "fingerprint",
      1,
    ),
  );
  assert.equal(closed, true);
});
