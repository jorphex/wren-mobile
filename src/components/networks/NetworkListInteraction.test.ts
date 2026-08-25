import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = readFileSync("app/networks/index.tsx", "utf8");

test("network toggles preserve row position instead of sorting by enabled state", () => {
  const comparator = source.slice(
    source.indexOf("const compareChains"),
    source.indexOf("export default function NetworksScreen"),
  );

  assert.doesNotMatch(comparator, /\.enabled/u);
  assert.match(comparator, /BigInt\(left\.id/u);
  assert.match(comparator, /BigInt\(right\.id/u);
});
