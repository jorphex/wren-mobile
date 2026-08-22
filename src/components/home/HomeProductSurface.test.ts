import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = (path: string) => readFileSync(path, "utf8");

test("Home delegates its visual hierarchy to shared native wallet components", () => {
  const home = source("app/(tabs)/index.tsx");
  const assets = source("src/components/home/HomeAssetSection.tsx");
  assert.match(home, /<WrenScreen/u);
  assert.match(home, /<HomeAccountHeader/u);
  assert.match(home, /<HomeBalanceSummary/u);
  assert.match(home, /<HomeQuickActions/u);
  assert.match(home, /<HomeAssetSection/u);
  assert.match(assets, /<WrenLedgerSection/u);
  assert.match(assets, /<AssetBalanceRow/u);
  assert.doesNotMatch(home, /function WalletAssetPreviewRow/u);
});

test("connected-app and local-token decisions use Wren review overlays", () => {
  const home = source("app/(tabs)/index.tsx");
  const walletConnect = source(
    "src/components/home/HomeWalletConnectPresenter.tsx",
  );
  const token = source("app/assets/[contractAddress].tsx");
  assert.match(home, /<WrenReviewOverlay/u);
  assert.match(home, /Every WalletConnect session for this account will end/u);
  assert.match(walletConnect, /confirmDisabled=\{!canApprove\}/u);
  assert.match(
    walletConnect,
    /if \(canApprove && proposal && proposalAuthority\.account\)/u,
  );
  assert.match(
    walletConnect,
    /onApproveProposal\(proposal\.id, \{[\s\S]*accountId: proposalAuthority\.account\.id,[\s\S]*revision: proposalAuthority\.revision/u,
  );
  assert.match(walletConnect, /label="Account"/u);
  assert.match(walletConnect, /label="Full address"/u);
  assert.match(walletConnect, /value="This account only"/u);
  assert.match(
    home,
    /<WrenReviewOverlay[\s\S]*Switch to \$\{chainSwitchRequest\.chainName\}/u,
  );
  assert.match(
    home,
    /This changes Wren’s active network everywhere, including the wallet view and connected-app requests\./u,
  );
  assert.match(home, /onCancel=\{\(\) => resolveChainSwitch\(false\)\}/u);
  assert.match(home, /onConfirm=\{\(\) => resolveChainSwitch\(true\)\}/u);
  assert.match(token, /<WrenReviewOverlay/u);
  assert.match(token, /does not move or change on-chain assets/u);
  assert.match(token, /AppState\.addEventListener\("change"/u);
  assert.doesNotMatch(home, /Alert\.alert|\bAlert\b/u);
  assert.doesNotMatch(token, /Alert\.alert|\bAlert\b/u);
});

test("Home account and network choices keep compact visual rows with radio semantics", () => {
  const home = source("app/(tabs)/index.tsx");
  assert.match(home, /function HomeRadioRow/u);
  assert.match(home, /accessibilityRole="radio"/u);
  assert.match(home, /accessibilityState=\{\{ busy, checked, disabled \}\}/u);
  assert.match(home, /borderRadius: wrenRadii\.control/u);
  assert.doesNotMatch(home, /borderRadius: wrenRadii\.md/u);
});

test("Home authority and asset rows retain readable technical captions", () => {
  const accountHeader = source("src/components/home/HomeAccountHeader.tsx");
  const assetRow = source("src/components/assets/AssetBalanceRow.tsx");
  assert.match(accountHeader, /address: \{\s*\.\.\.wrenTextStyles\.mono/u);
  for (const style of [
    "network",
    "unverified",
    "amountSymbol",
    "detail",
    "quoteText",
    "quoteChange",
    "positionValue",
  ]) {
    assert.match(
      assetRow,
      new RegExp(
        `${style}: \\{\\s*\\.\\.\\.wrenTextStyles\\.(?:caption|mono)`,
        "u",
      ),
    );
  }
});

test("Home pull to refresh settles after cached portfolio work finishes", () => {
  const home = source("app/(tabs)/index.tsx");
  assert.match(
    home,
    /const assetPortfolioRefreshing =\s*assetPortfolio\.phase === "ready" && assetPortfolio\.refreshing/u,
  );
  assert.match(
    home,
    /const loading =\s*assetPortfolio\.phase === "loading" \|\|\s*assetPortfolioRefreshing \|\|\s*assetPortfolioPrices\.phase === "loading"/u,
  );
  assert.match(home, /setWalletRefreshing\(false\)/u);
});

test("Receive preserves exact account and requested-network authority", () => {
  const receive = source("app/receive/index.tsx");
  assert.match(receive, /createReceivePaymentUri/u);
  assert.match(
    receive,
    /candidate\.enabled && candidate\.id === requestedChain/u,
  );
  assert.match(receive, /Wren did not substitute a different network/u);
  assert.match(receive, /!account \|\| !chain \|\| amountState\.error/u);
  assert.match(receive, /<WrenFactRow[\s\S]*label="Full address"/u);
  assert.match(receive, /<WrenActionShelf/u);
});
