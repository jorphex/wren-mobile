import assert from "node:assert/strict";
import test from "node:test";

import type { TransactionReplacementAttempt } from "../../adapters/sqlite/transactionReplacement";
import {
  replacementLifecyclePresentation,
  transactionLifecyclePresentation,
} from "./transactionLifecyclePresentation";

test("uncertain, failed, reorged, and canceled states never imply success", () => {
  const uncertain = transactionLifecyclePresentation("uncertain", "Base", null);
  assert.equal(uncertain.steps[1], "Checking");
  assert.match(uncertain.detail, /Do not retry yet/u);

  const failed = transactionLifecyclePresentation("failed", "Base", 1n);
  assert.equal(failed.steps[3], "Failed");
  assert.equal(failed.tone, "danger");

  assert.equal(
    transactionLifecyclePresentation("reorged", "Base", null).position,
    2,
  );
  assert.equal(
    transactionLifecyclePresentation("interrupted", "Base", null).position,
    -1,
  );
});

test("replacement lifecycle names the winning transaction without promising cancellation", () => {
  const attempt = (state: TransactionReplacementAttempt["state"]) =>
    ({ replacementKind: "cancel", state }) as TransactionReplacementAttempt;
  assert.deepEqual(replacementLifecyclePresentation(attempt("confirmed")), {
    detail: "Cancel attempt won the nonce and received a network receipt.",
    position: 3,
    steps: ["Original", "Replacement", "Confirming", "Settled"],
    title: "Replacement confirmed",
    tone: "success",
  });
  assert.equal(
    replacementLifecyclePresentation(attempt("original-confirmed")).title,
    "Original confirmed first",
  );
  assert.match(
    replacementLifecyclePresentation(attempt("submission-uncertain")).detail,
    /Check both exact hashes/u,
  );
});
