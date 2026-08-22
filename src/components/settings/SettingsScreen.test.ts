import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const screen = readFileSync("app/settings/index.tsx", "utf8");

test("Recent recipients are enabled immediately but deletion requires a destructive full-screen review", () => {
  assert.match(screen, /if \(next\) \{[\s\S]*setEnabled\(true\)/u);
  assert.match(screen, /setRecentRecipientDeletionReviewVisible\(true\)/u);
  assert.match(screen, /<WrenReviewOverlay/u);
  assert.match(screen, /kind="destructive"/u);
  assert.match(screen, /title="Delete recent recipients\?"/u);
  assert.match(screen, /confirmLabel="Delete recipients"/u);
  assert.match(
    screen,
    /This deletes every successful local send recipient stored on this device\. It cannot be undone\./u,
  );
  assert.match(screen, /await recentRecipients\.setEnabled\(false\)/u);
  assert.match(screen, /pending=\{recentRecipients\.saving\}/u);
  assert.match(screen, /restoreFocusRef=\{recentRecipientsLauncherRef\}/u);
  assert.match(
    screen,
    /collapsable=\{false\} ref=\{recentRecipientsLauncherRef\}/u,
  );
  assert.doesNotMatch(screen, /Alert\.alert/u);
});
