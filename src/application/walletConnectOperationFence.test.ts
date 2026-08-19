import assert from "node:assert/strict";
import test from "node:test";

import { createWalletConnectOperationFence } from "./walletConnectOperationFence";

test("WalletConnect UI operations are single-flight and exact-owner released", () => {
  const fence = createWalletConnectOperationFence();
  const first = fence.begin();

  assert.throws(() => fence.begin(), /already in progress/u);
  assert.equal(fence.complete(first + 1), false);
  assert.throws(() => fence.begin(), /already in progress/u);
  assert.equal(fence.complete(first), true);

  const second = fence.begin();
  assert.notEqual(second, first);
  assert.equal(fence.complete(second), true);
});
