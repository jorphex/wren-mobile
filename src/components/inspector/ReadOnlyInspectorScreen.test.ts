import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";

test("Inspector remains local-first, bounded, and lifecycle-cancelled", async () => {
  const source = await readFile(
    new URL("./ReadOnlyInspectorScreen.tsx", import.meta.url),
    "utf8",
  );
  assert.match(source, /maxLength=\{65_536\}/u);
  assert.match(source, /inspectReadOnlyInputWithConfiguredRpc/u);
  assert.match(source, /AbortController/u);
  assert.match(source, /subscribeToChainRegistry/u);
  assert.match(source, /AppState\.addEventListener\("change"/u);
  assert.match(source, /Your configured RPC may add context/u);
  assert.match(source, /accessibilityLiveRegion="polite"/u);
  assert.match(source, /WrenLedgerSection/u);
  assert.match(source, /WrenFactRow/u);
  assert.match(source, /WrenNotice/u);
  assert.match(source, /const invalidateResult = useCallback/u);
  assert.match(
    source,
    /invalidateResult\(\);[\s\S]*setTypedDataVersion\(candidate\)/u,
  );
  assert.ok((source.match(/invalidateResult\(\);/gu)?.length ?? 0) >= 7);
});

test("configured Inspector RPC accepts only a current configured gas estimate", async () => {
  const source = await readFile(
    new URL(
      "../../application/readOnlyInspectorConfiguredRpc.ts",
      import.meta.url,
    ),
    "utf8",
  );
  assert.match(source, /openReadSession\(\["eth_estimateGas"\]\)/u);
  assert.match(source, /readRegistry: readChainRegistry/u);
  assert.match(source, /dependencies\.readRegistry\(database\)/u);
  assert.match(source, /sameConfiguredChain/u);
  assert.match(source, /router\?\.cancelPending\(\)/u);
  assert.doesNotMatch(source, /eth_sendTransaction/u);
});
