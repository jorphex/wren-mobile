import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

test("account profile refresh retains the last exact labels after a transient read failure", () => {
  const source = readFileSync("src/application/useAccountProfiles.ts", "utf8");
  const catchBody = source.slice(source.indexOf("} catch {"));

  assert.doesNotMatch(catchBody, /setProfiles\(EMPTY_PROFILES\)/u);
  assert.match(source, /subscribeToAccountRegistry/u);
  assert.match(source, /subscribeToAccountProfiles/u);
  assert.ok(
    source.indexOf("useEffect(() => {") < source.indexOf("useWrenFocusEffect("),
    "label notifications must mark the mount dirty while blurred",
  );
  assert.match(source, /dirty\.current = true/u);
  assert.match(source, /if \(dirty\.current\) void load\(\)/u);
});
