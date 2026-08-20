import assert from "node:assert/strict";
import test from "node:test";

import {
  TRANSACTION_NOTIFICATION_DEFAULT,
  revalidateTerminalTransactionNotificationStatus,
  revalidateTransactionNotificationPreference,
  revalidateTransactionNotificationSetting,
} from "./transactionNotificationPreference";

test("validates the bounded local transaction notification choices", () => {
  assert.equal(TRANSACTION_NOTIFICATION_DEFAULT, "off");
  assert.equal(revalidateTransactionNotificationPreference("off"), "off");
  assert.equal(revalidateTransactionNotificationPreference("on"), "on");
  assert.equal(
    revalidateTerminalTransactionNotificationStatus("confirmed"),
    "confirmed",
  );
  assert.equal(
    revalidateTerminalTransactionNotificationStatus("failed"),
    "failed",
  );
  assert.throws(() => revalidateTransactionNotificationPreference(true));
  assert.throws(() => revalidateTerminalTransactionNotificationStatus("sent"));
  assert.deepEqual(
    revalidateTransactionNotificationSetting({
      preference: "off",
      enabledAtMs: null,
    }),
    { preference: "off", enabledAtMs: null },
  );
  assert.deepEqual(
    revalidateTransactionNotificationSetting({
      preference: "on",
      enabledAtMs: 1,
    }),
    { preference: "on", enabledAtMs: 1 },
  );
  assert.throws(() =>
    revalidateTransactionNotificationSetting({
      preference: "on",
      enabledAtMs: null,
    }),
  );
  assert.throws(() =>
    revalidateTransactionNotificationSetting({
      preference: "off",
      enabledAtMs: 1,
    }),
  );
});
