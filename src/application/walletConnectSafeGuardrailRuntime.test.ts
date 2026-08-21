import assert from "node:assert/strict";
import { test } from "node:test";

import { createDappGuardrailSessionScopeId } from "../domain/dappGuardrail";
import {
  createWalletConnectSafeGuardrailRuntime,
  createWalletConnectTransactionGuardrailIntent,
} from "./walletConnectSafeGuardrailRuntime";

const topic = "a".repeat(64);

test("projects only exact ERC-20 calldata and marks opaque contract fields unverifiable", () => {
  const transfer = createWalletConnectTransactionGuardrailIntent({
    to: "0x0000000000000000000000000000000000000002",
    value: "0x0",
    data: "0xa9059cbb00000000000000000000000000000000000000000000000000000000000000030000000000000000000000000000000000000000000000000000000000000007",
  });
  assert.deepEqual(transfer.tokenAmounts, [
    { token: "0x0000000000000000000000000000000000000002", amount: "7" },
  ]);
  assert.deepEqual(transfer.unverifiable, []);

  const opaque = createWalletConnectTransactionGuardrailIntent({
    to: "0x0000000000000000000000000000000000000002",
    value: "0x1",
    data: "0xdeadbeef",
  });
  assert.deepEqual(opaque.targets, [
    "0x0000000000000000000000000000000000000002",
  ]);
  assert.deepEqual(opaque.unverifiable, ["token-amounts", "spenders"]);

  const checksummed = createWalletConnectTransactionGuardrailIntent({
    to: "0xbBbBBBBbbBBBbbbBbbBbbbbBBbBbbbbBbBbbBBbB",
    value: "0x0",
  });
  assert.deepEqual(checksummed.targets, [
    "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  ]);
  assert.throws(() =>
    createWalletConnectTransactionGuardrailIntent({
      to: "0x0000000000000000000000000000000000000002",
      data: "0xabc",
    }),
  );
});

test("cancels both operation families before one paired local deletion", async () => {
  const events: string[] = [];
  const runtime = createWalletConnectSafeGuardrailRuntime({
    safeMethods: {
      resolve: async () => {
        throw new Error("not used");
      },
      approve: async () => true,
      reject: async () => false,
      async cancelForSessionScope(scope: unknown) {
        events.push(`safe:${scope}`);
        return 1;
      },
      async cancelAll() {
        return 0;
      },
    } as never,
    guardrails: {
      cancelForSessionScopes(scopes: readonly string[]) {
        events.push(`guardrail:${scopes[0]}`);
        return 1;
      },
    } as never,
    revocations: {
      async removeForSessionScopesAtomically(scopes) {
        events.push(`delete:${scopes[0]}`);
      },
    },
    presenter: {
      presentSafeMethodReview: () => undefined,
      presentGuardrailWarning: () => undefined,
    },
  });
  const scope = createDappGuardrailSessionScopeId(topic);
  await runtime.cancelForTopics([topic]);
  await runtime.deleteForTopics([topic]);
  assert.deepEqual(events, [
    `guardrail:${scope}`,
    `safe:${scope}`,
    `delete:${scope}`,
  ]);
});
