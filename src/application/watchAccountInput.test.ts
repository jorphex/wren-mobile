import assert from "node:assert/strict";
import test from "node:test";

import { resolveWatchAccountInput } from "./watchAccountInput";

const observation = Object.freeze({
  name: "wren.eth",
  address: "0x00000000000000000000000000000000000000AA",
  chainId: "eip155:1" as const,
  configFingerprint: "0x1234",
  observedAt: 1,
  trust: "onchain-forward-resolution" as const,
});

test("a direct address is admitted without ENS network work", async () => {
  let called = false;
  const result = await resolveWatchAccountInput(
    observation.address,
    async () => {
      called = true;
      return observation;
    },
  );
  assert.equal(called, false);
  assert.equal(result.account.address, observation.address);
  assert.equal(result.ens, null);
});

test("an ENS name resolves and is admitted in the same action", async () => {
  const names: string[] = [];
  const result = await resolveWatchAccountInput("  WREN.eth ", async (name) => {
    names.push(name);
    return observation;
  });
  assert.deepEqual(names, ["wren.eth"]);
  assert.equal(result.account.address, observation.address);
  assert.equal(result.ens, observation);
});

test("a mismatched ENS observation fails closed", async () => {
  await assert.rejects(
    resolveWatchAccountInput("wren.eth", async () => ({
      ...observation,
      name: "other.eth",
    })),
    /ENS name changed/u,
  );
});
