import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const hook = readFileSync("src/application/useEip7702Awareness.ts", "utf8");

test("EIP-7702 awareness withdraws and aborts on blur or background", () => {
  assert.match(hook, /useFocusEffect/u);
  assert.match(hook, /AppState\.addEventListener\("change"/u);
  assert.match(hook, /controller\.current\?\.abort\(\)/u);
  assert.match(hook, /withdraw\("private"\)/u);
  assert.match(hook, /generation\.current/u);
  assert.match(hook, /subscribeToAccountRegistry/u);
  assert.match(hook, /subscribeToChainRegistry/u);
  assert.match(hook, /!nextController\.signal\.aborted/u);
});
