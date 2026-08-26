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
    "Choose one enabled network or combine balances across all of them.",
  );
  assert.deepEqual(presentation, {
    all: {
      accessibilityHint: "Shows balances from every enabled network",
      label: "All networks",
    },
    network: {
      accessibilityHint: "Shows balances only on Ethereum",
      label: "Ethereum",
    },
  });
});

test("Home and Assets use the shared flat scope list while retaining their own handlers", () => {
  const chooser = source("./NetworkScopeChooser.tsx");
  const home = source("../../../app/(tabs)/index.tsx");
  const assets = source("../../../app/assets/index.tsx");

  assert.match(chooser, /accessibilityRole="radiogroup"/u);
  assert.match(chooser, /<WrenListRow\b/u);
  assert.match(chooser, /accessibilityRole="radio"/u);
  assert.match(chooser, /<NetworkMark/u);
  assert.match(chooser, /rowSeparated/u);
  assert.match(chooser, /Shows balances from every enabled network/u);
  assert.match(
    chooser,
    /accessibilityHint=\{presentation\.network\.accessibilityHint\}/u,
  );
  assert.match(chooser, /enabledChains\.map/u);
  assert.doesNotMatch(chooser, /checkmark|shield|WrenSelectionOption/u);
  assert.doesNotMatch(chooser, /borderRadius|backgroundColor/u);

  for (const caller of [home, assets]) {
    assert.match(caller, /NetworkScopeChooser/u);
    assert.doesNotMatch(caller, /Changes only what (?:Wallet|Assets) shows\./u);
  }
  assert.match(
    home,
    /onChooseAll=\{\(\) => \{[\s\S]*?setWalletAssetScope\("all"\);[\s\S]*?closeSheet\(\);/u,
  );
  assert.match(
    assets,
    /onChooseAll=\{onChooseAll\}[\s\S]*?onChooseChain=\{onChooseChain\}/u,
  );
});
