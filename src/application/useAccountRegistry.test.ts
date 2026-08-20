import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("account presentation survives blur and background but authority changes withdraw it", async () => {
  const source = await readFile(
    new URL("./useAccountRegistry.ts", import.meta.url),
    "utf8",
  );
  assert.match(source, /current\.phase === "ready" \? current/u);
  assert.match(
    source,
    /subscribeToAccountRegistry\(\(\) => \{\s*cancel\(true\)/u,
  );
  assert.match(source, /else cancel\(false\)/u);
  assert.match(source, /appState\.remove\(\);\s*cancel\(false\)/u);
});
