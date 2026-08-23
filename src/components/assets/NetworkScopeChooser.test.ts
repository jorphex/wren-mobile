import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  networkScopeChooserCopy,
  networkScopeChooserPresentation,
} from "./networkScopePresentation";

function source(path: string): string {
  return readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");
}

test("network scope choices keep the same concise labels and radio semantics", () => {
  const presentation = networkScopeChooserPresentation("Ethereum");

  assert.equal(
    networkScopeChooserCopy,
    "Changes only what you see. Sending stays on the Home network. Connected apps keep approved network access.",
  );
  assert.deepEqual(presentation, {
    all: {
      accessibilityHint: "Shows balances from every enabled network",
      label: "All networks",
    },
    home: {
      accessibilityHint: "Shows balances only on Ethereum",
      label: "Ethereum",
    },
  });
});

test("Home and Assets use the shared flat scope chooser while retaining their own handlers", () => {
  const chooser = source("./NetworkScopeChooser.tsx");
  const home = source("../../../app/(tabs)/index.tsx");
  const assets = source("../../../app/assets/index.tsx");

  assert.match(chooser, /<WrenSelectionGroup\b/u);
  assert.match(chooser, /compact/u);
  assert.match(chooser, /accessibilityHint=\{presentation\.all\.accessibilityHint\}/u);
  assert.match(chooser, /accessibilityHint=\{presentation\.home\.accessibilityHint\}/u);
  assert.doesNotMatch(chooser, /checkmark|shield|WrenIcon/u);
  assert.doesNotMatch(chooser, /borderRadius|backgroundColor/u);

  for (const caller of [home, assets]) {
    assert.match(caller, /NetworkScopeChooser/u);
    assert.doesNotMatch(caller, /Changes only what (?:Wallet|Assets) shows\./u);
  }
  assert.match(
    home,
    /onChooseAll=\{\(\) => \{[\s\S]*?setHomeAssetScope\("all"\);[\s\S]*?closeSheet\(\);/u,
  );
  assert.match(
    assets,
    /onChooseAll=\{onChooseAll\}[\s\S]*?onChooseHome=\{onChooseHome\}/u,
  );
});
