import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const source = async (path) =>
  readFile(new URL(`../${path}`, import.meta.url), "utf8");

test("Wallet, Activity, and Control are real Expo Router tabs", async () => {
  const [layout, wallet, activity, control, accountLabels] = await Promise.all([
    source("app/(tabs)/_layout.tsx"),
    source("app/(tabs)/index.tsx"),
    source("app/(tabs)/activity.tsx"),
    source("app/(tabs)/control.tsx"),
    source("src/application/accountLabels.ts"),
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
  assert.match(wallet, /MAX_WALLET_ASSET_PREVIEW = 7/u);
  assert.match(
    wallet,
    /\[nativeItem, \.\.\.tokenItems\]\.sort\(compareWalletAssetInventory\)/u,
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
  assert.match(wallet, /left\.totalUsdMicros \?\? 0n/u);
  assert.match(wallet, /compareNormalizedAmounts/u);
  assert.match(wallet, /left\.assetId\.localeCompare\(right\.assetId\)/u);
  assert.doesNotMatch(wallet, /walletAssetOverflow|Assets · \+/u);
  assert.match(
    wallet,
    /<Text style=\{styles\.sectionAction\}>[\s\S]*?\{walletAssetInventory\.length\} assets[\s\S]*?<\/Text>/u,
  );
  assert.match(
    wallet,
    /accessibilityLabel=\{`View all \$\{walletAssetInventory\.length\} assets`\}/u,
  );
  assert.match(wallet, /if \(!presentation\) \{/u);
  assert.match(wallet, /balance\.snapshot\.baseUnits === 0n\) continue/u);
  assert.doesNotMatch(wallet, /sortedVisibleTokens/u);
  assert.match(wallet, /<RefreshControl/u);
  assert.match(wallet, /onRefresh=\{onWalletRefresh\}/u);
  assert.doesNotMatch(wallet, /accessibilityLabel="Refresh balance"/u);
  assert.doesNotMatch(wallet, /priceDisclosure|>DefiLlama</u);
  assert.match(wallet, /Clipboard\.setStringAsync\(displayAccount\.address\)/u);
  assert.match(wallet, /addressCopied \? "verified" : "copy"/u);
  assert.match(wallet, /imageStyle=\{styles\.emptyArtworkShift\}/u);
  assert.match(wallet, /displayAccount && styles\.contentWithAccount/u);
  assert.match(
    wallet,
    /function WalletAssetPreviewRow[\s\S]*?<Pressable[\s\S]*?accessible[\s\S]*?accessibilityLabel=\{accessibilityLabel\}/u,
  );
  assert.match(
    wallet,
    /account balance, change, and holding value hidden; unit price/u,
  );
  assert.match(wallet, /price unavailable/u);
  assert.match(wallet, /contentWithAccount: \{ paddingTop: wrenSpace\[3\] \}/u);
  assert.match(wallet, /translateX: 10/u);
  assert.match(
    wallet,
    /\{displayAccount \? \([\s\S]*?<View style=\{styles\.headerActions\}>/u,
  );
  assert.match(wallet, /networkPresentationName/u);
  assert.match(control, /navigateOnce\("\/earn"\)/u);
  assert.match(control, /showChevron/u);
  assert.match(wallet, /useAccountRegistry\(database\)/u);
  assert.match(wallet, /accountRegistry\.snapshot\.selected/u);
  assert.match(wallet, /selectCurrentAccount/u);
  assert.doesNotMatch(wallet, /accounts\[0\]|secretAccounts\[0\]/u);
  assert.match(wallet, /accountSheetLabels\[account\.id\]/u);
  assert.match(accountLabels, /totals\[kind\] > 1/u);
  assert.doesNotMatch(wallet, /totalBalanceHeadingSpacer/u);
  assert.match(wallet, />TOTAL BALANCE<\/Text>/u);
  assert.doesNotMatch(wallet, /totalBalanceVisibilityButton/u);
  assert.match(wallet, /hitSlop=\{12\}/u);
  assert.match(wallet, /maxFontSizeMultiplier=\{1\.4\}/u);
  assert.match(wallet, /adjustsFontSizeToFit/u);
  assert.match(
    wallet,
    /totalBalance: \{[\s\S]*?marginTop: wrenSpace\[4\][\s\S]*?minHeight: 60/u,
  );
  assert.match(
    wallet,
    /totalBalanceValue: \{[\s\S]*?fontFamily: wrenFonts\.monoRegular[\s\S]*?fontSize: 28/u,
  );
  assert.doesNotMatch(wallet, /marginTop: -16/u);
  assert.match(
    wallet,
    /quickActions: \{[\s\S]*?marginTop: wrenSpace\[4\][\s\S]*?minHeight: 58[\s\S]*?quickActionsLarge: \{ flexWrap: "wrap" \}[\s\S]*?quickAction: \{[\s\S]*?gap: wrenSpace\[2\][\s\S]*?minHeight: 58/u,
  );
  assert.match(wallet, /name=\{icon\} size=\{24\}/u);
  assert.match(
    wallet,
    /accountName: \{[\s\S]*?color: wrenColors\.textSecondary[\s\S]*?fontFamily: wrenFonts\.uiMedium[\s\S]*?fontSize: 15/u,
  );
  assert.match(
    wallet,
    /networkPill: \{[\s\S]*?minHeight: 48[\s\S]*?paddingHorizontal: wrenSpace\[2\]/u,
  );
  assert.doesNotMatch(
    wallet.slice(
      wallet.indexOf("networkPill: {"),
      wallet.indexOf("networkPillContent: {"),
    ),
    /borderWidth/u,
  );
  assert.match(
    wallet,
    /assetFiatValue: \{[\s\S]*?color: wrenColors\.textMuted/u,
  );
  assert.match(layout, /useSafeAreaInsets/u);
  assert.match(layout, /largeText \? 72 \+ insets\.bottom : 56/u);
  assert.match(layout, /largeText \? insets\.bottom \+ 4 : 4/u);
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
    wallet.indexOf('activeSheet === "receive"'),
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
    /activeFlow !== undefined \|\| !localSecretsAvailable/u,
  );
  assert.match(addAccount, /Watch address remains available/u);
  assert.match(addAccount, /Secure storage status could not be checked/u);
  assert.match(addAccount, /onPress=\{vault\.refresh\}/u);
  assert.match(addWatch, /admitWatchOnlyAccount/u);
  assert.doesNotMatch(addWatch, /saveWatchOnlyAccount/u);
  assert.match(addWatch, /label="Add Watch account"/u);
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

  assert.match(accounts, /useFocusEffect/u);
  assert.match(accounts, /listPendingVaultDeletions/u);
  assert.match(accounts, /Vault deletion was interrupted/u);
  assert.match(account, /Remove this account from Wren\?/u);
  assert.match(account, /does not delete the vault/u);
  assert.match(account, /If the account is still listed, try again/u);
  assert.match(vault, /Permanently delete vault/u);
  assert.match(vault, /all accounts in it/u);
  assert.match(vault, /not available right now/u);
  assert.match(vault, /build or device/u);
  assert.match(vault, /Secure storage status could not be checked/u);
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
  const [activity, timeline] = await Promise.all([
    source("app/(tabs)/activity.tsx"),
    source("src/components/activity/ActivityTimelineList.tsx"),
  ]);

  assert.match(activity, /submitProductionSignedTransaction/u);
  assert.match(activity, /reconcileProductionUncertainTransaction/u);
  assert.match(activity, /retryProductionUncertainTransaction/u);
  assert.match(activity, /canOfferIdenticalByteRetry/u);
  assert.match(activity, /canStartIdenticalByteRetry/u);
  assert.match(activity, /Retry identical signed transaction\?/u);
  assert.match(activity, /It will not sign again/u);
  assert.match(timeline, /label="Submit signed transaction"/u);
  assert.match(timeline, /label="Check status"/u);
  assert.match(timeline, /label="Retry with identical bytes"/u);
  assert.doesNotMatch(activity, /executeAndSubmitNativeTransfer/u);
  assert.doesNotMatch(activity, /executeAndSubmitContractCall/u);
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

test("empty Contacts keeps one emphasized add action", async () => {
  const contacts = await source("app/contacts/index.tsx");
  const start = contacts.indexOf("contacts.length === 0");
  const emptyBranch = contacts.slice(start, contacts.indexOf(") : (", start));
  assert.equal(emptyBranch.match(/label="Add contact"/gu)?.length, 1);
  assert.match(
    emptyBranch,
    /label="Import Wren contacts"[\s\S]*variant="secondary"/u,
  );
});

test("Home keeps WalletConnect pairing, review, and session management distinct", async () => {
  const wallet = await source("app/(tabs)/index.tsx");
  const walletConnect = await source("src/application/useWalletConnect.ts");
  const walletConnectProvider = await source(
    "src/components/walletConnect/WalletConnectProvider.tsx",
  );

  assert.match(wallet, /activeSheet === "connections" \? \(/u);
  assert.match(wallet, /activeSheet === "walletconnect" \? \(/u);
  assert.match(wallet, /setActiveSheet\("connections"\)/u);
  assert.match(wallet, /AppState\.addEventListener\("change"/u);
  assert.match(wallet, /setPairingUri\(""\)/u);
  assert.match(wallet, /Disconnect all apps\?/u);
  assert.match(
    wallet,
    /Connection request from \$\{proposalPresentation\?\.label \?\? "Unknown app"\}/u,
  );
  assert.match(wallet, /Switching accounts disconnects/u);
  assert.match(wallet, /Domain check/u);
  assert.match(wallet, /Domain checked/u);
  assert.match(wallet, /Not granted/u);
  assert.match(wallet, /presentWalletConnectMethods/u);
  assert.match(wallet, /networkPresentationName/u);
  assert.match(wallet, /walletConnect\.state\.sessionViews\.map/u);
  assert.match(wallet, /confirmDisconnectSession/u);
  assert.match(wallet, /This ends the WalletConnect session for/u);
  assert.match(wallet, /supportedMethods: walletConnectSupportedMethods/u);
  assert.match(walletConnectProvider, /supportedSessionMethods/u);
  assert.match(wallet, /<WrenSheet/u);
  assert.match(wallet, /proposal\.verification === "UNKNOWN"/u);
  assert.match(
    wallet,
    /formatWalletConnectSessionExpiry\(proposal\.expiresAt\)/u,
  );
  assert.match(wallet, /dismissDisabled=\{/u);
  assert.doesNotMatch(wallet, /styles\.sheetHandle/u);
  assert.match(wallet, /onCancel=\{closeSheet\}/u);
  assert.match(wallet, /onPaired=\{\(\) => setPairingMode\("waiting"\)\}/u);
  assert.match(wallet, /title="Pairing ready"/u);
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

test("pushed routes optically align only the back glyph", async () => {
  const screen = await source("src/components/WrenScreen.tsx");

  assert.match(screen, /style=\{styles\.backChevron\}/u);
  assert.match(
    screen,
    /backChevron: \{ transform: \[\{ translateX: -wrenSpace\[1\] \}\] \}/u,
  );
  assert.match(screen, /back:[\s\S]*minHeight: wrenTargets\.action/u);
});

test("shared route motion is brief and respects Reduce Motion", async () => {
  const [background, design, assets, send, sheet] = await Promise.all([
    source("src/components/WrenBackground.tsx"),
    source("src/design/wren.ts"),
    source("app/assets/index.tsx"),
    source("app/send/index.tsx"),
    source("src/components/WrenSheet.tsx"),
  ]);

  assert.match(design, /AccessibilityInfo\.isReduceMotionEnabled/u);
  assert.match(design, /reduceMotionChanged/u);
  assert.match(background, /useWrenReducedMotion/u);
  assert.match(background, /contentTransition\.setValue\(0\.08\)/u);
  assert.match(background, /duration: wrenMotion\.standard/u);
  assert.match(
    background,
    /opacity: contentTransition,[\s\S]*?translateY: contentTransition\.interpolate/u,
  );
  assert.match(
    background,
    /if \(reduceMotion\)[\s\S]*contentTransition\.setValue\(1\)/u,
  );
  assert.match(assets, /<WrenSheet/u);
  assert.match(send, /<WrenSheet/u);
  assert.match(sheet, /animationType=\{reduceMotion \? "none" : "slide"\}/u);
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
