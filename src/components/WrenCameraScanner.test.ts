import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = readFileSync("src/components/WrenCameraScanner.tsx", "utf8");

test("camera shell unmounts inactive previews and fences queued native callbacks", () => {
  assert.match(
    source,
    /const previewActive = active && !paused && permission\?\.granted === true/u,
  );
  assert.match(source, /previewActive \? \([\s\S]*?<CameraView/u);
  assert.match(source, /lifecycle\.current\.generation !== previewGeneration/u);
  assert.match(
    source,
    /if \(!wasActive\.current && active\) onLifecycleActive\?\.\(\)/u,
  );
  assert.match(source, /onLifecycleInactive\?\.\(\)/u);
  assert.match(source, /barcodeTypes: \["qr"\]/u);
  assert.match(source, /facing="back"/u);
  assert.match(source, /pausedLabel = "Working…"/u);
  assert.match(
    source,
    /\{paused \? <Text style=\{styles\.working\}>\{pausedLabel\}/u,
  );
});
