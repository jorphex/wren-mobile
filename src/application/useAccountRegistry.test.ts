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
    /const visible = focused\.current && AppState\.currentState === "active"/u,
  );
  assert.match(source, /cancel\(visible\)/u);
  assert.match(source, /if \(visible\) void load\(\)/u);
  assert.ok(
    source.indexOf("useEffect(() => {") < source.indexOf("useWrenFocusEffect("),
    "registry notifications must remain subscribed while the route is blurred",
  );
  assert.match(source, /else cancel\(false\)/u);
  assert.match(source, /appState\.remove\(\);\s*cancel\(false\)/u);
  assert.match(source, /const refresh = useCallback\(\(\) => \{/u);
  assert.match(source, /return \{ \.\.\.state, refresh \}/u);
});
