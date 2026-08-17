import assert from "node:assert/strict";
import { test } from "node:test";

test("repository pins the active Node release", () => {
  assert.equal(process.versions.node, "24.18.1");
});
