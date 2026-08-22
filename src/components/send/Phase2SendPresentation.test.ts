import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const read = (path: string) => readFile(path, "utf8");

test("Send uses one shared route scroll owner and fixed stage actions", async () => {
  const route = await read("app/send/index.tsx");
  assert.match(route, /<WrenScreen[\s\S]*actionShelf=/u);
  assert.match(route, /const actionShelf = \(/u);
  assert.match(route, /actionShelf=\{actionShelf\}/u);
  assert.match(route, /<WrenActionShelf>/u);
  assert.doesNotMatch(
    route,
    /<ScrollView|function SendCanvas|function Header/u,
  );
  assert.match(route, /label="Review transfer"/u);
  assert.match(route, /label="Check fee"/u);
  assert.match(route, /label="Open native review"/u);
  assert.match(route, /label="View Activity"/u);
});

test("native and token final checks share ledger and notice language", async () => {
  const [token, review, outcome] = await Promise.all([
    read("src/components/send/Erc20SendPresentation.tsx"),
    read("src/components/send/SendReview.tsx"),
    read("src/components/send/SendOutcome.tsx"),
  ]);
  assert.match(review, /WrenLedgerSection title="Authority"/u);
  assert.match(review, /WrenLedgerSection title="Cost"/u);
  assert.match(review, /title="Final check expired"/u);
  assert.match(token, /Token fee and final check/u);
  assert.match(token, /<WrenLedgerSection title="Authority">/u);
  assert.match(token, /<WrenLedgerSection title="Cost">/u);
  assert.match(token, /Token contract/u);
  assert.match(outcome, /Submission uncertain/u);
  assert.match(outcome, /signed-not-submitted/u);
  assert.match(outcome, /Transaction hash/u);
});

test("admitted-only fee and Sweep seams remain absent from product routes", async () => {
  const route = await read("app/send/index.tsx");
  assert.doesNotMatch(
    route,
    /executeAdmitted(?:NativeTransfer|ContractCall|Erc20Transfer)FeeEdit/u,
  );
  assert.doesNotMatch(
    route,
    /executeAdmittedSweepCall|createAdmittedSweepRuntime/u,
  );
});
