import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { keccak256, toUtf8Bytes, Transaction } from "ethers";

import {
  Eip1559FeeEditError,
  MAX_EIP1559_FEE_EDIT_FEE_PER_GAS,
  prepareEip1559FeeEdit,
  revalidateEip1559FeeEditPreparation,
  type Eip1559FeeEditSourceProfile,
} from "./eip1559FeeEdit";

const SIGNER = "0x000000000000000000000000000000000000dEaD";
const TARGET = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
const NOW = 1_700_000_000_000;

function framedFingerprint(fields: readonly string[]): `0x${string}` {
  const encoded = fields.map((field) => toUtf8Bytes(field));
  const length = encoded.reduce((total, field) => total + field.length + 4, 0);
  const framed = new Uint8Array(length);
  const view = new DataView(framed.buffer);
  let offset = 0;
  for (const field of encoded) {
    view.setUint32(offset, field.length, false);
    offset += 4;
    framed.set(field, offset);
    offset += field.length;
  }
  return keccak256(framed) as `0x${string}`;
}

function calldata(profile: Eip1559FeeEditSourceProfile): `0x${string}` {
  if (profile === "native-transfer-type2-v1") return "0x";
  if (profile === "erc20-transfer-type2-v1") {
    return `0xa9059cbb${TARGET.slice(2).toLowerCase().padStart(64, "0")}${"1".padStart(64, "0")}`;
  }
  return "0x1234";
}

function unsigned(
  profile: Eip1559FeeEditSourceProfile,
  overrides: Record<string, unknown> = {},
): `0x02${string}` {
  return Transaction.from({
    type: 2,
    chainId: 1,
    nonce: 7,
    to: TARGET,
    value: profile === "native-transfer-type2-v1" ? 5n : 0n,
    data: calldata(profile),
    gasLimit: 45_000n,
    maxFeePerGas: 100n,
    maxPriorityFeePerGas: 10n,
    accessList: [],
    ...overrides,
  }).unsignedSerialized as `0x02${string}`;
}

function source(
  profile: Eip1559FeeEditSourceProfile = "native-transfer-type2-v1",
  overrides: Record<string, unknown> = {},
) {
  return {
    operationId: `txop:${"a".repeat(32)}`,
    profile,
    chainId: "eip155:1",
    configFingerprint: `0x${"b".repeat(64)}`,
    preflightFingerprint: `0x${"c".repeat(64)}`,
    signerId: `local:${"d".repeat(32)}:${SIGNER.toLowerCase()}`,
    signerAddress: SIGNER,
    unsignedTransaction: unsigned(profile),
    state: "reviewing",
    createdAt: NOW - 1,
    updatedAt: NOW,
    ...overrides,
  };
}

function input(
  profile: Eip1559FeeEditSourceProfile = "native-transfer-type2-v1",
  overrides: Record<string, unknown> = {},
) {
  return {
    source: source(profile),
    fees: { maxFeePerGas: 150n, maxPriorityFeePerGas: 25n },
    observedAtMs: NOW,
    expiresAtMs: NOW + 60_000,
    ...overrides,
  };
}

function expectCode(
  code: Eip1559FeeEditError["code"],
  operation: () => unknown,
): void {
  assert.throws(
    operation,
    (error) => error instanceof Eip1559FeeEditError && error.code === code,
  );
}

