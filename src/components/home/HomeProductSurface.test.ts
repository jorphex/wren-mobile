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

test("Home account and network choices use the shared verified radio control", () => {
  const home = source("app/(tabs)/index.tsx");
  const selection = source("src/components/WrenSelection.tsx");
  assert.match(home, /function HomeRadioRow/u);
  assert.match(home, /<WrenSelectionOption/u);
  assert.match(selection, /accessibilityRole="radio"/u);
  assert.match(selection, /name="verified"/u);
  assert.doesNotMatch(home, />Selected</u);
  assert.match(home, /borderRadius: wrenRadii\.control/u);
  assert.doesNotMatch(home, /borderRadius: wrenRadii\.md/u);
  assert.match(home, /Connected apps keep their approved network access\./u);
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

test("Home pull to refresh settles after the active scope finishes", () => {
  const home = source("app/(tabs)/index.tsx");
  assert.match(
    home,
    /homeAssetScope === "all"\s*\? enabledAssetPortfolios\.phase === "loading"/u,
  );
  assert.match(
    home,
    /const loading = activePortfolioLoading \|\| activePriceLoading/u,
  );
  assert.match(home, /setWalletRefreshing\(false\)/u);
});

test("Home All networks uses enabled portfolio evidence without changing Home", () => {
  const home = source("app/(tabs)/index.tsx");
  const allAssets = source("src/components/home/HomeAllAssetSection.tsx");
  const allBalance = source("src/components/home/HomeAllBalanceSummary.tsx");
  assert.match(home, /type HomeAssetScope = "home" \| "all"/u);
  assert.match(
    home,
    /useEnabledAssetPortfolios\(\s*database,\s*homeAssetScope === "all"/u,
  );
  assert.match(home, /useEnabledAssetPortfolioPrices\(/u);
  assert.match(home, /setHomeAssetScope\("all"\)/u);
  assert.match(home, /setHomeAssetScope\("home"\)/u);
  assert.doesNotMatch(home, /selectHomeChain/u);
  assert.match(home, /homeAssetScope === "all"\s*\? "All networks"/u);
  assert.match(
    home,
    /hasUnavailable \|\| hasUnpriced \? undefined : totalUsdMicros/u,
  );
  assert.match(allAssets, /showNetwork/u);
  assert.match(
    allAssets,
    /Some balances are last known\. Refresh did not cover them\./u,
  );
  assert.match(home, /enabledAssetPortfolios\.stale/u);
  assert.match(allAssets, /Showing last known prices\. Refresh failed\./u);
  assert.match(home, /enabledAssetPortfolioPrices\.stale === true/u);
  assert.match(allBalance, /Native units vary by network/u);
  const selectedAssets = source("src/components/home/HomeAssetSection.tsx");
  assert.match(selectedAssets, /Showing last known data\. Refresh failed\./u);
  assert.match(home, /assetPortfolio\.refreshFailed === true/u);
  assert.doesNotMatch(allBalance, /onToggleUnit/u);
  const accountHeader = source("src/components/home/HomeAccountHeader.tsx");
  assert.match(accountHeader, /Network scope, \$\{networkName\}/u);
  assert.match(accountHeader, /Choose which networks Wallet shows/u);
});

test("Home closes and recovers WalletConnect pairing from its lifecycle", () => {
  const home = source("app/(tabs)/index.tsx");
  assert.match(
    home,
    /const cancelWalletConnectPairing = walletConnect\.cancelPairing/u,
  );
  assert.match(home, /cancelWalletConnectPairing\(\)/u);
  assert.match(home, /const pairingModeFromLifecycle/u);
  assert.match(home, /milestone === "awaiting-proposal"/u);
  assert.doesNotMatch(
    home.slice(
      home.indexOf("const pairingModeFromLifecycle"),
      home.indexOf("const approveProposal"),
    ),
    /milestone === "proposal-timeout"|milestone === "failed"/u,
  );
  assert.doesNotMatch(home, /useFocusEffect\([\s\S]*?walletConnect\]\)/u);
  assert.match(home, /pairingMode=\{pairingModeFromLifecycle\}/u);
});

test("Receive preserves exact account and requested-network authority", () => {
  const receive = source("app/receive/index.tsx");
  assert.match(receive, /createReceivePaymentUri/u);
  assert.match(
    receive,
    /candidate\.enabled && candidate\.id === requestedChain/u,
  );
  assert.match(receive, /Wren did not use a different network/u);
  assert.match(receive, /!account \|\| !chain \|\| amountState\.error/u);
  assert.match(
    receive,
    /accessibilityLabel=\{`Full address \$\{account\.address\}`\}/u,
  );
  assert.match(receive, /<WrenActionShelf/u);
});
