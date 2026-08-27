import assert from "node:assert/strict";
import test from "node:test";

import type { TransactionInspectorLocalFacts } from "../domain/transactionInspector";
import { createSecretAccount } from "../domain/account";
import { createContact } from "../domain/contact";
import {
  activityCounterpartyContactAction,
  activityExplorerTransactionUrl,
  activityTransferCounterparty,
} from "./activityDetailConvenience";

const sender = "0x0000000000000000000000000000000000000001";
const recipient = "0x0000000000000000000000000000000000000002";
const token = "0x0000000000000000000000000000000000000003";
const hash = `0x${"ab".repeat(32)}`;

function local(
  kind: TransactionInspectorLocalFacts["kind"],
): TransactionInspectorLocalFacts {
  return {
    kind,
    profile:
      kind === "erc20-transfer"
        ? "erc20-transfer-type2-v1"
        : kind === "native-transfer"
          ? "native-transfer-type2-v1"
          : "single-contract-call-type2-v1",
    chainId: "eip155:1",
    from: sender,
    to: kind === "erc20-transfer" ? token : recipient,
    nativeValueBaseUnits: 0n,
    nonce: 0n,
    gasLimit: 21_000n,
    maxFeePerGas: 1n,
    maxPriorityFeePerGas: 1n,
    maxFeeReserveBaseUnits: 21_000n,
    transactionHash: hash as `0x${string}`,
    createdAt: 1,
    updatedAt: 1,
    calldataByteCount: 0,
    calldataSelector: null,
    erc20:
      kind === "erc20-transfer"
        ? { tokenContract: token, recipient, amountBaseUnits: 1n }
        : null,
  };
}

test("offers only the true counterparty of native and token transfers", () => {
  assert.equal(
    activityTransferCounterparty(local("native-transfer")),
    recipient,
  );
  assert.equal(
    activityTransferCounterparty(local("erc20-transfer")),
    recipient,
  );
  assert.equal(activityTransferCounterparty(local("contract-call")), undefined);
  assert.equal(
    activityTransferCounterparty({ ...local("native-transfer"), to: sender }),
    undefined,
  );
});

test("offers one useful contact action without duplicating Wren accounts or contacts", () => {
  const account = createSecretAccount({
    type: "private-key",
    address: recipient,
    vaultId: "00000000000000000000000000000001",
    derivationPath: null,
  });
  const contact = createContact({
    id: "contact:00000000000000000000000000000001",
    label: "Recipient",
    address: recipient,
    createdAt: 1,
    updatedAt: 1,
  });

  assert.deepEqual(
    activityCounterpartyContactAction(local("native-transfer"), [], []),
    { kind: "save", address: recipient },
  );
  assert.deepEqual(
    activityCounterpartyContactAction(local("native-transfer"), [], [contact]),
    { kind: "open", contactId: contact.id },
  );
  assert.equal(
    activityCounterpartyContactAction(
      local("native-transfer"),
      [account],
      [contact],
    ),
    undefined,
  );
});

test("builds an exact HTTPS explorer transaction URL and preserves base paths", () => {
  assert.equal(
    activityExplorerTransactionUrl("https://basescan.org/", hash),
    `https://basescan.org/tx/${hash}`,
  );
  assert.equal(
    activityExplorerTransactionUrl("https://blockscout.com/xdai/mainnet", hash),
    `https://blockscout.com/xdai/mainnet/tx/${hash}`,
  );
  assert.equal(
    activityExplorerTransactionUrl("http://example.test", hash),
    undefined,
  );
  assert.equal(
    activityExplorerTransactionUrl("https://example.test", "0x12"),
    undefined,
  );
});
