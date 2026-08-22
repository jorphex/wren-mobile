import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("Activity fences route-owned work when it loses foreground authority", async () => {
  const source = await readFile(
    new URL("../../app/(tabs)/activity.tsx", import.meta.url),
    "utf8",
  );

  assert.match(source, /import \{ AppState \} from "react-native"/u);
  assert.match(
    source,
    /const appActiveRef = useRef\(AppState\.currentState === "active"\)/u,
  );
  assert.match(
    source,
    /const invalidateRouteWork = useCallback\(\(\) => \{[\s\S]*?refreshGeneration\.current \+= 1;[\s\S]*?controllerRef\.current\?\.abort\(\);[\s\S]*?incoming\.cancel\(\);[\s\S]*?setRecovery\(undefined\);[\s\S]*?setRetryCandidate\(undefined\);[\s\S]*?setClearCandidates\(undefined\)/u,
  );
  assert.match(
    source,
    /AppState\.addEventListener\("change", reconcileAppState\)/u,
  );
  assert.match(
    source,
    /if \(nextState !== "active"\) \{\s+invalidateRouteWork\(\);/u,
  );
  assert.match(source, /if \(!isInteractive\(\)\) return;/u);
  assert.match(
    source,
    /if \(controller\.signal\.aborted \|\| !isInteractive\(\)\) return;/u,
  );
});

test("Activity clear truthfully scopes its capped recent list and global settled supplemental rows", async () => {
  const source = await readFile(
    new URL("../../app/(tabs)/activity.tsx", import.meta.url),
    "utf8",
  );
  const screen = await readFile(
    new URL("../components/activity/ActivityScreen.tsx", import.meta.url),
    "utf8",
  );

  assert.match(source, /setClearCandidates\(clearable\)/u);
  assert.match(source, /entry\.kind !== "walletconnect-request"/u);
  assert.match(source, /entry\.kind !== "incoming-erc20"/u);
  assert.match(
    source,
    /eligible completed transaction records from Wren's recent Activity list/u,
  );
  assert.match(source, /every settled WalletConnect request/u);
  assert.match(
    source,
    /confirmed incoming token-transfer presentation record/u,
  );
  assert.match(
    source,
    /Older transaction records not shown stay on this device/u,
  );
  assert.match(source, /Older transaction records not shown remain/u);
  assert.match(source, /incoming-token discovery cursors stay available/u);
  assert.match(screen, /Clear eligible recent Activity records/u);
  assert.match(screen, /variant="danger"/u);
  assert.match(screen, /walletconnect-request"\) return "Connected apps"/u);
  assert.match(screen, /incoming-erc20"\) return "Received tokens"/u);
  assert.doesNotMatch(screen, /subtitle="Recent activity/u);
  assert.match(
    screen,
    /Older transaction records not shown stay on this device/u,
  );
});
