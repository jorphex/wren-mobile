import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const presenter = readFileSync(
  "src/components/walletConnect/WalletConnectSafetyPresenter.tsx",
  "utf8",
);
const composition = readFileSync(
  "src/application/walletConnectSafeGuardrailComposition.ts",
  "utf8",
);
const hook = readFileSync("src/application/useWalletConnect.ts", "utf8");

test("the global safety presenter requires exact review evidence for every decision", () => {
  assert.match(
    presenter,
    /onApproveSafeReview\(safe\.reviewId, safe\.fingerprint\)/u,
  );
  assert.match(
    presenter,
    /onApproveGuardrailWarning\(\s*warning\.reviewId,\s*warning\.fingerprint\s*\)/u,
  );
  assert.match(presenter, /onRejectSafeReview\(safe\.reviewId\)/u);
  assert.match(presenter, /onRejectGuardrailWarning\(warning\.reviewId\)/u);
  assert.match(presenter, /visible=\{safe !== undefined\}/u);
  assert.match(presenter, /visible=\{warning !== undefined\}/u);
  assert.match(presenter, /cancelLabel="Decline"/u);
  assert.doesNotMatch(presenter, /cancelLabel="Reject"/u);
  assert.match(
    presenter,
    /confirmDisabled=\{safe === undefined \|\| failedSafeReview\}/u,
  );
  assert.match(presenter, /WALLETCONNECT_SAFE_REVIEW_SETTLEMENT_MESSAGE/u);
  assert.match(
    presenter,
    /message=\{failedSafeReview \? state\.message : undefined\}/u,
  );
  assert.match(
    presenter,
    /cancelLabel=\{failedSafeReview \? "Close" : "Decline"\}/u,
  );
  assert.match(presenter, /label="Full address"/u);
  assert.match(presenter, /value="This account only"/u);
  assert.match(presenter, /label="Connected app"/u);
  assert.match(presenter, /label="Session network"/u);
});

test("the safety sheets use shared review primitives and show every bounded authority fact", () => {
  assert.match(presenter, /WrenReviewOverlay/u);
  assert.match(presenter, /WrenLedgerSection/u);
  assert.match(presenter, /WrenFactRow/u);
  assert.match(presenter, /WrenNotice/u);
  assert.match(presenter, /warningPhaseLabel/u);
  assert.match(presenter, /violationLabel/u);
  assert.match(presenter, /Bounded request facts/u);
  assert.match(presenter, /Endpoint verification required/u);
  assert.match(presenter, /AuthorityAddressFacts/u);
  assert.match(presenter, /TokenAmountFacts/u);
  assert.match(presenter, /review\.request\.rpcUrls\.map/u);
  assert.match(presenter, /label="Explorer saved"/u);
  assert.match(presenter, /Currency decimals/u);
  assert.doesNotMatch(presenter, /MAX_VISIBLE_AUTHORITY_FACTS/u);
  assert.doesNotMatch(presenter, /shortFingerprint/u);
  assert.match(presenter, /valueRole="technical"/u);
  assert.match(presenter, /Cannot verify/u);
  assert.match(presenter, /wrenSpace\[4\]/u);
  assert.doesNotMatch(presenter, /\.map\(\(violation\) => violation\.code\)/u);
});

test("safety composition uses only configured-chain, local persistence, and live transport authority", () => {
  assert.match(composition, /transport\.reAdmitSafeMethod/u);
  assert.match(composition, /createSqliteWalletConnectSafePermissionStore/u);
  assert.match(composition, /createSqliteSessionGuardrailStore/u);
  assert.match(
    composition,
    /createSqliteWalletConnectSafeGuardrailRevocationStore/u,
  );
  assert.match(composition, /verifyAndSaveCustomChain/u);
  assert.doesNotMatch(composition, /fetch\(/u);
});

test("backgrounding rejects incomplete safety reviews instead of approving them", () => {
  assert.match(hook, /rejectAllSafeMethodReviews\(\)/u);
  assert.match(hook, /rejectAllGuardrailWarnings\(\)/u);
  assert.match(hook, /AppState\.currentState !== "active"/u);
  assert.match(hook, /setAccount\(\s*undefined,/u);
  assert.match(hook, /const currentSafetyReviews = useRef/u);
  assert.match(hook, /currentSafetyReviews\.current = Object\.freeze/u);
  assert.match(hook, /createWalletConnectReviewQueue/u);
});
