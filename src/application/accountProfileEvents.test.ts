import assert from "node:assert/strict";
import test from "node:test";

import {
  notifyAccountProfilesChanged,
  subscribeToAccountProfiles,
} from "./accountProfileEvents";

test("profile changes refresh presentation listeners without registry authority", () => {
  let first = 0;
  let second = 0;
  const unsubscribeFirst = subscribeToAccountProfiles(() => {
    first += 1;
  });
  const unsubscribeSecond = subscribeToAccountProfiles(() => {
    second += 1;
  });

  notifyAccountProfilesChanged();
  unsubscribeFirst();
  notifyAccountProfilesChanged();
  unsubscribeSecond();

  assert.equal(first, 1);
  assert.equal(second, 2);
});
