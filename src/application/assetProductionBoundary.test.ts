import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";

function source(path: string): string {
  return readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");
}

describe("Assets production boundary", () => {
  test("uses the shared Wren-native shell, controls, grouped ledger, and evidence copy", () => {
    const index = source("../../app/assets/index.tsx");
    const add = source("../../app/assets/add.tsx");
    const detail = source("../../app/assets/[contractAddress].tsx");
    const manage = source("../../app/assets/manage.tsx");
    const row = source("../components/assets/AssetBalanceRow.tsx");
    assert.match(index, /WrenScreen/);
    assert.match(index, /WrenStateView/);
    assert.match(add, /WrenInput/);
    assert.match(add, /WrenButton/);
    assert.match(add, /WrenEvidenceText/);
    assert.match(detail, /WrenScreen/);
    assert.match(manage, /listCustomErc20Definitions/);
    assert.match(manage, /· disabled/);
    assert.match(index, /RefreshControl/);
    assert.match(index, /networkPresentationName/);
    assert.doesNotMatch(index, /Block \$\{/u);
    assert.match(row, /AssetMark/);
    assert.match(row, /contract-reported token labels, not verified/);
    assert.match(index, /Opens Send with this asset/u);
    assert.match(index, /Opens Receive on this network/u);
    assert.match(
      index,
      /item\.native &&\s*visibleAccount\?\.type !== "watch" &&\s*isSendSupportedChain\(item\.chainId\)/u,
    );
    assert.doesNotMatch(row, /showChevron|chevron-right/);
    assert.doesNotMatch(row, /borderBottomWidth/u);
  });

  test("requests only a debounced bounded viewport page and retains honest refresh evidence", () => {
    const index = source("../../app/assets/index.tsx");
    const home = source("./useAssetPortfolio.ts");
    const all = source("./useEnabledAssetPortfolios.ts");
    assert.match(index, /onViewableItemsChanged/u);
    assert.match(index, /ASSET_VIEWABILITY_DEBOUNCE_MS = 160/u);
    assert.match(index, /itemVisiblePercentThreshold: 60/u);
    assert.match(index, /\.slice\(0, 32\)/u);
    assert.match(index, /Refreshing balances…/u);
    assert.match(index, /Refresh failed\./u);
    assert.match(index, /Some values are last known\./u);
    assert.match(index, /RefreshControl/u);
    assert.match(home, /requestedAssetIds,/u);
    assert.match(
      home,
      /mergeAssetPortfolioPages\(current\.portfolio, portfolio\)/u,
    );
    assert.match(all, /requestedAssetIds,/u);
    assert.match(
      all,
      /mergeEnabledPortfolioPages\(current\.portfolio, portfolio\)/u,
    );
    assert.doesNotMatch(
      `${index}\n${home}\n${all}`,
      /eth_send|signTransaction/u,
    );
  });

  test("shares the compact Wallet row cadence without disabling large-type stacking", () => {
    const manage = source("../../app/assets/manage.tsx");
    const row = source("../components/assets/AssetBalanceRow.tsx");

    assert.match(manage, /<AssetBalanceRow/);
    assert.match(row, /minHeight: 56/);
    assert.match(row, /fontScale >= wrenTextScale\.large/);
    assert.match(row, /styles\.primaryRowStacked/);
    assert.match(row, /styles\.quoteRowStacked/);
    assert.match(row, /assetChainColorFor\(chainId\)/u);
    assert.match(row, /textTransform: "uppercase"/u);
    assert.match(row, /styles\.amountSymbol/u);
    assert.match(row, /styles\.rowContent/u);
    assert.match(row, /styles\.contentColumn/u);
    assert.match(
      row,
      /<View accessibilityElementsHidden style=\{styles\.mark\}>[\s\S]*?<View style=\{styles\.contentColumn\}>/u,
    );
    assert.match(row, /width: "100%"/);
    assert.match(row, /accessibilityRole="button"/);
    assert.match(row, /amount: \{[\s\S]*?color: wrenColors\.textPrimary/u);
    assert.match(
      row,
      /amountSymbol: \{[\s\S]*?color: wrenColors\.textSecondary/u,
    );
    assert.match(row, /quoteText: \{[\s\S]*?color: wrenColors\.textMuted/u);
    assert.match(row, /positionValue: \{[\s\S]*?color: wrenColors\.textMuted/u);
    assert.match(row, /quotePositive: \{ color: wrenColors\.success \}/u);
    assert.match(row, /quoteNegative: \{ color: wrenColors\.danger \}/u);
  });

  test("uses grouped four-decimal presentation rather than raw token precision", () => {
    const index = source("../../app/assets/index.tsx");
    const portfolio = source("./assetPortfolio.ts");

    assert.match(index, /formatAssetAmount\([\s\S]*?symbol,[\s\S]*?4,/u);
    assert.match(
      portfolio,
      /replace\(\/\\B\(\?=\(\\d\{3\}\)\+\(\?!\\d\)\)\/gu, ","\)/u,
    );
    assert.match(portfolio, /if \(\(fraction\[fractionDigits\]/u);
  });

  test("shows account-free DefiLlama quote details without block claims", () => {
    const index = source("../../app/assets/index.tsx");
    const row = source("../components/assets/AssetBalanceRow.tsx");
    const batches = source("./assetPortfolioPriceBatches.ts");

    assert.match(index, /useAssetPortfolioPrices/u);
    assert.match(index, /portfolio\?\.account \? portfolio : undefined/u);
    assert.match(index, /createAssetPricePresentation/u);
    assert.doesNotMatch(index, /MAX_QUOTED_CUSTOM_TOKENS/u);
    assert.match(batches, /ASSET_PRICE_BATCH_SIZE/u);
    assert.match(batches, /ASSET_PRICE_BATCH_CONCURRENCY = 2/u);
    assert.match(batches, /baseUnits > 0n/u);
    assert.match(index, /definition\.assetId/u);
    assert.match(index, /prices by DefiLlama/u);
    assert.match(index, /unitPrice: presentation\.unitPrice/u);
    assert.match(index, /changePercent: presentation\.changePercent/u);
    assert.match(index, /positionValue: presentation\.holdingValue/u);
    assert.match(row, /quote\.unitPrice/u);
    assert.match(row, /quote\.changePercent/u);
    assert.match(row, /quote\.positionValue/u);
    assert.doesNotMatch(index, /Block \$\{|blockHash|blockNumber/u);
  });

  test("admits only RPC-observed metadata through the opaque review service", () => {
    const add = source("../../app/assets/add.tsx");
    assert.match(add, /service\.prepare/);
    assert.match(add, /service\.admit/);
    assert.match(add, /service\.cancel/);
    assert.match(add, /evidenceFingerprint/);
    assert.doesNotMatch(add, /set(?:Name|Symbol|Decimals)|logoURI|tokenlist/u);
  });

  test("deletes by exact stored evidence and exposes exact asset-bound Send", () => {
    const detail = source("../../app/assets/[contractAddress].tsx");
    const index = source("../../app/assets/index.tsx");
    const manage = source("../../app/assets/manage.tsx");
    assert.match(detail, /evidenceFingerprint/);
    assert.match(detail, /expectedUpdatedAtMs/);
    assert.match(detail, /does not move or change on-chain assets/i);
    assert.doesNotMatch(`${detail}\n${manage}`, /price|logoURI|eth_send/iu);
    assert.doesNotMatch(index, /logoURI|eth_send/iu);
    assert.match(
      detail,
      /pathname: "\/send",[\s\S]*asset: "erc20",[\s\S]*chainId: detail\.definition\.chainId,[\s\S]*contractAddress: detail\.definition\.contractAddress/u,
    );
    assert.match(
      detail,
      /detail\?\.canSend &&[\s\S]*detail\.networkEnabled &&[\s\S]*isSendSupportedChain/u,
    );
    assert.match(index, /isSendSupportedChain\(item\.chainId\)/u);
    assert.match(
      index,
      /pathname: "\/send",[\s\S]*params: \{ asset: "native", chainId \}/u,
    );
  });

  test("keeps Assets back controls safe when a route was opened directly", () => {
    const index = source("../../app/assets/index.tsx");
    const add = source("../../app/assets/add.tsx");
    const detail = source("../../app/assets/[contractAddress].tsx");
    const manage = source("../../app/assets/manage.tsx");

    for (const child of [add, detail, manage]) {
      assert.match(child, /router\.canGoBack\(\)/);
      assert.match(child, /router\.replace\("\/assets"\)/);
    }
    assert.match(index, /router\.canGoBack\(\)/);
    assert.match(index, /router\.replace\("\/"\)/);
  });

  test("keeps account management Wallet-owned and restores Assets focus", () => {
    const index = source("../../app/assets/index.tsx");

    assert.match(
      index,
      /pathname: "\/",[\s\S]*origin: "assets", sheet: "accounts"/u,
    );
    assert.match(index, /accountFocusPending\.current = true/u);
    assert.match(index, /AccessibilityInfo\.setAccessibilityFocus/u);
    assert.doesNotMatch(
      index,
      /listWatchOnlyAccounts|listAdmittedSigners|saveWatchOnlyAccount/u,
    );
  });

  test("keeps one active network while All remains a local read scope", () => {
    const index = source("../../app/assets/index.tsx");
    const networks = source("../../app/networks/index.tsx");

    assert.match(index, /useChainRegistry\(database\)/u);
    assert.match(index, /useAssetPortfolio\(database, scope === "network"\)/u);
    assert.match(
      index,
      /useEnabledAssetPortfolios\(database, scope === "all"\)/u,
    );
    assert.match(index, /selectActiveChain/u);
    assert.doesNotMatch(networks, /Set as Home|Home network|selectHomeChain/u);
    assert.match(networks, /const hasSecondaryActions = canDelete/u);
    assert.match(
      networks,
      /onCheckedChange=\{\(\) => commitToggle\(chain\)\}/u,
    );
    assert.match(
      index,
      /const chooseAllNetworks[\s\S]*router\.setParams\(\{ scope: "all" \}\)[\s\S]*setNetworkSelectorOpen\(false\)/u,
    );
    const chooseAll = index.slice(
      index.indexOf("const chooseAllNetworks"),
      index.indexOf("const chooseNetworkScope"),
    );
    assert.doesNotMatch(chooseAll, /selectActiveChain/u);
  });

  test("masks values until privacy evidence matches the exact account and scope", () => {
    const privacy = source(
      "../components/assets/useBalancePrivacyPresentation.ts",
    );
    const chooser = source("../components/assets/networkScopePresentation.ts");
    assert.match(privacy, /scopeSignature: string/u);
    assert.match(
      privacy,
      /evidence\?\.scopeSignature === scopeSignature \? evidence : undefined/u,
    );
    assert.match(
      privacy,
      /accountValuesHidden: currentEvidence\?\.preference !== "visible"/u,
    );
    assert.match(
      privacy,
      /hiddenAssetIds: currentEvidence\?\.hiddenAssetIds \?\?/u,
    );
    assert.match(chooser, /Show one network or combine all enabled networks/u);
  });

  test("keeps route scope synchronized without duplicate quote refreshes", () => {
    const index = source("../../app/assets/index.tsx");
    const selection = index.slice(
      index.indexOf("const chooseNetworkScope"),
      index.indexOf("const goBack"),
    );

    assert.match(
      index,
      /const scope: AssetScope =\s*scopeParameter === "all" \? "all" : "network"/u,
    );
    assert.doesNotMatch(index, /setScope\(/u);
    assert.doesNotMatch(index, /const refresh(?:All)?Prices/u);
    assert.doesNotMatch(selection, /chainRegistry\.refresh/u);
  });

  test("flattens All-network evidence into one value-ranked ledger", () => {
    const index = source("../../app/assets/index.tsx");

    assert.match(index, /allPortfolio\.chains\.flatMap/u);
    assert.match(index, /allPricesByChain\.get\(chain\.id\)/u);
    assert.match(
      index,
      /return sortAssetInventoryRows\(\s*allPortfolio\.chains\.flatMap/u,
    );
    assert.match(
      index,
      /totalUsdMicros: nativeQuote\.totalUsdMicros[\s\S]*totalUsdMicros: tokenQuote\.totalUsdMicros/u,
    );
    assert.match(index, /showNetwork=\{scope === "all"\}/u);
    assert.match(index, /Enabled-network balances · prices by DefiLlama\./u);
    assert.match(index, /Some balances are unavailable\./u);
    assert.doesNotMatch(
      index,
      /<AssetSectionLabel>Enabled networks<\/AssetSectionLabel>/u,
    );
    assert.doesNotMatch(index, /renderSectionHeader|styles\.allNetworkHeader/u);
    assert.doesNotMatch(index, /aggregateTotal|allNetworksTotal/u);
  });

  test("virtualizes the full inventory with list-owned refresh and canonical keys", () => {
    const index = source("../../app/assets/index.tsx");
    const manage = source("../../app/assets/manage.tsx");

    assert.match(index, /<WrenScreen[\s\S]*scroll=\{false\}/u);
    assert.equal(index.match(/<FlatList/u)?.length, 1);
    assert.match(
      index,
      /<FlatList[\s\S]*refreshControl=\{[\s\S]*<RefreshControl/u,
    );
    assert.match(index, /keyExtractor=\{\(item\) => item\.key\}/u);
    assert.doesNotMatch(index, /getItemLayout/u);
    assert.match(
      index,
      /headerAction=\{[\s\S]*<WrenHeaderAction[\s\S]*label="Add token"[\s\S]*onPress=\{addToken\}/u,
    );
    assert.match(
      index,
      /<AssetSectionLabel>Balances<\/AssetSectionLabel>[\s\S]*onPress=\{manageTokens\}[\s\S]*>Manage</u,
    );
    assert.doesNotMatch(index, /manageAction/u);

    assert.match(manage, /<WrenScreen[\s\S]*scroll=\{false\}/u);
    assert.equal(manage.match(/<FlatList/u)?.length, 1);
    assert.match(manage, /keyExtractor=\{\(item\) => item\.key\}/u);
    assert.doesNotMatch(manage, /getItemLayout/u);
  });

  test("keeps local inventory search visible, bounded, and accessible", () => {
    const index = source("../../app/assets/index.tsx");
    const manage = source("../../app/assets/manage.tsx");
    const presentation = source("./assetInventoryPresentation.ts");

    for (const route of [index, manage]) {
      assert.match(route, /<WrenInput/u);
      assert.match(route, /ASSET_INVENTORY_SEARCH_MAX_LENGTH/u);
      assert.match(route, /styles\.clearAction/u);
      assert.match(route, /minHeight: 48/u);
      assert.match(route, /minWidth: 48/u);
      assert.match(route, /\{query\.length > 0 \? \(/u);
      assert.match(
        route,
        /<View[\s\S]*?accessibilityElementsHidden[\s\S]*?style=\{styles\.clearAction\}[\s\S]*?\/>/u,
      );
    }
    assert.match(index, /accessibilityLiveRegion="polite"/u);
    assert.match(index, /placeholder="Name or symbol"/u);
    assert.match(index, /assetInventoryResultStatus/u);
    assert.match(index, /\{resultStatus\}/u);
    assert.match(index, /inventoryLoaded && query\.trim\(\)\.length > 0/u);
    assert.match(manage, /placeholder="Name, symbol, network, or contract"/u);
    assert.match(manage, /filterAssetInventorySections\([\s\S]*query/u);
    assert.match(manage, /withExclusiveTransactionAsync/u);
    assert.match(manage, /AppState\.addEventListener/u);
    assert.match(presentation, /sections\.flatMap/u);
    assert.match(presentation, /data\.length === 0/u);
  });

  test("exposes checked radio state and recovery controls outside portfolio RPC state", () => {
    const index = source("../../app/assets/index.tsx");
    const chooser = source("../components/assets/NetworkScopeChooser.tsx");
    const selectorPosition = index.indexOf("styles.selectorRow");
    const scopeModalPosition = index.indexOf(
      "<NetworkScopeModal",
      selectorPosition,
    );

    assert.ok(selectorPosition >= 0);
    assert.ok(scopeModalPosition > selectorPosition);
    assert.match(index, /<NetworkScopeChooser/u);
    assert.match(chooser, /selected=\{scope === "all"\}/u);
    assert.match(chooser, /selected=\{scope === chain\.id\}/u);
    assert.doesNotMatch(index, /Set as Home/u);
    assert.match(index, /title=\{error \? "Networks unavailable"/u);
  });

  test("canonicalizes bounded detail deep links and preserves delete failures", () => {
    const detail = source("../../app/assets/[contractAddress].tsx");
    assert.match(detail, /candidate\.length !== 42/);
    assert.match(detail, /canonicalizeEip155ChainId/);
    assert.match(detail, /getAddress\(candidate\)/);
    assert.match(detail, /void load\(true\)/);
  });

  test("keeps add-token network failures separate from address validation", () => {
    const add = source("../../app/assets/add.tsx");
    assert.match(add, /type ChainStatus = "loading" \| "ready" \| "error"/);
    assert.match(add, /Token contract address/);
    assert.match(add, /autoCapitalize="none"/);
    assert.match(add, /maxLength=\{42\}/);
    assert.match(add, /Contract-reported · not verified by Wren/);
    assert.match(add, /useSingleNavigation/u);
    assert.match(add, /navigateOnce\("\/networks"\)/u);
  });

  test("keeps token review details compact without weakening catalog or copy evidence", () => {
    const add = source("../../app/assets/add.tsx");
    const detail = source("../../app/assets/[contractAddress].tsx");
    const manage = source("../../app/assets/manage.tsx");
    const review = add.slice(add.indexOf("<View style={styles.tokenHero}"));
    const detailFacts = detail.slice(
      detail.indexOf("<AssetSectionLabel>Token</AssetSectionLabel>"),
      detail.indexOf(
        "<WrenButton",
        detail.indexOf("<AssetSectionLabel>Token</AssetSectionLabel>"),
      ),
    );

    assert.doesNotMatch(add, /<Text[\s\S]*?>\s*Review token\s*<\/Text>/u);
    assert.match(
      add,
      /ref=\{reviewHeading\}[\s\S]*?accessibilityRole="header"[\s\S]*?style=\{styles\.tokenName\}/u,
    );
    assert.doesNotMatch(review, /label="Network"/u);
    assert.doesNotMatch(detailFacts, /label="Network"/u);
    assert.match(
      detail,
      /label=\{copyFeedback \? "Copied" : "Copy contract"\}/u,
    );
    assert.match(
      detail,
      /label=\{technicalVisible \? "Hide details" : "More details"\}/u,
    );
    assert.match(
      detail,
      /accessibilityLiveRegion="polite"[\s\S]*?style=\{styles\.visuallyHidden\}/u,
    );
    assert.match(manage, /unverified=\{item\.record !== undefined\}/u);
  });
});
