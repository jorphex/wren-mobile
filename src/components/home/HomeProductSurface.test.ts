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
  assert.match(home, /chain\.enabled && isSendSupportedChain\(chain\.id\)/u);
  assert.match(home, /selectedBackupVaultId \?\? pendingBackupVaultIds\[0\]/u);
  assert.match(home, /Back up another wallet/u);
  assert.match(home, /Another wallet’s recovery phrase backup/u);
  assert.match(home, /openSheet\(\s*"walletconnect"/u);
  const walletConnect = source(
    "src/components/home/HomeWalletConnectPresenter.tsx",
  );
  assert.match(walletConnect, /label="Connect another"/u);
  assert.match(
    home,
    /const walletConnectSigningAccountPresent =\s*activeAccount !== undefined && activeAccount\.type !== "watch"/u,
  );
  assert.match(
    home,
    /<HomeQuickActions[\s\S]*canConnect=\{walletConnectSigningAccountPresent\}/u,
  );
  assert.match(
    walletConnect,
    /message="Select a signing account to connect an app\."/u,
  );
  assert.match(walletConnect, /title="Signing account required"/u);
  assert.match(
    walletConnect,
    /disabled=\{controller\.busy \|\| !signingAccountPresent\}[\s\S]*label="Connect another"/u,
  );
  assert.match(home, /<HomeAssetSection/u);
  assert.match(assets, /<WrenListSection/u);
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
  assert.doesNotMatch(
    walletConnect,
    /label="Scope"|value="This account only"/u,
  );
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

test("Home uses flat account and network radio lists plus tactile compact filters", () => {
  const home = source("app/(tabs)/index.tsx");
  const selection = source("src/components/WrenSelection.tsx");
  const scopeChooser = source("src/components/assets/NetworkScopeChooser.tsx");
  const scopePresentation = source(
    "src/components/assets/networkScopePresentation.ts",
  );
  assert.match(home, /function HomeRadioRow/u);
  assert.match(home, /<WrenListRow/u);
  assert.match(home, /accessibilityRole="radio"/u);
  assert.match(home, /<NetworkScopeChooser/u);
  assert.match(scopeChooser, /<WrenListRow/u);
  assert.match(scopeChooser, /<NetworkMark/u);
  assert.match(selection, /accessibilityRole="radio"/u);
  assert.doesNotMatch(selection, /selectedRail/u);
  assert.match(selection, /\.\.\.wrenTactileBevels\.neutral/u);
  assert.match(selection, /selectionSurface: \{/u);
  assert.match(selection, /\.\.\.wrenSelectionInset/u);
  assert.match(selection, /useNativeDriver: true/u);
  assert.match(selection, /fontFamily: wrenFonts\.uiSemibold/u);
  assert.doesNotMatch(selection, /WrenIcon/u);
  assert.match(
    selection,
    /optionCompact:\s*\{[\s\S]*minHeight: wrenTargets\.action/u,
  );
  assert.doesNotMatch(selection, /hitSlop=/u);
  assert.doesNotMatch(home, />Selected</u);
  assert.match(home, /borderRadius: wrenRadii\.control/u);
  assert.doesNotMatch(home, /borderRadius: wrenRadii\.md/u);
  assert.doesNotMatch(
    home,
    /count=\{(?:allPortfolioPresentation\.count|walletAssetInventory\.length)\}/u,
  );
  assert.doesNotMatch(
    source("src/components/home/HomeAssetSection.tsx"),
    /assetCountLabel/u,
  );
  assert.doesNotMatch(
    source("src/components/home/HomeAllAssetSection.tsx"),
    /assetCountLabel/u,
  );
  assert.match(
    scopePresentation,
    /Show one network or combine all enabled networks/u,
  );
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
  assert.match(
    accountHeader,
    /<Text numberOfLines=\{1\} style=\{styles\.networkName\}/u,
  );
  assert.doesNotMatch(accountHeader, /hitSlop=\{4\}/u);
  assert.match(accountHeader, /hitSlop=\{8\}/u);
  assert.match(
    accountHeader,
    /iconAction: \{[\s\S]*height: 32,[\s\S]*width: 32/u,
  );
  assert.match(assetRow, /rowContent:[\s\S]*flexDirection: "row"/u);
  assert.match(assetRow, /contentColumn: \{ flex: 1, minWidth: 0 \}/u);
  assert.doesNotMatch(assetRow, /paddingLeft: ASSET_QUOTE_INDENT/u);
});

test("Home keeps the total stable and names all-network native units honestly to assistive technology", () => {
  const home = source("app/(tabs)/index.tsx");
  const balance = source("src/components/home/HomeBalanceSummary.tsx");
  assert.match(
    home,
    /allNetworkNativeEquivalent=\{walletAssetScope === "all"\}/u,
  );
  assert.doesNotMatch(balance, /adjustsFontSizeToFit/u);
  assert.doesNotMatch(balance, /minimumFontScale/u);
  assert.match(balance, /styles\.balanceRow/u);
  assert.match(balance, />Portfolio balance</u);
  assert.match(balance, /styles\.unitBadge/u);
  assert.doesNotMatch(balance, /<HomeBalanceHorizon/u);
  assert.match(balance, /\.\.\.wrenTextStyles\.balance/u);
  assert.doesNotMatch(balance, /numberOfLines/u);
  assert.match(balance, /not a sum of native units/u);
  assert.match(home, /`≈ \$\{nativeCurrencySymbol\} /u);
  assert.doesNotMatch(balance, /nativeEquivalentCue/u);
  assert.match(home, /allNetworkNativeEquivalentUnavailable/u);
  assert.match(
    home,
    /allPortfolioPresentation\.totalUsdMicros !== 0n[\s\S]*nativePriceEntry\?\.phase !== "priced"/u,
  );
});

test("Home pull to refresh settles after the active scope finishes", () => {
  const home = source("app/(tabs)/index.tsx");
  assert.match(
    home,
    /walletAssetScope === "all"\s*\? enabledAssetPortfolios\.phase === "loading"/u,
  );
  assert.match(
    home,
    /const loading = activePortfolioLoading \|\| activePriceLoading/u,
  );
  assert.match(home, /setWalletRefreshing\(false\)/u);
});

test("Home All networks uses enabled portfolio evidence without losing active scope", () => {
  const home = source("app/(tabs)/index.tsx");
  const allAssets = source("src/components/home/HomeAllAssetSection.tsx");
  assert.match(home, /type HomeAssetScope = NetworkScope/u);
  assert.match(
    home,
    /useEnabledAssetPortfolios\(\s*database,\s*walletAssetScope === "all"/u,
  );
  assert.match(home, /useEnabledAssetPortfolioPrices\(/u);
  assert.match(home, /setWalletAssetScope\("all"\)/u);
  assert.match(home, /selectActiveChain/u);
  assert.doesNotMatch(home, /selectHomeChain/u);
  assert.match(home, /walletAssetScope === "all"\s*\? "All networks"/u);
  assert.match(
    home,
    /chain\.id === walletAssetScope && chain\.enabled[\s\S]*setWalletAssetScope\("all"\)/u,
  );
  assert.doesNotMatch(
    home,
    /walletAssetScope !== next\.selected\.id[\s\S]*setWalletAssetScope\(next\.selected\.id\)/u,
  );
  assert.match(
    home,
    /routeFocused[\s\S]*chainSnapshot\.selected\.id === walletAssetScope[\s\S]*selectActiveChain\([\s\S]*walletAssetScope/u,
  );
  assert.match(home, /restoringWalletScope\.current/u);
  assert.match(
    home,
    /hasUnavailable \|\| hasUnpriced \? undefined : totalUsdMicros/u,
  );
  assert.match(allAssets, /showNetwork/u);
  assert.match(allAssets, /Some values are last known\./u);
  assert.match(home, /enabledAssetPortfolios\.stale/u);
  assert.match(allAssets, /Some values are last known\./u);
  assert.match(home, /enabledAssetPortfolioPrices\.stale === true/u);
  const selectedAssets = source("src/components/home/HomeAssetSection.tsx");
  assert.match(
    selectedAssets,
    /Refresh failed\. Last known values remain visible\./u,
  );
  assert.match(home, /assetPortfolio\.refreshFailed === true/u);
  assert.match(home, /useState<HomeAssetScope>\("all"\)/u);
  assert.match(home, /readWalletNetworkScopePreference\(AsyncStorage\)/u);
  assert.match(
    home,
    /writeWalletNetworkScopePreference\(AsyncStorage, scope\)/u,
  );
  assert.match(home, /const allNativeTotalText/u);
  assert.match(home, /balanceDisplayUnit === "fiat"/u);
  const accountHeader = source("src/components/home/HomeAccountHeader.tsx");
  assert.match(accountHeader, /Network scope, \$\{networkName\}/u);
  assert.match(accountHeader, /Choose which networks Wallet shows/u);
});

test("Home caps the preview at six complete rows and exposes one continuation row", () => {
  const home = source("app/(tabs)/index.tsx");
  const selectedAssets = source("src/components/home/HomeAssetSection.tsx");
  const allAssets = source("src/components/home/HomeAllAssetSection.tsx");

  assert.match(home, /const MAX_WALLET_ASSET_PREVIEW = 6/u);
  assert.match(
    home,
    /hasMore=\{\s*walletAssetInventory\.length > walletAssetPreview\.length\s*\}/u,
  );
  assert.match(home, /allPortfolioPresentation\.count >/u);
  assert.match(selectedAssets, /HomeAssetContinuation/u);
  assert.match(selectedAssets, /More assets\. View all/u);
  assert.match(selectedAssets, /View all ›/u);
  assert.match(allAssets, /<HomeAssetContinuation onPress=\{onOpenAll\} \/>/u);
  assert.doesNotMatch(selectedAssets, /accessory=\{/u);
  assert.doesNotMatch(allAssets, /accessory=\{/u);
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
  const home = source("app/(tabs)/index.tsx");
  const receive = source("app/receive/index.tsx");
  assert.match(receive, /createReceivePaymentUri/u);
  assert.match(receive, /createReceiveAddressUri/u);
  assert.match(
    receive,
    /candidate\.enabled && candidate\.id === receiveNetwork/u,
  );
  assert.match(receive, /Wren did not use a different network/u);
  assert.match(receive, /if \(!account\) return undefined/u);
  assert.match(
    receive,
    /if \(allNetworks\) return createReceiveAddressUri\(account\.address\)/u,
  );
  assert.match(receive, /if \(!chain\) return undefined/u);
  assert.match(
    receive,
    /amountState\.error \? undefined : amountState\.amount/u,
  );
  assert.doesNotMatch(receive, /title="QR code unavailable"/u);
  assert.match(
    receive,
    /accessibilityLabel=\{`Full address \$\{account\.address\}`\}/u,
  );
  assert.match(receive, /<WrenActionShelf/u);
  assert.match(receive, /title="Receive network"/u);
  assert.match(receive, /label="All enabled networks"/u);
  assert.match(receive, /\$\{networkName\} request · sender must use/u);
  assert.doesNotMatch(receive, /Only receive assets supported on/u);
  assert.match(
    home,
    /walletAssetScope !== "all" && chainSnapshot[\s\S]*params: \{ chainId: chainSnapshot\.selected\.id \}/u,
  );
});
