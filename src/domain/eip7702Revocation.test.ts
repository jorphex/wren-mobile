import assert from "node:assert/strict";
import test from "node:test";

import {
  computeAddress,
  hashAuthorization,
  SigningKey,
  Transaction,
  ZeroAddress,
} from "ethers";

import { createSecretAccount } from "./account";
import { DEFAULT_EVM_CHAINS } from "./chain";
import {
  createEip7702RevocationPreflight,
  createEip7702RevocationSigningRequest,
  EIP7702_REVOCATION_INTRINSIC_GAS,
  verifyEip7702RevocationSigningResult,
} from "./eip7702Revocation";

const KEY = new SigningKey(`0x${"11".repeat(32)}`);
const ADDRESS = computeAddress(KEY.publicKey);

function fixture() {
  const account = createSecretAccount({
    type: "private-key",
    address: ADDRESS,
    vaultId: "11".repeat(16),
    derivationPath: null,
  });
  return createEip7702RevocationPreflight({
    signer: account,
    chain: DEFAULT_EVM_CHAINS[0]!,
    configFingerprint: `0x${"22".repeat(32)}`,
    anchorNumber: 100n,
    anchorHash: `0x${"33".repeat(32)}`,
    authorityCode: `0xef0100${"44".repeat(20)}`,
    delegateCode: "0x6000",
    anchoredBalance: 10n ** 18n,
    pendingBalance: 10n ** 18n,
    nonce: 7n,
    gasLimit: EIP7702_REVOCATION_INTRINSIC_GAS,
    maxFeePerGas: 2_000_000_000n,
    maxPriorityFeePerGas: 1_000_000_000n,
    simulationSucceeded: true,
    observedAtMs: 1_000,
    expiresAtMs: 61_000,
  });
}

test("builds the exact self-revocation nonce and template contract", () => {
  const preflight = fixture();
  // This deterministic delegated-account fixture is deliberately a marker,
  // not an arbitrary contract code assumption. The configured RPC preflight
  // must bind this exact first delegate before native review may open.
  assert.equal(preflight.evidence.currentDelegate, `0x${"44".repeat(20)}`);
  assert.equal(preflight.transaction.nonce, 7n);
  assert.equal(preflight.transaction.authorizationNonce, 8n);
  assert.equal(preflight.transaction.expectedFinalNonce, 9n);
  assert.equal(preflight.transaction.authorizationAddress, ZeroAddress);
  const template = Transaction.from(preflight.transaction.templateSerialized);
  assert.equal(template.type, 4);
  assert.equal(template.signature, null);
  assert.equal(template.to, preflight.signer.address);
  assert.equal(template.authorizationList?.length, 1);
  assert.equal(template.authorizationList?.[0]?.address, ZeroAddress);
});

test("verifies both the authorization and outer selected signer", () => {
  const preflight = fixture();
  const request = createEip7702RevocationSigningRequest(
    preflight,
    `txop:${"55".repeat(16)}`,
    2_000,
  );
  const auth = {
    address: ZeroAddress,
    chainId: 1n,
    nonce: 8n,
  };
  const authorization = {
    ...auth,
    signature: KEY.sign(hashAuthorization(auth)),
  };
  const tx = Transaction.from({
    type: 4,
    chainId: 1n,
    nonce: 7,
    to: request.signer.address,
    value: 0n,
    data: "0x",
    gasLimit: EIP7702_REVOCATION_INTRINSIC_GAS,
    maxFeePerGas: 2_000_000_000n,
    maxPriorityFeePerGas: 1_000_000_000n,
    accessList: [],
    authorizationList: [authorization],
  });
  tx.signature = KEY.sign(tx.unsignedHash);
  const result = verifyEip7702RevocationSigningResult(
    request,
    {
      outcome: "signed",
      phase: "signed-eip7702-revocation-evidence",
      profile: "eip7702-self-revocation-type4-v1",
      broadcastable: false,
      operationId: request.operationId,
      identity: request.operationId,
      rawTransaction: tx.serialized,
      transactionHash: tx.hash,
      preflightFingerprint: request.preflightFingerprint,
      recoveredSigner: request.signer.address,
      evidenceExpiresAtMs: request.evidenceExpiresAtMs,
    },
    () => 3_000,
  );
  assert.equal(result.outcome, "signed");
});

test("rejects nondelegated authority and unstable fee coverage", () => {
  const preflight = fixture();
  assert.throws(() =>
    createEip7702RevocationPreflight({
      signer: preflight.signer,
      chain: preflight.chain,
      configFingerprint: preflight.evidence.configFingerprint,
      anchorNumber: preflight.evidence.anchorNumber,
      anchorHash: preflight.evidence.anchorHash,
      authorityCode: "0x",
      delegateCode: "0x",
      anchoredBalance: 1n,
      pendingBalance: 1n,
      nonce: 7n,
      gasLimit: EIP7702_REVOCATION_INTRINSIC_GAS,
      maxFeePerGas: 2_000_000_000n,
      maxPriorityFeePerGas: 1_000_000_000n,
      simulationSucceeded: true,
      observedAtMs: 1_000,
      expiresAtMs: 2_000,
    }),
  );
});
