import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("account setup uses one quiet grouped shared option language", () => {
  const options = readFileSync(
    "src/components/accounts/AccountSetupOptions.tsx",
    "utf8",
  );
  const add = readFileSync("app/accounts/add.tsx", "utf8");

  assert.match(options, /<WrenListRow/u);
  assert.match(options, /<WrenFilmFrame seed=\{title\.length\}>/u);
  assert.match(options, /<WrenSunkenWell>/u);
  assert.match(options, /optionSpaced: \{ marginTop: wrenSpace\[1\] \}/u);
  assert.doesNotMatch(options, /borderTopWidth/u);
  assert.match(add, /importKeystoreAccount/u);
  assert.match(add, /vault\.status\.canImportKeystore/u);
  assert.match(add, /Encrypted keystore/u);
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
