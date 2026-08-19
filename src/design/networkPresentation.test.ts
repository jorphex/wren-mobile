import assert from "node:assert/strict";
import test from "node:test";

import { networkPresentationName } from "./networkPresentation";

test("clarifies Ethereum without mutating other registry names", () => {
  assert.equal(networkPresentationName("eip155:1", "Mainnet"), "Ethereum");
  assert.equal(networkPresentationName("eip155:8453", "Base"), "Base");
});
