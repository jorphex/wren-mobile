import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("account setup uses Perch flat rows with quiet hairline grouping", () => {
  const options = readFileSync(
    "src/components/accounts/AccountSetupOptions.tsx",
    "utf8",
  );
  const add = readFileSync("app/accounts/add.tsx", "utf8");

  assert.match(options, /<WrenListRow/u);
  assert.match(options, /leadingTreatment="flat"/u);
  assert.match(options, /borderTopColor: wrenColors\.separator/u);
  assert.match(options, /borderTopWidth: 1/u);
  assert.doesNotMatch(options, /WrenFilmFrame|WrenSunkenWell/u);
  assert.match(add, /importKeystoreAccount/u);
  assert.match(add, /vault\.status\.canImportKeystore/u);
  assert.match(add, /Import encrypted keystore/u);
  assert.match(add, /recoverInterruptedSecretAccount/u);
  assert.match(add, /vault\.recoverableVaultIds\[0\]/u);
  assert.match(add, /Continue wallet setup/u);
  assert.match(add, /selectCurrentAccount/u);
  assert.match(add, /withdrawAllSessionsForCurrentAccount/u);
  assert.match(add, /restoreCurrentAccount/u);
  assert.match(add, /router\.dismissTo\("\/"\)/u);
  assert.doesNotMatch(
    add,
    /outcome === "admitted"\) router\.replace\("\/accounts"\)/u,
  );
  assert.match(add, /The account was added, but Wren could not select it/u);
  assert.match(add, /Select new account/u);
  assert.match(add, /recoverableVaultId \? \(/u);
  assert.ok(
    add.indexOf("recoverableVaultId ? (") < add.indexOf('title="Create new"'),
  );
});
