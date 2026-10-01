import assert from "node:assert/strict";
import test from "node:test";

import {
  compactContactOutsideWrenStatus,
  outsideWrenCheckDate,
} from "./contactProvenancePresentation";

test("contact provenance formatting cannot crash on invalid date evidence", () => {
  assert.equal(
    outsideWrenCheckDate(Number.MAX_SAFE_INTEGER),
    "Date unavailable",
  );
  assert.equal(compactContactOutsideWrenStatus(undefined), undefined);
  assert.equal(
    compactContactOutsideWrenStatus(Number.MAX_SAFE_INTEGER),
    "Address checked · Date unavailable",
  );
});
