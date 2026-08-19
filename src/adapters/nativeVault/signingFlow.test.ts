import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { getBytes, Wallet } from "ethers";

import { createSecretAccount } from "../../domain/account";
import { createEip712Review } from "../../domain/eip712";
import { createPersonalSignReview } from "../../domain/personalSign";
import {
  decodeEip712V4SignResult,
  decodePersonalSignResult,
  normalizeEip712V4SignRequest,
  normalizePersonalSignRequest,
} from "./signingFlow";

const now = 1_800_000_000;
const vaultId = "01".repeat(16);
const address = `0x${"ab".repeat(20)}`;
const account = createSecretAccount({
  type: "seed",
  vaultId,
  address,
  derivationPath: "m/44'/60'/0'/0/0",
});
const review = createPersonalSignReview(
  {
    identity: `${"a".repeat(64)}:7`,
    chainId: "eip155:1",
    selectedAddress: address,
    params: ["hello", address],
    requester: { label: "Example", url: "https://example.com" },
    expiresAt: now + 60,
  },
  now,
);

describe("native personal_sign boundary", () => {
  test("normalizes only public reviewed fields", () => {
    assert.deepEqual(normalizePersonalSignRequest(account, review, now), {
      kind: "personalSign",
      identity: review.identity,
      vaultId,
      accountType: "seed",
      address,
      derivationPath: "m/44'/60'/0'/0/0",
      chainId: "eip155:1",
      expiresAt: now + 60,
      requesterLabel: "Example",
      requesterUrl: "https://example.com/",
      messageHex: "0x68656c6c6f",
    });
    assert.equal(
      Object.isFrozen(normalizePersonalSignRequest(account, review, now)),
      true,
    );
  });

  test("rejects account and reviewed-byte mismatches", () => {
    assert.throws(() =>
      normalizePersonalSignRequest(
        { ...account, address: `0x${"cd".repeat(20)}` },
        review,
        now,
      ),
    );
    assert.throws(() =>
      normalizePersonalSignRequest(
        account,
        {
          ...review,
          messageHex: "0xABCDEF",
        },
        now,
      ),
    );
    assert.throws(() =>
      normalizePersonalSignRequest(
        account,
        {
          ...review,
          requester: { ...review.requester, verified: true as false },
        },
        now,
      ),
    );
    assert.throws(() =>
      normalizePersonalSignRequest(
        account,
        {
          ...review,
          chainId: `eip155:${1n << 256n}`,
        },
        now,
      ),
    );
    assert.throws(() =>
      normalizePersonalSignRequest(
        account,
        {
          ...review,
          requester: {
            label: "Example",
            url: "https://user:password@example.com",
            verified: false,
          },
        },
        now,
      ),
    );
    assert.throws(() =>
      normalizePersonalSignRequest(
        account,
        {
          ...review,
          requester: {
            label: "Trusted\u202Eapp",
            verified: false,
          },
        },
        now,
      ),
    );
  });

  test("rejects stale reviews and preserves the account derivation path", () => {
    assert.throws(() =>
      normalizePersonalSignRequest(account, review, now + 60),
    );
    assert.throws(() =>
      normalizePersonalSignRequest(
        account,
        { ...review, expiresAt: now + 15 * 60 + 1 },
        now,
      ),
    );

    const indexedAccount = createSecretAccount({
      ...account,
      derivationPath: "m/44'/60'/0'/0/7",
    });
    assert.equal(
      normalizePersonalSignRequest(indexedAccount, review, now).derivationPath,
      "m/44'/60'/0'/0/7",
    );
  });

  test("decodes canonical terminal outcomes and verifies the signer", async () => {
    const wallet = new Wallet(`0x${"01".repeat(32)}`);
    const signerAccount = createSecretAccount({
      type: "private-key",
      vaultId,
      address: wallet.address,
      derivationPath: null,
    });
    const signerReview = createPersonalSignReview(
      {
        identity: review.identity,
        chainId: "eip155:1",
        selectedAddress: wallet.address,
        params: ["hello", wallet.address.toLowerCase()],
        requester: { label: "Example", url: "https://example.com" },
        expiresAt: now + 60,
      },
      now,
    );
    const request = normalizePersonalSignRequest(
      signerAccount,
      signerReview,
      now,
    );
    const signature = await wallet.signMessage(getBytes(request.messageHex));
    assert.deepEqual(
      decodePersonalSignResult(request, {
        outcome: "signed",
        identity: request.identity,
        signature,
      }),
      { outcome: "signed", identity: request.identity, signature },
    );
    const wrongSigner = new Wallet(`0x${"02".repeat(32)}`);
    const wrongSignature = await wrongSigner.signMessage(
      getBytes(request.messageHex),
    );
    assert.throws(() =>
      decodePersonalSignResult(request, {
        outcome: "signed",
        identity: request.identity,
        signature: wrongSignature,
      }),
    );
    for (const outcome of ["rejected", "expired", "interrupted"] as const) {
      assert.deepEqual(
        decodePersonalSignResult(request, {
          outcome,
          identity: request.identity,
        }),
        { outcome, identity: request.identity },
      );
    }
  });

  test("fails closed on identity, signature, and extra-field corruption", () => {
    const request = normalizePersonalSignRequest(account, review, now);
    assert.throws(() =>
      decodePersonalSignResult(request, {
        outcome: "signed",
        identity: "wrong",
        signature: `0x${"11".repeat(64)}1b`,
      }),
    );
    assert.throws(() =>
      decodePersonalSignResult(request, {
        outcome: "signed",
        identity: review.identity,
        signature: `0x${"11".repeat(65)}`,
      }),
    );
    assert.throws(() =>
      decodePersonalSignResult(request, {
        outcome: "rejected",
        identity: review.identity,
        digest: "must never be accepted",
      }),
    );
    const accessorResult = Object.create(null) as Record<string, unknown>;
    Object.defineProperties(accessorResult, {
      outcome: { enumerable: true, get: () => "rejected" },
      identity: { enumerable: true, value: review.identity },
    });
    assert.throws(() => decodePersonalSignResult(request, accessorResult));
  });
});

