import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const overview = readFileSync("app/earn/index.tsx", "utf8");
const detail = readFileSync("app/earn/[id].tsx", "utf8");
const earnPrimitives = readFileSync(
  "src/components/earn/EarnPrimitives.tsx",
  "utf8",
);
const catalogHook = readFileSync(
  "src/components/earn/useEarnCatalog.ts",
  "utf8",
);
const positionHook = readFileSync(
  "src/components/earn/useEarnPosition.ts",
  "utf8",
);
const yearnLogo = readFileSync("src/components/earn/YearnLogo.tsx", "utf8");
const workflowActions = readFileSync(
  "src/components/earn/EarnWorkflowActions.tsx",
  "utf8",
);
const recoveryMonitor = readFileSync(
  "src/components/earn/EarnWorkflowRecoveryMonitor.tsx",
  "utf8",
);
const workflowRuntime = readFileSync(
  "src/application/earnWorkflowRuntime.native.ts",
  "utf8",
);
const workflowRecovery = readFileSync(
  "src/application/earnWorkflowRecovery.ts",
  "utf8",
);
const databaseInitialization = readFileSync(
  "src/application/initializePublicDatabase.ts",
  "utf8",
);

test("Earn routes are normally navigable and catalog identities stay local", () => {
  assert.match(overview, /pathname: "\/earn\/\[id\]"/u);
  assert.match(overview, /router\.canGoBack\(\)/u);
  assert.match(overview, /router\.replace\("\/"\)/u);
  assert.match(detail, /getEarnVault\(vaultId\)/u);
  assert.match(
    earnPrimitives,
    /subtitle=\{compactAddress\(selected\.address\)\}/u,
  );
  assert.match(detail, /router\.replace\("\/earn"\)/u);
  assert.match(catalogHook, /createEarnReadOnlyCatalogView/u);
  assert.match(catalogHook, /readEarnReadAuthoritySnapshot/u);
  assert.doesNotMatch(catalogHook, /setChainEnabled|selectHomeChain/u);
});

test("Earn uses the shared Wren-native screen, list, and state system", () => {
  const primitives = earnPrimitives;
  assert.match(overview, /WrenScreen/u);
  assert.match(overview, /WrenStateView/u);
  assert.doesNotMatch(overview, /WrenEvidenceText/u);
  assert.match(overview, /<EarnSection label="Vault catalog">/u);
  assert.match(overview, /<EarnAccountSelector/u);
  assert.doesNotMatch(overview, /<EarnHero/u);
  assert.match(detail, /WrenScreen/u);
  assert.doesNotMatch(detail, /WrenEvidenceText/u);
  assert.match(primitives, /AssetMark/u);
  assert.doesNotMatch(primitives, /earn-garden-header-v1\.png|EarnHero/u);
  assert.doesNotMatch(primitives, /VAULTS BY YEARN/u);
  assert.doesNotMatch(primitives, /borderTopWidth/u);
  assert.match(primitives, /fontFamily: wrenFonts\.uiMedium/u);
  assert.match(primitives, /fontFamily: wrenFonts\.monoRegular/u);
  assert.match(primitives, /minHeight: 60/u);
  assert.match(primitives, /paddingVertical: wrenSpace\[2\]/u);
  assert.match(yearnLogo, /viewBox="0 0 929\.7 256\.1"/u);
  assert.match(yearnLogo, /Official Yearn landscape mark/u);
  assert.doesNotMatch(yearnLogo, /<Text/u);
  assert.match(primitives, /contractAddress=\{item\.vault\.address\}/u);
  assert.match(primitives, /showChain=\{false\}/u);
  assert.match(
    primitives,
    /item\.vault\.asset\.symbol\} · \{item\.vault\.chainName\}/u,
  );
  assert.match(primitives, /vaultRow/u);
  assert.doesNotMatch(primitives, /borderBottomWidth/u);
  assert.match(primitives, /vaultApy: \{[^}]*color: wrenColors\.textPrimary/u);
  assert.match(primitives, /\{risk\} risk/u);
  assert.doesNotMatch(primitives, /\{tvl\} TVL/u);
  assert.match(overview, /RefreshControl/u);
});

test("Kong metadata remains account-free and optional", () => {
  assert.match(catalogHook, /createKongEarnCatalogMetadataAdapter\(\)/u);
  assert.match(catalogHook, /kong\.fetch\(\)\.catch\(\(\) => undefined\)/u);
  assert.doesNotMatch(catalogHook, /kong\.fetch\([^)]*[Aa]ccount/u);
  assert.doesNotMatch(overview, /Yearn Kong|WrenEvidenceText/u);
  assert.doesNotMatch(overview, /Market observations|market data unavailable/u);
  assert.doesNotMatch(detail, /Yearn Kong|formatObservationTime/u);
});

