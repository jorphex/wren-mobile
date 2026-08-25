import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";

test("settings data only transports the bounded public settings export", async () => {
  const source = await readFile(
    new URL("./SettingsDataScreen.tsx", import.meta.url),
    "utf8",
  );
  assert.match(source, /copyToCacheDirectory: true/u);
  assert.match(source, /MAX_WREN_MOBILE_SETTINGS_EXPORT_BYTES/u);
  assert.match(source, /previewWrenMobileSettingsExportRestore/u);
  assert.match(source, /applyWrenMobileSettingsExportRestore/u);
  assert.match(source, /file\?\.delete\(\)/u);
  assert.match(source, /Wallets and secrets are not included/u);
  assert.match(source, /WrenReviewOverlay/u);
  assert.match(source, /type SettingsDataStatus/u);
  assert.match(source, /tone: "uncertain"/u);
  assert.match(source, /tone: "danger"/u);
  assert.match(source, /tone: "success"/u);
  assert.match(source, /pending\.preview\.targetRevision/u);
  assert.match(source, /restoreFocusRef=\{exportLauncherRef\}/u);
  assert.match(source, /setExportReviewVisible\(false\)/u);
  assert.match(source, /AppState\.addEventListener\("change"/u);
  assert.match(source, /WrenLedgerSection/u);
  assert.match(source, /WrenActionShelf/u);
  assert.match(
    source,
    /status\.tone === "success" \|\| status\.tone === "info"/u,
  );
  assert.doesNotMatch(source, /Alert\.alert/u);
  assert.doesNotMatch(source, /nativeVault/u);
  assert.doesNotMatch(source, /customEvmChain/u);
});