describe("EIP-1559 pre-submission fee editing preparation", () => {
  for (const profile of [
    "native-transfer-type2-v1",
    "single-contract-call-type2-v1",
    "erc20-transfer-type2-v1",
  ] as const) {
    test(`binds a ${profile} reviewing source and changes only its fee pair`, () => {
      const prepared = prepareEip1559FeeEdit(input(profile));
      assert.equal(prepared.confirmable, false);
      assert.equal(prepared.signable, false);
      assert.equal(prepared.broadcastable, false);
      assert.equal(prepared.fees.policy, "user-override");
      assert.equal(prepared.fees.maxBaseFeePerGas, 125n);
      assert.equal(prepared.source.profile, profile);
      for (const field of [
        "chainId",
        "nonce",
        "to",
        "value",
        "data",
        "gasLimit",
      ] as const) {
        assert.equal(prepared.edited[field], prepared.original[field]);
      }
      assert.notEqual(
        prepared.edited.unsignedSerialized,
        prepared.original.unsignedSerialized,
      );
      const decoded = Transaction.from(prepared.edited.unsignedSerialized);
      assert.equal(decoded.maxFeePerGas, 150n);
      assert.equal(decoded.maxPriorityFeePerGas, 25n);
      assert.equal(
        prepared.edited.fingerprint,
        framedFingerprint([
          "wren.eip1559-fee-edit.transaction.v1",
          prepared.edited.chainId,
          prepared.edited.nonce.toString(),
          prepared.edited.to ?? "",
          prepared.edited.value.toString(),
          prepared.edited.data,
          prepared.edited.gasLimit.toString(),
          prepared.edited.maxFeePerGas.toString(),
          prepared.edited.maxPriorityFeePerGas.toString(),
          "access-list:empty",
          prepared.edited.unsignedSerialized,
        ]),
      );
      assert.deepEqual(revalidateEip1559FeeEditPreparation(prepared), prepared);
      assert.ok(Object.isFrozen(prepared));
      assert.ok(Object.isFrozen(prepared.source));
      assert.ok(Object.isFrozen(prepared.edited.accessList));
    });
  }

  test("keeps a zero-value ERC-20 source editable", () => {
    const data =
      `0xa9059cbb${TARGET.slice(2).toLowerCase().padStart(64, "0")}${"0".repeat(64)}` as const;
    const prepared = prepareEip1559FeeEdit(
      input("erc20-transfer-type2-v1", {
        source: source("erc20-transfer-type2-v1", {
          unsignedTransaction: unsigned("erc20-transfer-type2-v1", { data }),
        }),
      }),
    );
    assert.equal(prepared.original.data, data);
    assert.equal(prepared.edited.data, data);
  });

  test("admits zero-value Base native edits and fee-bound Base contract calls", () => {
    const zeroBaseSource = source("native-transfer-type2-v1", {
      chainId: "eip155:8453",
      unsignedTransaction: unsigned("native-transfer-type2-v1", {
        chainId: 8453,
        value: 0n,
      }),
    });
    const prepared = prepareEip1559FeeEdit(
      input("native-transfer-type2-v1", { source: zeroBaseSource }),
    );
    assert.equal(prepared.original.chainId, "eip155:8453");
    assert.equal(prepared.original.value, 0n);

    const contractCall = prepareEip1559FeeEdit(
      input("single-contract-call-type2-v1", {
        source: source("single-contract-call-type2-v1", {
          chainId: "eip155:8453",
          unsignedTransaction: unsigned("single-contract-call-type2-v1", {
            chainId: 8453,
          }),
        }),
      }),
    );
    assert.equal(contractCall.original.chainId, "eip155:8453");
  });

  test("allows a zero priority fee but requires a positive, bounded max fee", () => {
    const prepared = prepareEip1559FeeEdit(
      input("native-transfer-type2-v1", {
        fees: { maxFeePerGas: 1n, maxPriorityFeePerGas: 0n },
      }),
    );
    assert.equal(prepared.fees.maxBaseFeePerGas, 1n);
    for (const fees of [
      { maxFeePerGas: 0n, maxPriorityFeePerGas: 0n },
      { maxFeePerGas: 1n, maxPriorityFeePerGas: 2n },
      {
        maxFeePerGas: MAX_EIP1559_FEE_EDIT_FEE_PER_GAS + 1n,
        maxPriorityFeePerGas: 1n,
      },
      { maxFeePerGas: 2n, maxPriorityFeePerGas: -1n },
      { maxFeePerGas: "2", maxPriorityFeePerGas: 1n },
    ]) {
      expectCode("invalid-fees", () =>
        prepareEip1559FeeEdit(input("native-transfer-type2-v1", { fees })),
      );
    }
    expectCode("fees-unchanged", () =>
      prepareEip1559FeeEdit(
        input("native-transfer-type2-v1", {
          fees: { maxFeePerGas: 100n, maxPriorityFeePerGas: 10n },
        }),
      ),
    );
  });

  test("admits only a current reviewing type-2 profile and its exact source revision", () => {
    expectCode("source-not-reviewing", () =>
      prepareEip1559FeeEdit(
        input("native-transfer-type2-v1", {
          source: source("native-transfer-type2-v1", { state: "signed" }),
        }),
      ),
    );
    for (const profile of [
      "earn-workflow-contract-call-type2-v1",
      "eip7702-self-revocation-type4-v1",
      "legacy-transfer-v1",
      "blob-type3-v1",
    ]) {
      expectCode("unsupported-profile", () =>
        prepareEip1559FeeEdit({
          ...input(),
          source: { ...source(), profile },
        }),
      );
    }
    expectCode("invalid-source", () =>
      prepareEip1559FeeEdit({
        ...input(),
        source: {
          ...source(),
          signerId: `local:${"d".repeat(32)}:0x${"1".repeat(40)}`,
        },
      }),
    );
    expectCode("invalid-source", () =>
      prepareEip1559FeeEdit({
        ...input(),
        source: { ...source(), chainId: "eip155:11155111" },
      }),
    );
    expectCode("invalid-source", () =>
      prepareEip1559FeeEdit({
        ...input(),
        source: { ...source(), unsignedTransaction: `0x01${"00".repeat(20)}` },
      }),
    );
    expectCode("invalid-source", () =>
      prepareEip1559FeeEdit({
        ...input(),
        source: { ...source(), extra: true },
      }),
    );
  });

  test("enforces source-profile payload rules and rejects access lists", () => {
    expectCode("invalid-source", () =>
      prepareEip1559FeeEdit({
        ...input(),
        source: {
          ...source(),
          unsignedTransaction: unsigned("native-transfer-type2-v1", {
            data: "0x12",
          }),
        },
      }),
    );
    expectCode("invalid-source", () =>
      prepareEip1559FeeEdit(
        input("erc20-transfer-type2-v1", {
          source: source("erc20-transfer-type2-v1", {
            unsignedTransaction: unsigned("erc20-transfer-type2-v1", {
              data: "0xa9059cbb",
            }),
          }),
        }),
      ),
    );
    expectCode("invalid-source", () =>
      prepareEip1559FeeEdit({
        ...input(),
        source: {
          ...source(),
          unsignedTransaction: unsigned("native-transfer-type2-v1", {
            accessList: [{ address: TARGET, storageKeys: [] }],
          }),
        },
      }),
    );
    expectCode("invalid-source", () =>
      prepareEip1559FeeEdit({
        ...input(),
        source: {
          ...source(),
          unsignedTransaction: unsigned("native-transfer-type2-v1", {
            value: (1n << 256n) - 1n,
          }),
        },
      }),
    );
  });

  test("uses one bounded lifetime anchored after the exact source revision", () => {
    for (const overrides of [
      { observedAtMs: NOW - 1 },
      { expiresAtMs: NOW },
      { expiresAtMs: NOW + 60_001 },
      { observedAtMs: 0 },
    ]) {
      expectCode("invalid-expiry", () =>
        prepareEip1559FeeEdit(input("native-transfer-type2-v1", overrides)),
      );
    }
    // Repository transaction-operation revisions are milliseconds. A value
    // near the Unix-epoch seconds range must not bypass the durable fence.
    expectCode("invalid-expiry", () =>
      prepareEip1559FeeEdit(
        input("native-transfer-type2-v1", {
          observedAtMs: NOW - 1,
          expiresAtMs: NOW + 59_999,
        }),
      ),
    );
    expectCode("invalid-source", () =>
      prepareEip1559FeeEdit({
        ...input(),
        source: {
          ...source(),
          updatedAt: 8_640_000_000_000_001,
        },
      }),
    );
  });

  test("binds source, exact input fees, timestamps, and derived bytes against tampering", () => {
    const prepared = prepareEip1559FeeEdit(input());
    const decoratedAccessList: unknown[] = [];
    Object.defineProperty(decoratedAccessList, Symbol("extra"), {
      value: true,
    });
    for (const tampered of [
      { ...prepared, sourceFingerprint: `0x${"e".repeat(64)}` },
      {
        ...prepared,
        fees: { ...prepared.fees, maxBaseFeePerGas: 124n },
      },
      {
        ...prepared,
        edited: { ...prepared.edited, gasLimit: prepared.edited.gasLimit + 1n },
      },
      {
        ...prepared,
        edited: { ...prepared.edited, accessList: decoratedAccessList },
      },
      { ...prepared, fingerprint: `0x${"f".repeat(64)}` },
      { ...prepared, signable: true },
    ]) {
      expectCode("invalid-preparation", () =>
        revalidateEip1559FeeEditPreparation(tampered),
      );
    }
  });

  test("rejects accessor and duplicate-shape inputs without evaluating them", () => {
    let read = false;
    const malicious = Object.defineProperty(
      {
        source: source(),
        fees: { maxFeePerGas: 150n, maxPriorityFeePerGas: 25n },
        expiresAtMs: NOW + 60_000,
      },
      "observedAtMs",
      {
        enumerable: true,
        get() {
          read = true;
          return NOW;
        },
      },
    );
    expectCode("invalid-shape", () => prepareEip1559FeeEdit(malicious));
    assert.equal(read, false);
    expectCode("invalid-shape", () =>
      prepareEip1559FeeEdit({ ...input(), extra: true }),
    );
  });
});
