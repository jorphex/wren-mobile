import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

test("native asset quote polling stays foreground-owned and bounded", async () => {
  const source = await readFile(
    new URL("./useNativeAssetPrice.ts", import.meta.url),
    "utf8",
  );

  assert.match(source, /5 \* 60 \* 1_000/u);
  assert.match(source, /onInactive: \(\) => cancel\(true\)/u);
  assert.match(source, /return \(\) => \{[\s\S]*cancel\(true\)/u);
  assert.doesNotMatch(source, /SQLite|AsyncStorage|accountAddress/u);
});
