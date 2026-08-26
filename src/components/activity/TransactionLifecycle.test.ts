import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import type { TransactionReplacementAttempt } from "../../adapters/sqlite/transactionReplacement";
import {
  replacementLifecyclePresentation,
  transactionLifecyclePresentation,
} from "./transactionLifecyclePresentation";

test("transaction lifecycle maps durable states to one honest four-step path", () => {
  assert.deepEqual(
    transactionLifecyclePresentation("signed", "Ethereum", null),
    {
      detail: "Signed on this device. Not sent yet.",
      position: 0,
      steps: ["Signed", "Submitted", "Confirming", "Confirmed"],
      title: "Ready to submit",
      tone: "pending",
    },
  );
  assert.equal(
    transactionLifecyclePresentation("submitted", "Ethereum", null).position,
    2,
  );
  assert.deepEqual(
    transactionLifecyclePresentation("confirmed", "Ethereum", 1n),
    {
      detail: "1 confirmation observed on Ethereum.",
      position: 3,
      steps: ["Signed", "Submitted", "Confirming", "Confirmed"],
      title: "Confirmed",
      tone: "success",
    },
  );
});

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

test("large text uses a vertical connected timeline instead of colliding labels", () => {
  const source = readFileSync(
    "src/components/activity/TransactionLifecycle.tsx",
    "utf8",
  );
  assert.match(source, /useWrenLargeTextLayout/u);
  assert.match(source, /largeText && styles\.stepsLarge/u);
  assert.match(source, /largeText && styles\.lineLarge/u);
  assert.match(source, /largeText && styles\.stepLabelLarge/u);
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
