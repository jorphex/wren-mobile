import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const source = async (path) =>
  readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("Wallet, Activity, and Control are real Expo Router tabs", async () => {
  const [
    layout,
    wallet,
    activity,
    control,
    accountLabels,
    accountHeader,
    balanceSummary,
    quickActions,
    homeAssets,
    assetRow,
  ] = await Promise.all([
    source("app/(tabs)/_layout.tsx"),
    source("app/(tabs)/index.tsx"),
    source("app/(tabs)/activity.tsx"),
    source("app/(tabs)/control.tsx"),
    source("src/application/accountLabels.ts"),
    source("src/components/home/HomeAccountHeader.tsx"),
    source("src/components/home/HomeBalanceSummary.tsx"),
    source("src/components/home/HomeQuickActions.tsx"),
    source("src/components/home/HomeAssetSection.tsx"),
    source("src/components/assets/AssetBalanceRow.tsx"),
  ]);

  assert.match(layout, /import \{ Tabs \} from "expo-router"/u);
  for (const name of ["index", "activity", "control"]) {
    assert.match(layout, new RegExp(`name="${name}"`, "u"));
  }
  assert.doesNotMatch(
    wallet,
    /homeSection|setHomeSection|activeSheet === "control"/u,
  );
  assert.match(wallet, /navigateOnce\("\/assets"\)/u);
  assert.match(wallet, /useAssetPortfolio\(database\)/u);
  assert.match(wallet, /useAssetPortfolioPrices/u);
  assert.doesNotMatch(wallet, /useNativeBalance|useNativeAssetPrice/u);
  assert.match(
    wallet,
    /useAssetPortfolioPrices\(\s*database,\s*visiblePortfolio/u,
  );
  assert.doesNotMatch(wallet, /MAX_QUOTED_CUSTOM_TOKENS/u);
  assert.match(wallet, /MAX_WALLET_ASSET_PREVIEW = 6/u);
  assert.match(
    wallet,
    /\[nativeItem, \.\.\.tokenItems\]\.sort\(compareHomeWalletAssets\)/u,
  );
  assert.match(
    wallet,
    /const tokenItems:[\s\S]*visibleTokens[\s\S]*privacy\.hiddenAssetIds/u,
  );
  assert.match(wallet, /visibleTokens[\s\S]*\.filter/u);
  assert.match(
    wallet,
    /walletAssetInventory\.slice\(\s*0,\s*MAX_WALLET_ASSET_PREVIEW/u,
  );
  assert.match(homeAssets, /left\.totalUsdMicros \?\? 0n/u);
  assert.match(homeAssets, /normalizedLeft/u);
  assert.match(homeAssets, /left\.assetId\.localeCompare\(right\.assetId\)/u);
  assert.doesNotMatch(wallet, /walletAssetOverflow|Assets · \+/u);
  assert.doesNotMatch(homeAssets, /assetCountLabel|\{count\} assets?/u);
  assert.match(homeAssets, /More assets/u);
  assert.match(homeAssets, /View all<\/Text>/u);
  assert.doesNotMatch(homeAssets, /accessory=\{/u);
  assert.match(homeAssets, /if \(!presentation\) \{/u);
  assert.match(wallet, /balance\.snapshot\.baseUnits === 0n\) continue/u);
  assert.doesNotMatch(wallet, /sortedVisibleTokens/u);
  assert.match(wallet, /<RefreshControl/u);
  assert.match(wallet, /onRefresh=\{onWalletRefresh\}/u);
  assert.doesNotMatch(wallet, /accessibilityLabel="Refresh balance"/u);
  assert.doesNotMatch(wallet, /priceDisclosure|>DefiLlama</u);
  assert.match(wallet, /Clipboard\.setStringAsync\(displayAccount\.address\)/u);
  assert.match(accountHeader, /addressCopied \? "check" : "copy"/u);
  assert.match(wallet, /imageStyle=\{styles\.emptyArtworkShift\}/u);
  assert.match(wallet, /<WrenScreen/u);
  assert.match(wallet, /<HomeAccountHeader/u);
  assert.match(wallet, /<HomeAssetSection/u);
  assert.match(homeAssets, /<AssetBalanceRow/u);
  assert.match(assetRow, /accessibilityLabel=\{accessibilityLabel\}/u);
  assert.match(assetRow, /account balance and holding value hidden/u);
  assert.match(homeAssets, /Price unavailable/u);
  assert.match(wallet, /translateX: 10/u);
  assert.match(wallet, /hero=\{[\s\S]*displayAccount \? \(/u);
  assert.match(wallet, /networkPresentationName/u);
  assert.match(wallet, /onEarn=\{\(\) => navigateOnce\("\/earn"\)\}/u);
  assert.match(control, /showChevron/u);
  assert.match(wallet, /useAccountRegistry\(database\)/u);
  assert.match(wallet, /accountRegistry\.snapshot\.selected/u);
  assert.match(wallet, /selectCurrentAccount/u);
  assert.doesNotMatch(wallet, /accounts\[0\]|secretAccounts\[0\]/u);
  assert.match(wallet, /accountSheetLabels\[account\.id\]/u);
  assert.match(accountLabels, /totals\[kind\] > 1/u);
  assert.doesNotMatch(wallet, /totalBalanceHeadingSpacer/u);
  assert.match(balanceSummary, />Portfolio balance<\/Text>/u);
  assert.match(balanceSummary, /styles\.unitBadge/u);
  assert.doesNotMatch(wallet, /totalBalanceVisibilityButton/u);
  assert.match(balanceSummary, /minHeight: 48/u);
  assert.match(balanceSummary, /selectable=\{balancesVisible\}/u);
  assert.match(balanceSummary, /minWidth: 0/u);
  assert.match(balanceSummary, /\.\.\.wrenTextStyles\.balance/u);
  assert.doesNotMatch(wallet, /marginTop: -16/u);
  assert.match(quickActions, /rootLargeText: \{ flexWrap: "wrap" \}/u);
  assert.match(quickActions, /minHeight: 54/u);
  assert.match(quickActions, /name=\{icon\}[\s\S]*?size=\{19\}/u);
  assert.match(
    accountHeader,
    /name: \{[\s\S]*?\.\.\.wrenTextStyles\.body[\s\S]*?fontFamily: wrenFonts\.uiSemibold/u,
  );
  assert.match(
    accountHeader,
    /network: \{[\s\S]*?minHeight: 40[\s\S]*?paddingHorizontal: wrenSpace\[2\]/u,
  );
  assert.match(accountHeader, /hitSlop=\{6\}/u);
  assert.match(accountHeader, /wrenTactileBevels\.neutral/u);
  assert.doesNotMatch(accountHeader, /LinearGradient/u);
  assert.match(assetRow, /positionValue:[\s\S]*?color: wrenColors\.textMuted/u);
  assert.match(layout, /useSafeAreaInsets/u);
  assert.match(
    layout,
    /const tabLabelLineHeight = Math\.ceil\(16 \* Math\.max\(fontScale, 1\)\)/u,
  );
  assert.match(
    layout,
    /const tabBarHeight = tabBarContentHeight \+ insets\.bottom/u,
  );
  assert.match(layout, /paddingBottom: insets\.bottom \+ 4/u);
  assert.match(wallet, /walletConnect\.busy/u);
  assert.match(activity, /useActivityTimeline/u);
  assert.match(control, /navigateOnce\("\/accounts"\)/u);
  assert.match(control, /sheet: "connections"/u);
});

test("account selection, account types, and watch admission stay distinct", async () => {
  const [wallet, accounts, addAccount, addWatch, control] = await Promise.all([
    source("app/(tabs)/index.tsx"),
    source("app/accounts/index.tsx"),
    source("app/accounts/add.tsx"),
    source("app/accounts/add-watch.tsx"),
    source("app/(tabs)/control.tsx"),
  ]);
  const selector = wallet.slice(
    wallet.indexOf('activeSheet === "accounts" ? ('),
    wallet.indexOf('activeSheet === "network"'),
  );

  assert.doesNotMatch(selector, /Choose the account used|Add an account/u);
  assert.doesNotMatch(selector, /saveWatchOnlyAccount|EVM address/u);
  assert.doesNotMatch(accounts, /saveWatchOnlyAccount|WrenInput|EVM address/u);
  assert.match(accounts, /navigateOnce\("\/accounts\/add"\)/u);
  assert.match(addAccount, /createSeedAccount/u);
  assert.match(addAccount, /importMnemonicAccount/u);
  assert.match(addAccount, /importPrivateKeyAccount/u);
  assert.match(addAccount, /navigateOnce\("\/accounts\/add-watch"\)/u);
  assert.match(addAccount, /vault\.status\.canStoreSecrets/u);
  assert.match(
    addAccount,
    /activeFlow !== undefined \|\|\s*!localSecretsAvailable \|\|\s*Boolean\(recoverableVaultId\)/u,
  );
  assert.match(addAccount, /Watch address remains available/u);
  assert.match(addAccount, /Could not check secure storage/u);
  assert.match(addAccount, /onPress=\{vault\.refresh\}/u);
  assert.match(addWatch, /admitWatchOnlyAccount/u);
  assert.doesNotMatch(addWatch, /saveWatchOnlyAccount/u);
  assert.match(addWatch, /: "Add watch account"/u);
  assert.match(addWatch, /Track an EVM address without signing/u);
  assert.match(wallet, /navigateOnce\("\/accounts"\)/u);
  assert.match(control, /navigateOnce\("\/accounts"\)/u);
});

test("account removal and pending vault recovery remain distinct", async () => {
  const [accounts, account, vault] = await Promise.all([
    source("app/accounts/index.tsx"),
    source("app/accounts/[id].tsx"),
    source("app/vaults/[vaultId].tsx"),
  ]);

  assert.match(accounts, /useWrenFocusEffect/u);
  assert.match(accounts, /listPendingVaultDeletions/u);
  assert.match(accounts, /Account removal paused/u);
  assert.match(accounts, /These accounts are disabled until removal finishes/u);
  assert.match(account, /Remove \$\{detail\?\.label \|\| "this account"\}\?/u);
  assert.match(account, /does not delete the vault/u);
  assert.match(account, /If the account is still listed, try again/u);
  assert.match(vault, /title="Delete vault"/u);
  assert.match(vault, /deleteManagedVault/u);
  assert.match(
    vault,
    /label=\{pending \? "Retry deletion" : "Review deletion"\}/u,
  );
  assert.match(vault, /Secure deletion is unavailable on this device/u);
  assert.match(vault, /Try the secure-storage check again/u);
  assert.match(vault, /onPress=\{vaultLifecycle\.refresh\}/u);
});

test("passive product routes do not import signing or submission authority", async () => {
  const paths = [
    "app/assets/index.tsx",
    "app/assets/add.tsx",
    "app/assets/manage.tsx",
    "app/assets/[contractAddress].tsx",
    "app/earn/index.tsx",
    "app/earn/[id].tsx",
  ];
  const forbidden =
    /adapters\/nativeVault|nativeTransferExecution|contractCallExecution|nativeTransferSubmission|contractCallSubmission|rawTransactionSubmission|eth_sendRawTransaction|eth_sendTransaction/u;

  for (const path of paths) {
    assert.doesNotMatch(await source(path), forbidden, path);
  }
});

test("Activity recovery uses durable exact-byte submission authority", async () => {
  const [activity, detail, timeline] = await Promise.all([
    source("app/(tabs)/activity.tsx"),
    source("app/activity/[operationId].tsx"),
    source("src/components/activity/ActivityTimelineList.tsx"),
  ]);

  assert.match(detail, /submitProductionSignedTransaction/u);
  assert.match(detail, /reconcileProductionUncertainTransaction/u);
  assert.match(detail, /retryProductionUncertainTransaction/u);
  assert.match(detail, /Retry this transaction\?/u);
  assert.match(detail, /without signing again/u);
  assert.match(detail, /onSubmitSigned=\{/u);
  assert.match(detail, /onCheckStatus=\{/u);
  assert.match(detail, /onRequestRetry=\{/u);
  assert.doesNotMatch(activity, /submitProductionSignedTransaction/u);
  assert.doesNotMatch(timeline, /Retry same signed transaction/u);
  assert.doesNotMatch(detail, /executeAndSubmitNativeTransfer/u);
  assert.doesNotMatch(detail, /executeAndSubmitContractCall/u);
});

test("management routes use the shared Wren screen language", async () => {
  const paths = [
    "app/contacts/index.tsx",
    "app/contacts/add.tsx",
    "app/contacts/[id].tsx",
    "app/networks/index.tsx",
    "app/networks/add.tsx",
  ];
  for (const path of paths) {
    assert.match(await source(path), /WrenScreen/u, path);
  }
});

test("Contacts keeps one fixed add action and compact archive actions", async () => {
  const contacts = await source("app/contacts/index.tsx");
  const start = contacts.indexOf("contacts.length === 0");
  const emptyBranch = contacts.slice(start, contacts.indexOf(") : (", start));
  assert.match(contacts, /actionShelf=\{[\s\S]*label="Add contact"/u);
  assert.match(
    emptyBranch,
    /accessibilityLabel="Import Wren contacts"[\s\S]*label="Import"[\s\S]*variant="secondary"/u,
  );
  assert.match(emptyBranch, /label="Export"/u);
});

test("Home keeps WalletConnect pairing, review, and session management distinct", async () => {
  const wallet = await source("app/(tabs)/index.tsx");
  const presenter = await source(
    "src/components/home/HomeWalletConnectPresenter.tsx",
  );
  const homeWalletConnect = `${wallet}\n${presenter}`;
  const walletConnect = await source("src/application/useWalletConnect.ts");
  const walletConnectProvider = await source(
    "src/components/walletConnect/WalletConnectProvider.tsx",
  );

  assert.match(wallet, /<HomeWalletConnectPresenter/u);
  assert.match(presenter, /activeSurface === "connections" \? \(/u);
  assert.match(presenter, /activeSurface === "walletconnect" \? \(/u);
  assert.match(wallet, /setActiveSheet\("connections"\)/u);
  assert.match(wallet, /AppState\.addEventListener\("change"/u);
  assert.match(wallet, /setPairingUri\(""\)/u);
  assert.match(wallet, /Disconnect all apps\?/u);
  assert.match(
    wallet,
    /Connection request from \$\{proposalPresentation\?\.label \?\? "Unknown app"\}/u,
  );
  assert.match(wallet, /Switching accounts disconnects/u);
  assert.match(presenter, /label="Origin"/u);
  assert.match(presenter, /Not granted/u);
  assert.match(presenter, /presentWalletConnectMethods/u);
  assert.match(presenter, /networkPresentationName/u);
  assert.match(presenter, /controller\.state\.sessionViews\.map/u);
  assert.match(wallet, /const confirmDisconnectSession/u);
  assert.match(wallet, /await disconnectSession\(id\)/u);
  assert.match(wallet, /All apps disconnected/u);
  assert.match(wallet, /proposalAuthority=\{walletConnectAuthority\}/u);
  assert.match(presenter, /proposal\.grantable\?\.methods \?\? \[\]/u);
  assert.match(walletConnectProvider, /supportedSessionMethods/u);
  assert.match(presenter, /<WrenSheet/u);
  assert.match(presenter, /<WrenReviewOverlay/u);
  assert.match(presenter, /proposal\.verification === "UNKNOWN"/u);
  assert.match(
    presenter,
    /formatWalletConnectSessionExpiry\(proposal\.expiresAt\)/u,
  );
  assert.match(
    presenter,
    /dismissDisabled=\{controller\.busy && !pairingCanBeCancelled\}/u,
  );
  assert.doesNotMatch(homeWalletConnect, /styles\.sheetHandle/u);
  assert.match(presenter, /onCancel=\{onClose\}/u);
  assert.match(
    presenter,
    /onPaired=\{\(\) => onSetPairingMode\("waiting"\)\}/u,
  );
  assert.match(
    presenter,
    /title=\{recoverable \? "No request received" : "Waiting for request"\}/u,
  );
  assert.match(presenter, /label="Scan again"/u);
  assert.match(presenter, /label="Paste URI"/u);
  assert.match(walletConnect, /restoreCurrentAccount/u);
  assert.match(
    walletConnect,
    /restoreCurrentAccount[\s\S]*client\.setAccount\(\s*account,[\s\S]*signingHandler[\s\S]*stableSupportedChains,[\s\S]*walletCallHandler\.current,[\s\S]*transactionHandler\.current,[\s\S]*chainHandler\.current,[\s\S]*activityRecorder\.current/u,
  );
  assert.match(walletConnect, /createNativeSigningHandler/u);
  assert.match(walletConnect, /canSignEip712V4/u);
  assert.match(
    walletConnect,
    /createProductionWalletConnectTransactionHandler/u,
  );
  assert.match(walletConnect, /createProductionWalletConnectChainHandler/u);
});

test("Assets and Earn account management return through bounded Home routes", async () => {
  const wallet = await source("app/(tabs)/index.tsx");

  assert.match(
    wallet,
    /sheet === "accounts"[\s\S]*origin === "assets"[\s\S]*origin === "earn"/u,
  );
  assert.match(wallet, /router\.canGoBack\(\)[\s\S]*router\.back\(\)/u);
  assert.match(
    wallet,
    /router\.replace\(origin === "assets" \? "\/assets" : "\/earn"\)/u,
  );
  assert.doesNotMatch(wallet, /router\.replace\(origin\)/u);
});

test("pushed routes keep one compact back target beside the route title", async () => {
  const screen = await source("src/components/WrenScreen.tsx");

  assert.match(screen, /name="chevron-left"/u);
  assert.doesNotMatch(screen, /backChevron/u);
  assert.match(screen, /back:[\s\S]*minHeight: wrenTargets\.action/u);
});

test("shared route motion stays native and respects Reduce Motion", async () => {
  const [background, design, assets, sendRoute, sendComposer, sheet] =
    await Promise.all([
      source("src/components/WrenBackground.tsx"),
      source("src/design/wren.ts"),
      source("app/assets/index.tsx"),
      source("app/send/index.tsx"),
      source("src/components/send/SendComposer.tsx"),
      source("src/components/WrenSheet.tsx"),
    ]);

  assert.match(design, /AccessibilityInfo\.isReduceMotionEnabled/u);
  assert.match(design, /reduceMotionChanged/u);
  assert.doesNotMatch(background, /useFocusEffect|Animated\.timing/u);
  assert.match(assets, /<WrenSelectionGroup/u);
  assert.doesNotMatch(assets, /<WrenSheet/u);
  assert.match(sendRoute, /<WrenScreen/u);
  assert.match(sendComposer, /<WrenSheet/u);
  assert.doesNotMatch(sendComposer, /<Modal/u);
  assert.match(sheet, /animationType="none"/u);
  assert.match(sheet, /const \[backdropProgress\]/u);
  assert.match(sheet, /const \[sheetProgress\]/u);
  assert.match(sheet, /translateY: sheetProgress\.interpolate/u);
  assert.match(sheet, /opacity: backdropProgress\.interpolate/u);
  assert.match(sheet, /useNativeDriver: true/u);
  assert.match(sheet, /useWrenReducedMotion/u);
});

test("Trezor remains design-only and explicitly non-broadcasting", async () => {
  const [design, packageJson, account] = await Promise.all([
    source("docs/TREZOR_SIGNER_DESIGN.md"),
    source("package.json"),
    source("src/domain/account.ts"),
  ]);

  assert.match(design, /Status: design only/u);
  assert.match(design, /Hardware signing never broadcasts/u);
  assert.match(design, /capability gates literal false/u);
  assert.match(design, /callback ID is only local\s+correlation/u);
  assert.match(design, /SDK-global/u);
  assert.match(design, /dedicated exact callback route/u);
  assert.match(design, /iOS Trezor Safe 7/u);
  assert.doesNotMatch(design, /deviceBinding/u);
  assert.doesNotMatch(packageJson, /@trezor\//u);
  assert.doesNotMatch(account, /type: "trezor"/u);
});
