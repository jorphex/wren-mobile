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
    /const reviewRequest: NativeTransferPreflightRequest[\s\S]*expectedChainId: publicState.chain.id[\s\S]*await executeAndSubmitNativeTransfer/u,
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
  assert.match(route, /label="Review"/u);
  assert.match(route, /pathname: "\/activity\/\[operationId\]"/u);
  assert.match(route, /result\.operation\.operationId/u);
  assert.match(
    route,
    /router\.replace\(\{\s*pathname: "\/activity\/\[operationId\]"/u,
  );
  assert.doesNotMatch(route, /label="View Activity"|<SendOutcome/u);
  assert.doesNotMatch(route, /selectActiveChain/u);
  assert.match(
    route,
    /chosen asset without[\s\S]*captured = Object\.freeze\(\{ \.\.\.captured, chain: target \}\)/u,
  );
  assert.match(route, /<SendAssetChooser/u);
  assert.match(route, /onChooseAsset=\{/u);
  assert.match(route, /router\.setParams/u);
  assert.doesNotMatch(
    route,
    /chooseAsset[\s\S]*router\.replace\([\s\S]*pathname: "\/send"/u,
  );
  assert.doesNotMatch(route, /Home network|as Home/u);
});

test("Send delegates decision-critical evidence to the protected review", async () => {
  const [token, review] = await Promise.all([
    read("src/components/send/Erc20SendPresentation.tsx"),
    read(
      "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/AndroidNativeTransferSigningFlow.kt",
    ),
  ]);
  const route = await read("app/send/index.tsx");
  assert.doesNotMatch(route, /SendFinalCheck|Erc20FinalCheck/u);
  assert.match(route, /label="Review"/u);
  assert.match(route, /busyLabel="Preparing review…"/u);
  assert.match(review, /Review transfer/u);
  assert.match(review, /AndroidWrenSigningUi\.transferHero/u);
  assert.match(review, /"Network fee \(max\)"/u);
  assert.match(review, /"Total max debit"/u);
  assert.match(review, /"Balance after"/u);
  assert.match(review, /Show transaction details/u);
  assert.match(review, /AndroidWrenSigningUi\.disclosure/u);
  assert.match(review, /AndroidWrenSigningUi\.riskNotice/u);
  assert.doesNotMatch(review, /CheckBox|acknowledgmentBoxes/u);
  assert.doesNotMatch(
    review,
    /Draft only|Ready for native review|SendDraftReview|Fee and final check/u,
  );
  assert.match(token, /<WrenFormSection title="From">/u);
  assert.doesNotMatch(token, /Ready for native review|Token balance after/u);
  assert.doesNotMatch(token, /Native balance after maximum|Valid until/u);
  assert.match(
    token,
    /<Text accessibilityLiveRegion="polite" style=\{styles\.hint\}>[\s\S]*?Available: \{props\.availableAmount\}/u,
  );
  assert.match(route, /onOpenOperation\(result\.operation\.operationId\)/u);
  assert.match(route, /afterNativeSigning/u);
  assert.match(route, /<BroadcastingTransferScreen/u);
  assert.match(route, /signedSubmissionActive\.current = true/u);
  assert.match(
    route,
    /protectedReviewActive\.current \|\|\s+signedSubmissionActive\.current/u,
  );
  assert.match(route, /BackHandler\.addEventListener\("hardwareBackPress"/u);
  assert.match(route, /gestureEnabled: false/u);
  assert.match(route, /title: "Transfer cancelled"/u);
  assert.match(route, /title: "Network fee updated"/u);
  assert.match(route, /Waiting for \{networkName\} to accept/u);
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
  const route = await read("app/send/index.tsx");
  assert.match(route, /amount !== undefined[\s\S]*knownBalance !== undefined/u);
  assert.doesNotMatch(route, /amount\s*>\s*0n/u);
});

test("token composer groups sending authority, amount, recipient, and fee", async () => {
  const token = await read("src/components/send/Erc20SendPresentation.tsx");
  const recipient = token.indexOf('<WrenFormSection title="To">');
  const amount = token.indexOf('<WrenFormSection title="Amount">');
  const authority = token.indexOf('<WrenFormSection title="From">');
  assert.ok(authority >= 0 && authority < amount && amount < recipient);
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
  assert.match(token, /label="Max"/u);
  assert.match(token, /onPress=\{props\.onUseMax\}/u);
  assert.match(token, /amountRowLargeText/u);
  assert.match(token, /label="Address book"/u);
  const route = await read("app/send/index.tsx");
  assert.match(route, /formatBaseUnits\(knownBalance, definition\.decimals\)/u);
});

test("qualification Send owns fee editing without importing admitted seams", async () => {
  const [route, control, runtime] = await Promise.all([
    read("app/send/index.tsx"),
    read("src/components/send/Eip1559FeeControl.tsx"),
    read("src/application/eip1559FeeEditRuntime.native.ts"),
  ]);
  assert.doesNotMatch(
    route,
    /executeAdmitted(?:NativeTransfer|ContractCall|Erc20Transfer)FeeEdit/u,
  );
  assert.doesNotMatch(
    route,
    /executeAdmittedSweepCall|createAdmittedSweepRuntime/u,
  );
  assert.match(route, /useEip1559FeeControl/u);
  assert.match(route, /vault\.status\.qualificationBuild === true/u);
  assert.match(route, /vault\.status\.canEditEip1559Fees === true/u);
  assert.match(route, /<SendFeeControl/u);
  assert.doesNotMatch(route, /label=\{feeControl\.custom/u);
  assert.match(control, /nativeCurrencySymbol/u);
  assert.match(control, /hasAdditionalL1Fee/u);
  assert.doesNotMatch(control, /maximumGasCost\} ETH/u);
  assert.match(runtime, /request\.chain\.currency\.symbol/u);
  assert.match(runtime, /request\.reviewEvidence\.additionalFee/u);
});

test("iOS native transfer reviews keep one heading and pinned commit actions", async () => {
  const [native, token, revocation] = await Promise.all([
    read("modules/wren-vault/ios/IOSNativeTransferFlowController.swift"),
    read("modules/wren-vault/ios/IOSErc20Transfer.swift"),
    read("modules/wren-vault/ios/IOSEip7702Revocation.swift"),
  ]);
  assert.match(native, /navigation\.setNavigationBarHidden\(true/u);
  assert.match(
    native,
    /scroll\.bottomAnchor\.constraint\(equalTo: actions\.topAnchor/u,
  );
  assert.doesNotMatch(native, /warningAcknowledged = \[Bool\]/u);
  assert.doesNotMatch(native, /title = "Review transfer"/u);
  for (const source of [native, token, revocation]) {
    assert.match(source, /cornerRadius = 10/u);
    assert.match(source, /UIImpactFeedbackGenerator/u);
  }
});

test("token review reports the exact safe native failure stage instead of one generic fallback", async () => {
  const [route, android, ios] = await Promise.all([
    read("app/send/index.tsx"),
    read(
      "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/WrenVaultModule.kt",
    ),
    read("modules/wren-vault/ios/WrenVaultModule.swift"),
  ]);
  const tokenFailure = route.slice(
    route.indexOf("function erc20Failure"),
    route.indexOf("export default function SendScreen"),
  );
  for (const code of [
    "E_ERC20_TRANSFER_REQUEST",
    "E_ERC20_TRANSFER_AUTHORITY",
    "E_ERC20_TRANSFER_ANALYSIS",
  ]) {
    assert.match(route, new RegExp(code, "u"));
    assert.match(android, new RegExp(code, "u"));
    assert.match(ios, new RegExp(code, "u"));
  }
  assert.match(route, /Finish the open secure action, then try again\./u);
  assert.match(
    route,
    /The selected account or network changed\. Review again\./u,
  );
  assert.match(route, /Prepared transfer data changed\. Review again\./u);
  assert.match(
    tokenFailure,
    /The prepared transfer did not match final checks\. Review again\./u,
  );
  assert.match(
    tokenFailure,
    /namedErrorCode\(error, "Erc20TransferExecutionError"\)/u,
  );
  assert.match(
    tokenFailure,
    /namedErrorCode\(error, "ContractCallPreflightAuthorityError"\)/u,
  );
  assert.match(
    tokenFailure,
    /namedErrorCode\(error, "Erc20TransferPreflightError"\)/u,
  );
  assert.match(
    tokenFailure,
    /namedErrorCode\(error, "Erc20TransferSigningError"\)/u,
  );
  assert.match(tokenFailure, /namedErrorCode\(error, "RpcAdapterError"\)/u);
  assert.match(
    tokenFailure,
    /namedErrorCode\(error, "NativeTransferSubmissionError"\)/u,
  );
  assert.match(tokenFailure, /executionCode === "storage-failed"/u);
  assert.match(tokenFailure, /Nothing was signed or sent/u);
  assert.doesNotMatch(tokenFailure, /Restart Wren/u);
  assert.doesNotMatch(
    tokenFailure,
    /Could not prepare this transfer\. Try again\./u,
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