describe("native EIP-712 V4 boundary", () => {
  const wallet = new Wallet(`0x${"03".repeat(32)}`);
  const signerAccount = createSecretAccount({
    type: "seed",
    vaultId,
    address: wallet.address,
    derivationPath: "m/44'/60'/1'/0/7",
  });
  const typedData = JSON.stringify({
    types: {
      EIP712Domain: [
        { name: "name", type: "string" },
        { name: "chainId", type: "uint256" },
        { name: "verifyingContract", type: "address" },
      ],
      Permit: [
        { name: "owner", type: "address" },
        { name: "value", type: "uint256" },
      ],
    },
    primaryType: "Permit",
    domain: {
      name: "Example",
      chainId: "1",
      verifyingContract: `0x${"11".repeat(20)}`,
    },
    message: { owner: wallet.address, value: "7" },
  });
  const typedReview = createEip712Review(
    {
      identity: `${"b".repeat(64)}:9`,
      chainId: "eip155:1",
      selectedAddress: wallet.address,
      params: [wallet.address.toLowerCase(), typedData],
      requester: { label: "Example", url: "https://example.com" },
      expiresAt: now + 60,
    },
    now,
  );

  test("normalizes only exact public provenance and typed JSON bytes", () => {
    assert.deepEqual(
      normalizeEip712V4SignRequest(signerAccount, typedReview, now),
      {
        kind: "eip712V4",
        identity: typedReview.identity,
        vaultId,
        accountType: "seed",
        address: wallet.address.toLowerCase(),
        derivationPath: "m/44'/60'/1'/0/7",
        chainId: "eip155:1",
        expiresAt: now + 60,
        requesterLabel: "Example",
        requesterUrl: "https://example.com/",
        typedDataHex: typedReview.typedDataHex,
      },
    );
    assert.equal(
      Object.isFrozen(
        normalizeEip712V4SignRequest(signerAccount, typedReview, now),
      ),
      true,
    );
  });

  test("rejects stale, mismatched, uppercase, and length-forged reviews", () => {
    assert.throws(() =>
      normalizeEip712V4SignRequest(signerAccount, typedReview, now + 60),
    );
    assert.throws(() =>
      normalizeEip712V4SignRequest(
        signerAccount,
        { ...typedReview, address },
        now,
      ),
    );
    assert.throws(() =>
      normalizeEip712V4SignRequest(
        signerAccount,
        { ...typedReview, typedDataHex: "0X0102", byteLength: 2 },
        now,
      ),
    );
    assert.throws(() =>
      normalizeEip712V4SignRequest(
        signerAccount,
        { ...typedReview, byteLength: typedReview.byteLength + 1 },
        now,
      ),
    );
    assert.throws(() =>
      normalizeEip712V4SignRequest(
        signerAccount,
        { ...typedReview, digest: `0x${"AB".repeat(32)}` },
        now,
      ),
    );
  });

  test("verifies terminal signatures against the admitted digest and signer", () => {
    const request = normalizeEip712V4SignRequest(
      signerAccount,
      typedReview,
      now,
    );
    const signature = wallet.signingKey.sign(typedReview.digest).serialized;
    assert.deepEqual(
      decodeEip712V4SignResult(request, typedReview.digest, {
        outcome: "signed",
        identity: request.identity,
        signature,
      }),
      { outcome: "signed", identity: request.identity, signature },
    );
    const wrongSignature = new Wallet(`0x${"04".repeat(32)}`).signingKey.sign(
      typedReview.digest,
    ).serialized;
    assert.throws(() =>
      decodeEip712V4SignResult(request, typedReview.digest, {
        outcome: "signed",
        identity: request.identity,
        signature: wrongSignature,
      }),
    );
    assert.throws(() =>
      decodeEip712V4SignResult(request, `0x${"AB".repeat(32)}`, {
        outcome: "rejected",
        identity: request.identity,
      }),
    );
    for (const outcome of ["rejected", "expired", "interrupted"] as const) {
      assert.deepEqual(
        decodeEip712V4SignResult(request, typedReview.digest, {
          outcome,
          identity: request.identity,
        }),
        { outcome, identity: request.identity },
      );
    }
  });
});
