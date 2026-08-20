import assert from "node:assert/strict";
import test from "node:test";

import {
  canonicalizeAccountLabel,
  MAX_ACCOUNT_LABEL_LENGTH,
} from "./accountProfile";

test("canonicalizes account labels without changing authority identity", () => {
  assert.equal(
    canonicalizeAccountLabel("  Treasury   watch  "),
    "Treasury watch",
  );
  assert.throws(() => canonicalizeAccountLabel("\u0000unsafe"));
  assert.throws(() =>
    canonicalizeAccountLabel("x".repeat(MAX_ACCOUNT_LABEL_LENGTH + 1)),
  );
});