test("Earn detail keeps unavailable evidence and position internals quiet", () => {
  assert.match(detail, /catalog\.phase === "ready"/u);
  assert.match(detail, /<EarnAccountSelector/u);
  assert.doesNotMatch(detail, /<EarnSection label="Account" list>/u);
  assert.match(detail, /styles\.marketSummary/u);
  assert.doesNotMatch(detail, /label="Yearn data"/u);
  assert.match(detail, /title="View on Yearn"/u);
  assert.match(detail, /accessibilityHint="Leaves Wren and opens Yearn"/u);
  assert.doesNotMatch(detail, /smart-contract and strategy risk/u);
  assert.match(detail, /useSingleNavigation/u);
  assert.doesNotMatch(detail, /Choose how to earn/u);
  assert.doesNotMatch(detail, /Fetching Yearn data/u);
  assert.doesNotMatch(detail, /Position data is unavailable/u);
  assert.match(detail, /const description = earnVariantDescription\(/u);
  assert.match(
    detail,
    /accessibilityLabel=\{`\$\{earnVariantTitle[\s\S]*\$\{description\}`\}/u,
  );
  assert.match(detail, /Deposit BOLD through the fixed zap/u);
  assert.doesNotMatch(detail, /PositionState|CooldownFacts/u);
  assert.doesNotMatch(detail, /<EarnSection[^>]*label="Position"/u);
  assert.match(detail, /Higher APY with a timed exit/u);
});

test("Earn account-derived values follow the fail-closed global privacy setting", () => {
  assert.match(detail, /useBalancePrivacyPresentation\(database, \[\]\)/u);
  assert.match(detail, /valuesHidden=\{privacy\.accountValuesHidden\}/u);
  assert.match(workflowActions, /valuesHidden = true/u);
  assert.match(
    workflowActions,
    /const effectiveAmount = valuesHidden && amountUsesMax \? "" : amount/u,
  );
  assert.match(workflowActions, /amountBaseUnits\(effectiveAmount,/u);
  assert.match(
    workflowActions,
    /\(currentAction === "deposit" \|\| currentAction === "stake"\) &&\s*!valuesHidden &&\s*snapshot\.assetBalanceBaseUnits > 0n/u,
  );
});

test("position reads are one-vault, focus-scoped, and cancelled on blur or background", () => {
  assert.match(positionHook, /readEarnVaultPosition/u);
  assert.match(positionHook, /useWrenFocusEffect/u);
  assert.match(positionHook, /AppState\.addEventListener/u);
  assert.match(positionHook, /abortController\.current\?\.abort\(\)/u);
  assert.match(positionHook, /hasCurrentEarnPositionAuthority/u);
  assert.match(positionHook, /isEarnPositionSnapshotCurrent/u);
  assert.match(positionHook, /useLayoutEffect/u);
  assert.match(catalogHook, /readEarnReadAuthoritySnapshot/u);
  assert.match(catalogHook, /startEarnReadLifecycle/u);
  assert.doesNotMatch(
    detail,
    /Reading this position from your configured RPC/u,
  );
  assert.doesNotMatch(
    detail,
    /Balance, position, and cooldown|No vault shares were found/u,
  );
  assert.doesNotMatch(detail, /Position data is over five minutes old/u);
});

test("Earn route delegates qualification-only mutation to its bounded action surface", () => {
  const sources = [overview, detail, catalogHook, positionHook].join("\n");
  assert.match(detail, /EarnWorkflowActions/u);
  assert.match(workflowActions, /qualificationBuild === true/u);
  assert.match(workflowActions, /canExecuteEarnWorkflow === true/u);
  assert.match(workflowActions, /WorkflowAvailability/u);
  assert.match(workflowActions, /Checking action availability/u);
  assert.match(workflowActions, /Secure Earn review is unavailable/u);
  assert.match(workflowActions, /Could not check secure Earn actions/u);
  assert.match(workflowActions, /label: "Try again"/u);
  assert.match(workflowActions, /executeQualificationEarnWorkflowStep/u);
  assert.match(detail, /metadata=\{catalog\.metadata\}/u);
  assert.match(workflowActions, /\.\.\.\(metadata \? \{ metadata \} : \{\}\)/u);
  assert.match(workflowActions, /new AbortController\(\)/u);
  assert.match(workflowActions, /signal: controller\.signal/u);
  assert.doesNotMatch(workflowActions, /AppState\.addEventListener/u);
  assert.match(workflowRuntime, /protectedReviewActive/u);
  assert.match(
    workflowRuntime,
    /state !== "active" && !protectedReviewActive/u,
  );
  assert.match(workflowActions, /return invalidateAttempt;/u);
  assert.match(workflowActions, /actionGate\.release\(\)/u);
  assert.match(workflowActions, /EarnAmountInputError/u);
  assert.match(workflowActions, /"Start exit"/u);
  assert.doesNotMatch(workflowActions, /vault\.chainId !== "eip155:1"/u);
  assert.doesNotMatch(
    workflowActions,
    /One transaction per action|Before review, Wren verifies Base/u,
  );
  assert.doesNotMatch(detail, /View only · no approvals/u);
  assert.doesNotMatch(workflowActions, /error\.message\.length/u);
  assert.doesNotMatch(
    sources,
    /startYearnWorkflow|resumeYearnWorkflow|cancelYearnWorkflow|revokeYearnWorkflow/u,
  );
  assert.doesNotMatch(
    `${sources}\n${workflowActions}`,
    /WalletConnect|eth_sendTransaction|submitExact|nativeTransfer|signingFlow/u,
  );
  assert.doesNotMatch(
    sources,
    /setChainEnabled|saveEvmChainConfig|setSelectedEvmChain/u,
  );
  assert.match(recoveryMonitor, /recoverEarnWorkflowForegroundReceipts/u);
  assert.doesNotMatch(recoveryMonitor, /localCleanupCompleted/u);
  assert.doesNotMatch(
    recoveryMonitor,
    /recoverEarnWorkflowStartupState|recoverEarnWorkflowLocalState|recoverRestoredTransactionOperations/u,
  );
  assert.match(recoveryMonitor, /createRpc: \(chain\)/u);
  assert.doesNotMatch(recoveryMonitor, /candidate\.id === "eip155:1"/u);
  assert.match(recoveryMonitor, /subscribeToEarnWorkflowChanges\(wake\)/u);
  assert.match(recoveryMonitor, /MAX_FOCUSED_POLLS/u);
  assert.doesNotMatch(recoveryMonitor, /attempted/u);
  assert.doesNotMatch(recoveryMonitor, /\)\.selected;/u);
  const foregroundPass = workflowRecovery.slice(
    workflowRecovery.indexOf(
      "export async function recoverEarnWorkflowForegroundReceipts",
    ),
    workflowRecovery.indexOf(
      "/** Compatibility name; foreground authority remains strictly receipt-only. */",
    ),
  );
  assert.doesNotMatch(
    foregroundPass,
    /recoverEarnWorkflowStartupState|recoverEarnWorkflowLocalState|recoverRestoredTransactionOperations|listEarnWorkflowPendingSteps|cancelSignedEarnWorkflowStepOnRestart|reconcileEarnWorkflowOutboxState/u,
  );
  assert.match(
    databaseInitialization,
    /recoverEarnWorkflowStartupState\(\{ database, nowMs: now \}\)/u,
  );
  assert.doesNotMatch(
    databaseInitialization,
    /recoverRestoredTransactionOperations/u,
  );
  assert.ok(
    databaseInitialization.indexOf("migratePublicDatabase(database)") <
      databaseInitialization.indexOf(
        "recoverEarnWorkflowStartupState({ database, nowMs: now })",
      ),
  );
  assert.ok(
    databaseInitialization.indexOf(
      "recoverEarnWorkflowStartupState({ database, nowMs: now })",
    ) <
      databaseInitialization.indexOf(
        "recoverRestoredTransactionReplacementAttempts(database, now)",
      ),
  );
  const startupPass = workflowRecovery.slice(
    workflowRecovery.indexOf(
      "export async function recoverEarnWorkflowStartupState",
    ),
    workflowRecovery.indexOf(
      "/** Compatibility name for explicit restart recovery callers. */",
    ),
  );
  assert.equal(
    startupPass.match(/recoverRestoredTransactionOperations/gu)?.length,
    1,
  );
  assert.ok(
    startupPass.indexOf("recoverRestoredTransactionOperations") <
      startupPass.indexOf("listEarnWorkflowPendingSteps"),
  );
  assert.match(foregroundPass, /candidate\.id === chainId/u);
  assert.match(foregroundPass, /candidate\.chainId/u);
  assert.doesNotMatch(foregroundPass, /registry\.selected/u);
  assert.match(workflowRuntime, /notifyEarnWorkflowChanged\(\)/u);
});

test("Vault detail keeps its exact snapshot visible during same-route refresh", () => {
  const vaultDetail = readFileSync("app/vaults/[vaultId].tsx", "utf8");
  assert.match(vaultDetail, /const loadedVaultId = useRef/u);
  assert.match(
    vaultDetail,
    /const identityChanged = loadedVaultId\.current !== vaultId/u,
  );
  assert.match(
    vaultDetail,
    /if \(identityChanged\) \{\s*setSnapshot\(undefined\);\s*setResolved\(false\);/u,
  );
  assert.match(vaultDetail, /if \(identityChanged\) setSnapshot\(undefined\)/u);
});
