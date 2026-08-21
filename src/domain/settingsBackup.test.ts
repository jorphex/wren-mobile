import assert from "node:assert/strict";
import { test } from "node:test";

import {
  MAX_WREN_MOBILE_SETTINGS_EXPORT_BYTES,
  createWrenMobileSettingsRestoreRequest,
  parseWrenMobileSettingsExport,
  previewWrenMobileSettingsRestore,
  revalidateWrenMobileSettingsRestoreRequest,
  serializeWrenMobileSettingsExport,
} from "./settingsBackup";

const revision = `wren-mobile-settings-target-v1:${"a".repeat(64)}`;

const archive = {
  format: "wren-mobile-settings-export",
  version: 1,
  exportedAtMs: 7,
  settings: {
    balancePrivacy: "hidden",
    appPrivacyCover: "on",
    transactionNotifications: "on",
    enabledBuiltInChainIds: ["eip155:10", "eip155:1"],
    selectedBuiltInChainId: "eip155:10",
  },
} as const;

const target = {
  revision,
  builtInChainIds: ["eip155:137", "eip155:10", "eip155:1"],
  enabledBuiltInChainIds: ["eip155:1"],
  selectedChainId: "eip155:1",
  balancePrivacy: "visible",
  appPrivacyCover: "off",
  transactionNotifications: "off",
} as const;

test("Wren mobile settings export is deterministic and has a fixed allowlist", () => {
  const text = serializeWrenMobileSettingsExport(archive);
  assert.equal(
    text,
    '{"format":"wren-mobile-settings-export","version":1,"exportedAtMs":7,"settings":{"balancePrivacy":"hidden","appPrivacyCover":"on","transactionNotifications":"on","enabledBuiltInChainIds":["eip155:1","eip155:10"],"selectedBuiltInChainId":"eip155:10"}}\n',
  );
  assert.deepEqual(parseWrenMobileSettingsExport(text), {
    ...archive,
    settings: {
      ...archive.settings,
      enabledBuiltInChainIds: ["eip155:1", "eip155:10"],
    },
  });
  assert.doesNotMatch(
    text,
    /account|vault|secret|cipher|rpc|endpoint|walletconnect|outbox|activity|earn|contact/iu,
  );
});

test("settings export rejects noncanonical JSON, unapproved fields, bad chain selection, and size abuse", () => {
  const canonical = serializeWrenMobileSettingsExport(archive);
  const canonicalWithoutNewline = canonical.trimEnd();
  for (const source of [
    canonicalWithoutNewline,
    '{"format":"wren-mobile-settings-export","version":1,"exportedAtMs":7,"settings":{"balancePrivacy":"hidden","appPrivacyCover":"on","transactionNotifications":"on","enabledBuiltInChainIds":["eip155:1","eip155:10"],"selectedBuiltInChainId":"eip155:10","endpoint":"https://not-allowed.example"}}\n',
    '{"format":"wren-mobile-settings-export","version":1,"exportedAtMs":7,"settings":{"balancePrivacy":"hidden","appPrivacyCover":"on","transactionNotifications":"on","enabledBuiltInChainIds":["eip155:1"],"selectedBuiltInChainId":"eip155:10"}}\n',
    "x".repeat(MAX_WREN_MOBILE_SETTINGS_EXPORT_BYTES + 1),
  ]) {
    assert.throws(() => parseWrenMobileSettingsExport(source));
  }
});

test("preview makes merge and replace network effects explicit without custom-chain data", () => {
  const merge = previewWrenMobileSettingsRestore(archive, target, "merge");
  assert.deepEqual(merge, {
    status: "ready",
    mode: "merge",
    targetRevision: revision,
    exportedAtMs: 7,
    settings: {
      ...archive.settings,
      enabledBuiltInChainIds: ["eip155:1", "eip155:10"],
    },
    changes: {
      balancePrivacy: true,
      appPrivacyCover: true,
      transactionNotifications: true,
      enableBuiltInChainIds: ["eip155:10"],
      disableBuiltInChainIds: [],
      selectedChain: true,
    },
  });
  const replace = previewWrenMobileSettingsRestore(
    {
      ...archive,
      settings: {
        ...archive.settings,
        enabledBuiltInChainIds: ["eip155:10"],
        selectedBuiltInChainId: "eip155:10",
      },
    },
    target,
    "replace",
  );
  assert.equal(replace.status, "ready");
  if (replace.status !== "ready") throw new Error("expected ready preview");
  assert.deepEqual(replace.changes, {
    balancePrivacy: true,
    appPrivacyCover: true,
    transactionNotifications: true,
    enableBuiltInChainIds: ["eip155:10"],
    disableBuiltInChainIds: ["eip155:1"],
    selectedChain: true,
  });
});

test("unsupported built-ins cannot enter the atomic restore request", () => {
  const unsupported = {
    ...archive,
    settings: {
      ...archive.settings,
      enabledBuiltInChainIds: ["eip155:8453"],
      selectedBuiltInChainId: "eip155:8453",
    },
  };
  assert.deepEqual(
    previewWrenMobileSettingsRestore(unsupported, target, "merge"),
    {
      status: "unsupported-built-in-chains",
      mode: "merge",
      targetRevision: revision,
      exportedAtMs: 7,
      unsupportedBuiltInChainIds: ["eip155:8453"],
    },
  );
  assert.throws(() =>
    createWrenMobileSettingsRestoreRequest(unsupported, target, "merge"),
  );
});

test("restore request is a narrow, revalidated capability", () => {
  const request = createWrenMobileSettingsRestoreRequest(
    archive,
    target,
    "merge",
  );
  assert.deepEqual(
    revalidateWrenMobileSettingsRestoreRequest(request),
    request,
  );
  assert.throws(() =>
    revalidateWrenMobileSettingsRestoreRequest({
      ...request,
      rawExport: serializeWrenMobileSettingsExport(archive),
    }),
  );
});
