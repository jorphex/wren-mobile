import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const read = (path: string) => readFile(path, "utf8");

test("Send uses one shared route scroll owner and one protected review", async () => {
  const route = await read("app/send/index.tsx");
  assert.match(route, /<WrenScreen[\s\S]*actionShelf=/u);
  assert.match(route, /const actionShelf = \(/u);
  assert.match(route, /actionShelf=\{actionShelf\}/u);
  assert.match(route, /<WrenActionShelf>/u);
  assert.doesNotMatch(
    route,
    /<ScrollView|function SendCanvas|function Header/u,
  );
  assert.match(
    route,
    /const reviewRequest: NativeSendReviewRequest[\s\S]*await executeAndSubmitNativeTransfer/u,
  );
  assert.doesNotMatch(
    route,
    /buildNativeSendReview|buildNativeTransferPreflight|SendFinalCheck|stage === "evidence"/u,
  );
  assert.doesNotMatch(route, /amountBaseUnits\s*>\s*0n/u);
  assert.match(
    route,
    /NATIVE_TRANSFER_PREFLIGHT_VALIDATION\.InsufficientBalance/u,
  );
  assert.match(route, /title: "Network fee required"/u);
  assert.doesNotMatch(
    route,
    /stage === "review"|label="Check fee"|label="Review transfer"/u,
  );
  assert.match(route, /label="Review and send"/u);
  assert.match(route, /pathname: "\/activity\/\[operationId\]"/u);
  assert.match(route, /result\.operation\.operationId/u);
  assert.match(
    route,
    /router\.replace\(\{\s*pathname: "\/activity\/\[operationId\]"/u,
  );
  assert.doesNotMatch(route, /label="View Activity"|<SendOutcome/u);
  assert.match(route, /selectActiveChain/u);
  assert.match(route, /<SendAssetChooser/u);
  assert.match(route, /onChooseAsset=\{/u);
  assert.doesNotMatch(route, /Home network|as Home/u);
});

test("Send delegates decision-critical evidence to the protected review", async () => {
  const [token, review] = await Promise.all([
    read("src/components/send/Erc20SendPresentation.tsx"),
    read("src/components/send/SendReview.tsx"),
  ]);
  const route = await read("app/send/index.tsx");
  assert.doesNotMatch(route, /SendFinalCheck|Erc20FinalCheck/u);
  assert.match(route, /label="Review and send"/u);
  assert.match(route, /busyLabel="Opening secure review…"/u);
  assert.match(review, /WrenLedgerSection title="Transfer"/u);
  assert.match(review, /title="Fee expired"/u);
  assert.match(review, /case "zero-value"/u);
  assert.match(review, /risk !== "zero-value"[\s\S]*risk !== "self-transfer"/u);
  assert.doesNotMatch(
    review,
    /Draft only|Ready for native review|SendDraftReview|Fee and final check/u,
  );
  assert.doesNotMatch(review, /Maximum total|Balance after maximum|Nonce/u);
  assert.match(token, /Review token transfer/u);
  assert.match(token, /<WrenLedgerSection title="Transfer">/u);
  assert.doesNotMatch(token, /Ready for native review|Token balance after/u);
  assert.doesNotMatch(token, /Native balance after maximum|Valid until/u);
  assert.match(
    token,
    /<Text accessibilityLiveRegion="polite" style=\{styles\.hint\}>[\s\S]*?Available: \{props\.availableAmount\}/u,
  );
  assert.match(route, /onOpenOperation\(result\.operation\.operationId\)/u);
  assert.doesNotMatch(route, /setOutcome\(|setExecutionOutcome\(/u);
});

test("recipient feedback reserves space and zero-value native sends remain valid", async () => {
  const [composer, token] = await Promise.all([
    read("src/components/send/SendComposer.tsx"),
    read("src/components/send/Erc20SendPresentation.tsx"),
  ]);
  for (const source of [composer, token]) {
    assert.match(source, /recipientStatusSlot/u);
    assert.match(source, /minHeight: 48/u);
  }
  assert.doesNotMatch(composer, /Amount must be greater than zero/u);
  assert.doesNotMatch(composer, /Review before anything is signed or sent/u);
});

test("token composer puts recipient and amount before concise sending authority", async () => {
  const token = await read("src/components/send/Erc20SendPresentation.tsx");
  const recipient = token.indexOf('<ComposerSection title="Recipient">');
  const amount = token.indexOf('<ComposerSection title="Amount">');
  const authority = token.indexOf('<ComposerSection title="Sending with">');
  assert.ok(recipient >= 0 && recipient < amount && amount < authority);
  assert.doesNotMatch(
    token,
    /Only the qualification build can open the native token review/u,
  );
  assert.match(token, /recipientActions: \{ flexDirection: "row"/u);
  assert.doesNotMatch(token, /recipientActionsLargeText/u);
  assert.match(token, /compactAddress\(props\.signer\.address\)/u);
  assert.match(token, /Keyboard\.addListener\("keyboardDidHide"/u);
  assert.match(token, /selection=\{recipientSelection\}/u);
  assert.match(token, /style=\{styles\.authorityAddress\}/u);
  assert.match(token, /onPress=\{props\.onChooseAsset\}/u);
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

test("recipient scanner remains vertically reachable on short and large-text screens", async () => {
  const composer = await read("src/components/send/SendComposer.tsx");
  const scanner = composer.slice(
    composer.indexOf("export function SendAddressScanner"),
  );
  assert.match(scanner, /title="Scan recipient address"/u);
  assert.doesNotMatch(scanner, /scroll=\{false\}/u);
});
