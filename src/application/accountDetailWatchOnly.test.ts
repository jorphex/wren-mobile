import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

const detail = readFileSync("app/accounts/[id].tsx", "utf8");
const button = readFileSync("src/components/WrenButton.tsx", "utf8");

test("watch-only account detail states its capability and uses the shared add-account route fence", () => {
  assert.match(detail, /Watch-only account\. It can't sign or send\./u);
  assert.match(detail, /label="Add an account you control"/u);
  assert.match(detail, /navigateOnce\("\/accounts\/add"\)/u);
  assert.doesNotMatch(detail, /ensResolution|save.*Ens|explorerUrl|openURL/u);
  const secretAction = detail.indexOf("function SeedVaultActions");
  assert.ok(secretAction > 0);
  assert.equal(
    detail.slice(0, secretAction).includes("useVaultLifecycle(database)"),
    false,
  );
  assert.match(
    detail,
    /detail\?\.account\.type === "seed"[\s\S]*?<SeedVaultActions/u,
  );
});

test("account removal keeps its generic domain module distinct from the native boundary", () => {
  assert.equal(existsSync("src/application/accountRemoval.native.ts"), false);
  const runtime = readFileSync(
    "src/application/accountRemovalRuntime.native.ts",
    "utf8",
  );
  assert.match(runtime, /from "\.\/accountRemovalNativeBoundary\.native"/u);
  assert.match(runtime, /from "\.\/accountRemoval"/u);
  assert.match(detail, /confirmLabel="Remove account"/u);
  assert.match(detail, /setRemovalReviewVisible\(true\)/u);
  assert.match(
    detail,
    /nextState !== "active"\) setRemovalReviewVisible\(false\)/u,
  );
  assert.match(detail, /It does not delete the vault or blockchain funds/u);
  assert.match(detail, /createDeferredAccountRegistryNotification/u);
  assert.match(detail, /requestIdleCallback\(registryNotification\.flush/u);
  assert.match(detail, /router\.dismissAll\(\)/u);
  assert.match(detail, /\}, wrenMotion\.page\)/u);
  assert.match(detail, /mounted\.current && !navigatingAway/u);
  assert.doesNotMatch(
    detail,
    /import \{[^}]*Alert[^}]*\} from "react-native"/u,
  );
});

test("account detail copies the full address with an accessible bounded confirmation", () => {
  assert.match(detail, /import \* as Clipboard from "expo-clipboard"/u);
  assert.match(
    detail,
    /Clipboard\.setStringAsync\(detail\.account\.address\)/u,
  );
  assert.match(detail, /accessibilityHint="Copies the full public address"/u);
  assert.match(detail, /addressCopied \? "Copied" : "Copy address"/u);
  assert.match(
    detail,
    /AccessibilityInfo\.announceForAccessibility\("Address copied"\)/u,
  );
  assert.equal(detail.includes("}, 1_800);"), true);
  assert.match(detail, /clearTimeout\(copyFeedbackTimer\.current\)/u);
  assert.match(button, /minHeight: wrenTargets\.action/u);
});

test("created-seed backup state lives on account detail instead of Wallet", () => {
  assert.match(detail, /isVaultBackupReminderVisible\(database, vaultId\)/u);
  assert.match(
    detail,
    /vaultLifecycle\.pendingBackupVaultIds\.includes\(vaultId\)/u,
  );
  assert.match(detail, /Recovery phrase backup unverified/u);
  assert.match(detail, /verifySeedBackup\(database, vaultId\)/u);
  assert.match(
    detail,
    /AccessibilityInfo\.announceForAccessibility\("Backup verified"\)/u,
  );
});

test("account detail renders only first-hop configured-RPC EIP-7702 awareness", () => {
  assert.match(
    detail,
    /useEip7702Awareness\(database, detail\?\.account\.id\)/u,
  );
  assert.match(detail, /if \(observation\.status === "none"\) return null/u);
  assert.match(detail, /Wren does not follow further delegations\./u);
  assert.match(detail, /This can also be a precompile\./u);
  assert.match(
    detail,
    /accessibilityRole="header" style=\{styles\.sectionTitle\}/u,
  );
  assert.match(detail, /name="alert"/u);
  assert.match(
    detail,
    /This address uses contract code on \$\{observation\.chainName\}\./u,
  );
  assert.match(
    detail,
    /Contract code can change how this account behaves on \$\{observation\.chainName\}\./u,
  );
  assert.match(detail, /Checked through configured RPC · unverified/u);
  assert.match(
    detail,
    /<Eip7702RevocationAction\s+accountId=\{account\.id\}\s+address=\{account\.address\}/u,
  );
  assert.match(
    detail,
    /executeAndSubmitEip7702Revocation\(\s+database,\s+\{\s+accountId,\s+address,/u,
  );
  assert.match(
    detail,
    /if \(!active\.current\) \{\s+cancelSecureExecution\(\);/u,
  );
  assert.match(detail, /cancelProductionTransactionExecution/u);
  assert.doesNotMatch(detail, /confirmLabel="Enter native review"/u);
  assert.match(detail, /label="Remove delegation"/u);
  assert.match(detail, /pathname: "\/activity\/\[operationId\]"/u);
  assert.match(detail, /title="Delegation not removed"/u);
  assert.doesNotMatch(detail, /Alert\.alert/u);
  assert.match(detail, /vault\.status\.canRevokeEip7702 !== true/u);
  assert.match(
    detail,
    /copied \? "Delegate address copied" : "Copy delegate address"/u,
  );
  assert.match(detail, /compactAddress\(observation\.delegate\)/u);
  assert.match(detail, /Clipboard\.setStringAsync\(observation\.delegate\)/u);
  assert.match(
    detail,
    /AccessibilityInfo\.announceForAccessibility\("Delegate address copied"\)/u,
  );
  assert.doesNotMatch(
    detail,
    /Revoke delegation|revokeEip7702|Delegation removed/u,
  );
  assert.match(detail, /minHeight: wrenTargets\.action/u);
});
