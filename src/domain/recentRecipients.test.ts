import assert from "node:assert/strict";
import { test } from "node:test";

import {
  canonicalRecentRecipient,
  pruneRecentRecipients,
  RECENT_RECIPIENT_RETENTION_MS,
} from "./recentRecipients";

const item = canonicalRecentRecipient({
  accountId:
    "local:00000000000000000000000000000000:0x000000000000000000000000000000000000aaaa",
  chainId: "eip155:1",
  address: "0x000000000000000000000000000000000000bbbb",
  confirmedAt: 10,
});

test("recent recipient records are canonical, scoped, bounded, and expire", () => {
  assert.equal(item.address, "0x000000000000000000000000000000000000BbBB");
  assert.deepEqual(pruneRecentRecipients([item], 10), [item]);
  assert.deepEqual(
    pruneRecentRecipients([item], 10 + RECENT_RECIPIENT_RETENTION_MS + 1),
    [],
  );
  assert.throws(() =>
    canonicalRecentRecipient({ ...item, source: "walletconnect" }),
  );
});
