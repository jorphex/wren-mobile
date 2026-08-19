import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { decodeRlp, encodeRlp, Wallet } from "ethers";

import {
  CONTRACT_CALL_EXECUTION_VALIDATION,
  ContractCallExecutionError,
  createContractCallSigningRequest,
  MAX_CONTRACT_CALL_CODE_BYTES,
  type ContractCallSigningRequest,
  verifyContractCallSigningResult,
} from "./contractCallExecution";
import {
  createContractCallPreflight,
  MAX_CONTRACT_CALL_DATA_BYTES,
  prepareContractCallPreflight,
  type ContractCallPreflightInput,
} from "./contractCallPreflight";

const PRIVATE_KEY =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const SIGNER = new Wallet(PRIVATE_KEY);
const TARGET = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
const HASH_A = `0x${"a".repeat(64)}`;
const HASH_B = `0x${"b".repeat(64)}`;
const OPERATION_ID = `txop:${"1".repeat(32)}`;
const OBSERVED = 1_700_000_000_000;

function input(
  changes: Partial<ContractCallPreflightInput> = {},
): ContractCallPreflightInput {
  const base: ContractCallPreflightInput = {
    intent: {
      identity: "wc:request-1",
      fingerprint: HASH_A,
      expiresAtMs: OBSERVED + 90_000,
      account: SIGNER.address,
      chainId: "eip155:1",
      call: { to: TARGET, value: 1n, data: "0x1234" },
    },
    signer: {
      id: `local:${"1".repeat(32)}:${SIGNER.address.toLowerCase()}`,
      type: "private-key",
      address: SIGNER.address,
      vaultId: "1".repeat(32),
      derivationPath: null,
    },
    chain: {
      id: "eip155:1",
      name: "Mainnet",
      testnet: false,
      currency: { symbol: "ETH", decimals: 18 },
    },
    call: { to: TARGET, value: 1n, data: "0x1234" },
    configFingerprint: HASH_B,
    additionalFeeSemantics: "none",
    anchoredBlock: {
      number: "0x64",
      hash: HASH_A,
      gasLimit: "0x1c9c380",
    },
    balances: {
      anchored: "0xde0b6b3a7640000",
      pending: "0xde0b6b3a7640000",
    },
    nonces: { anchored: "0x7", pending: "0x7" },
    code: { sender: "0x", target: "0x6000" },
    gasEstimate: "0xc350",
    fee: {
      kind: "eip1559",
      nextBaseFeePerGas: "0x3b9aca00",
      maxPriorityFeePerGas: "0x3b9aca00",
      maxFeePerGas: "0x870ab1a8",
    },
    observedAtMs: OBSERVED,
    expiresAtMs: OBSERVED + 60_000,
  };
  return { ...base, ...changes };
}

function preflight(source = input()) {
  return createContractCallPreflight({
    prepared: prepareContractCallPreflight(source),
    simulation: {
      blockNumber: "0x65",
      blockHash: HASH_B,
      parentHash: HASH_A,
      gasUsed: "0xc350",
      callCount: 1,
      succeeded: true,
    },
    evaluatedAtMs: OBSERVED + 1,
  });
}

function request(source = preflight()): ContractCallSigningRequest {
  return createContractCallSigningRequest(source, OPERATION_ID, OBSERVED + 2);
}

async function signedRaw(
  reviewed: ContractCallSigningRequest,
  changes: Record<string, unknown> = {},
  wallet: Pick<Wallet, "signTransaction"> = SIGNER,
): Promise<string> {
  const transaction = reviewed.transaction;
  return wallet.signTransaction({
    type: 2,
    chainId: BigInt(transaction.chainId),
    nonce: Number(transaction.nonce),
    to: transaction.to,
    value: BigInt(transaction.value),
    gasLimit: BigInt(transaction.gasLimit),
    maxFeePerGas: BigInt(transaction.maxFeePerGas),
    maxPriorityFeePerGas: BigInt(transaction.maxPriorityFeePerGas),
    data: transaction.data,
    accessList: [],
    ...changes,
  });
}

function expectCode(code: string, operation: () => unknown): void {
  assert.throws(
    operation,
    (error) =>
      error instanceof ContractCallExecutionError && error.code === code,
  );
}

describe("contract call execution boundary", () => {
  test("projects exact public-only deeply frozen signing provenance", () => {
    const reviewed = request();
    assert.deepEqual(reviewed, {
      kind: "contractCall",
      phase: "contract-call-signing-request",
      profile: "single-contract-call-type2-v1",
      confirmable: false,
      operationId: OPERATION_ID,
      intent: {
        identity: "wc:request-1",
        fingerprint: HASH_A,
        expiresAtMs: OBSERVED + 90_000,
        account: SIGNER.address,
        chainId: "eip155:1",
        call: { to: TARGET, value: "1", data: "0x1234" },
      },
      signer: {
        id: `local:${"1".repeat(32)}:${SIGNER.address.toLowerCase()}`,
        type: "private-key",
        address: SIGNER.address,
        vaultId: "1".repeat(32),
        derivationPath: null,
      },
      chain: {
        id: "eip155:1",
        name: "Mainnet",
        testnet: false,
        currency: { symbol: "ETH", decimals: 18 },
      },
      transaction: {
        type: "eip1559",
        chainId: "1",
        nonce: "7",
        to: TARGET,
        value: "1",
        gasLimit: "75000",
        maxFeePerGas: "2265625000",
        maxPriorityFeePerGas: "1000000000",
        data: "0x1234",
        accessList: [],
        unsignedSerialized: reviewed.transaction.unsignedSerialized,
      },
      reviewEvidence: {
        anchor: { number: "100", hash: HASH_A, gasLimit: "30000000" },
        balances: {
          anchored: "1000000000000000000",
          pending: "1000000000000000000",
        },
        nonces: { anchored: "7", pending: "7" },
        gasEstimated: "50000",
        nextBaseFeePerGas: "1000000000",
        code: { sender: "0x", target: "0x6000" },
        simulation: {
          blockNumber: "101",
          blockHash: HASH_B,
          parentHash: HASH_A,
          gasUsed: "50000",
          callCount: 1,
          succeeded: true,
        },
      },
      preflightFingerprint: reviewed.preflightFingerprint,
      configFingerprint: HASH_B,
      observedAtMs: OBSERVED,
      evaluatedAtMs: OBSERVED + 1,
      evidenceExpiresAtMs: OBSERVED + 60_000,
      createdAtMs: OBSERVED + 2,
    });
    assert.equal(Object.isFrozen(reviewed.reviewEvidence.code), true);
    const encoded = JSON.stringify(reviewed);
    for (const forbidden of [
      "digest",
      "risks",
      "classification",
      "maximumFee",
      "remainingBalance",
      "display",
    ])
      assert.equal(encoded.includes(forbidden), false);
  });

  test("rejects invalid identity, clocks, expired evidence and invalid preflight", () => {
    const review = preflight();
    expectCode(CONTRACT_CALL_EXECUTION_VALIDATION.InvalidOperationId, () =>
      createContractCallSigningRequest(review, "txop:ABC", OBSERVED + 2),
    );
    let coercions = 0;
    const hostileOperationId = {
      toString() {
        coercions += 1;
        return OPERATION_ID;
      },
    };
    expectCode(CONTRACT_CALL_EXECUTION_VALIDATION.InvalidOperationId, () =>
      createContractCallSigningRequest(
        review,
        hostileOperationId as never,
        OBSERVED + 2,
      ),
    );
    assert.equal(coercions, 0);
    for (const now of [NaN, -1, OBSERVED, Number.MAX_SAFE_INTEGER + 1]) {
      expectCode(CONTRACT_CALL_EXECUTION_VALIDATION.InvalidCurrentTime, () =>
        createContractCallSigningRequest(review, OPERATION_ID, now),
      );
    }
    expectCode(CONTRACT_CALL_EXECUTION_VALIDATION.ExpiredEvidence, () =>
      createContractCallSigningRequest(
        review,
        OPERATION_ID,
        review.evidence.expiresAtMs,
      ),
    );
    expectCode(CONTRACT_CALL_EXECUTION_VALIDATION.InvalidPreflight, () =>
      createContractCallSigningRequest(
        { ...review, confirmable: true },
        OPERATION_ID,
        OBSERVED + 2,
      ),
    );
  });

  test("accepts exact terminals and verifies canonical signed bytes locally", async () => {
    const reviewed = request();
    for (const outcome of ["rejected", "expired", "interrupted"] as const) {
      const terminal = verifyContractCallSigningResult(
        reviewed,
        { outcome, identity: OPERATION_ID },
        () => reviewed.evidenceExpiresAtMs,
      );
      assert.deepEqual(terminal, { outcome, identity: OPERATION_ID });
      assert.equal(Object.isFrozen(terminal), true);
    }
    const rawTransaction = await signedRaw(reviewed);
    const signed = verifyContractCallSigningResult(
      reviewed,
      { outcome: "signed", identity: OPERATION_ID, rawTransaction },
      () => OBSERVED + 3,
    );
    assert.equal(signed.outcome, "signed");
    if (signed.outcome !== "signed") return;
    assert.equal(signed.broadcastable, false);
    assert.equal(signed.profile, "single-contract-call-type2-v1");
    assert.equal(signed.preflightFingerprint, reviewed.preflightFingerprint);
    assert.equal(signed.intentFingerprint, reviewed.intent.fingerprint);
    assert.equal(Object.isFrozen(signed), true);
  });

  test("rejects every signed transaction mismatch and wrong signer", async () => {
    const reviewed = request();
    const mismatches: readonly Record<string, unknown>[] = [
      { chainId: 11155111 },
      { nonce: 8 },
      { to: SIGNER.address },
      { value: 2n },
      { gasLimit: 75_001n },
      { maxFeePerGas: 2_265_625_001n },
      { maxPriorityFeePerGas: 999_999_999n },
      { data: "0x123456" },
      { accessList: [{ address: TARGET, storageKeys: [] }] },
    ];
    for (const changes of mismatches) {
      const rawTransaction = await signedRaw(reviewed, changes);
      expectCode(CONTRACT_CALL_EXECUTION_VALIDATION.TransactionMismatch, () =>
        verifyContractCallSigningResult(
          reviewed,
          { outcome: "signed", identity: OPERATION_ID, rawTransaction },
          () => OBSERVED + 3,
        ),
      );
    }
    const rawTransaction = await signedRaw(reviewed, {}, Wallet.createRandom());
    expectCode(CONTRACT_CALL_EXECUTION_VALIDATION.SignerMismatch, () =>
      verifyContractCallSigningResult(
        reviewed,
        { outcome: "signed", identity: OPERATION_ID, rawTransaction },
        () => OBSERVED + 3,
      ),
    );
  });

  test("rejects noncanonical, high-S, oversized and expired signed results", async () => {
    const reviewed = request();
    const canonical = await signedRaw(reviewed);
    for (const rawTransaction of [
      "0x02",
      canonical.toUpperCase(),
      `0x02${"aa".repeat(1_024)}`,
      `0x02${"aa".repeat(1_000_000)}`,
    ]) {
      expectCode(CONTRACT_CALL_EXECUTION_VALIDATION.RawTransactionInvalid, () =>
        verifyContractCallSigningResult(
          reviewed,
          { outcome: "signed", identity: OPERATION_ID, rawTransaction },
          () => OBSERVED + 3,
        ),
      );
    }

    const fields = decodeRlp(`0x${canonical.slice(4)}`);
    assert.equal(Array.isArray(fields), true);
    const highSFields = [...(fields as string[])];
    const curveOrder =
      0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
    highSFields[11] = `0x${(curveOrder - BigInt(highSFields[11]!)).toString(16)}`;
    highSFields[9] = highSFields[9] === "0x" ? "0x01" : "0x";
    const highS = `0x02${encodeRlp(highSFields).slice(2)}`;
    expectCode(CONTRACT_CALL_EXECUTION_VALIDATION.SignatureInvalid, () =>
      verifyContractCallSigningResult(
        reviewed,
        { outcome: "signed", identity: OPERATION_ID, rawTransaction: highS },
        () => OBSERVED + 3,
      ),
    );
    expectCode(CONTRACT_CALL_EXECUTION_VALIDATION.RequestExpired, () =>
      verifyContractCallSigningResult(
        reviewed,
        {
          outcome: "signed",
          identity: OPERATION_ID,
          rawTransaction: canonical,
        },
        () => reviewed.evidenceExpiresAtMs,
      ),
    );
  });

  test("strictly revalidates every request cross-binding and public evidence", async () => {
    const reviewed = request();
    const rawTransaction = await signedRaw(reviewed);
    const evidence = reviewed.reviewEvidence;
    const forged: readonly unknown[] = [
      { ...reviewed, extra: true },
      { ...reviewed, intent: { ...reviewed.intent, account: TARGET } },
      {
        ...reviewed,
        intent: {
          ...reviewed.intent,
          call: { ...reviewed.intent.call, data: "0x" },
        },
      },
      {
        ...reviewed,
        reviewEvidence: {
          ...evidence,
          nonces: { ...evidence.nonces, pending: "8" },
        },
      },
      {
        ...reviewed,
        reviewEvidence: { ...evidence, gasEstimated: "50001" },
      },
      {
        ...reviewed,
        reviewEvidence: { ...evidence, nextBaseFeePerGas: "1000000001" },
      },
      {
        ...reviewed,
        reviewEvidence: {
          ...evidence,
          balances: { anchored: "1", pending: "1" },
        },
      },
      {
        ...reviewed,
        reviewEvidence: {
          ...evidence,
          simulation: { ...evidence.simulation, parentHash: HASH_B },
        },
      },
      { ...reviewed, createdAtMs: reviewed.evidenceExpiresAtMs },
    ];
    for (const candidate of forged) {
      expectCode(CONTRACT_CALL_EXECUTION_VALIDATION.InvalidRequest, () =>
        verifyContractCallSigningResult(
          candidate,
          { outcome: "signed", identity: OPERATION_ID, rawTransaction },
          () => OBSERVED + 3,
        ),
      );
    }
  });

  test("checks calldata, code and raw bounds before decoding", async () => {
    const reviewed = request();
    const rawTransaction = await signedRaw(reviewed);
    const oversized = "aa".repeat(1_000_000);
    const candidates = [
      {
        ...reviewed,
        transaction: { ...reviewed.transaction, data: `0x${oversized}` },
      },
      {
        ...reviewed,
        reviewEvidence: {
          ...reviewed.reviewEvidence,
          code: { sender: "0x", target: `0x${oversized}` },
        },
      },
      {
        ...reviewed,
        transaction: {
          ...reviewed.transaction,
          nonce: "9".repeat(1_000_000),
        },
      },
    ];
    for (const candidate of candidates) {
      expectCode(CONTRACT_CALL_EXECUTION_VALIDATION.InvalidRequest, () =>
        verifyContractCallSigningResult(
          candidate,
          { outcome: "signed", identity: OPERATION_ID, rawTransaction },
          () => OBSERVED + 3,
        ),
      );
    }

    const maxData = `0x${"12".repeat(MAX_CONTRACT_CALL_DATA_BYTES)}` as const;
    const maxCode = `0x${"60".repeat(MAX_CONTRACT_CALL_CODE_BYTES)}` as const;
    const bounded = input({
      intent: {
        ...input().intent,
        call: { to: TARGET, value: 1n, data: maxData },
      },
      call: { to: TARGET, value: 1n, data: maxData },
      code: { sender: "0x", target: maxCode },
    });
    const boundary = request(preflight(bounded));
    assert.equal(
      (boundary.transaction.data.length - 2) / 2,
      MAX_CONTRACT_CALL_DATA_BYTES,
    );
    assert.equal(
      (boundary.reviewEvidence.code.target.length - 2) / 2,
      MAX_CONTRACT_CALL_CODE_BYTES,
    );
  });

  test("rejects nonempty access lists before enumerating their keys", () => {
    const reviewed = request();
    let ownKeyReads = 0;
    const oversized = new Proxy(new Array(1_000_000), {
      ownKeys(target) {
        ownKeyReads += 1;
        return Reflect.ownKeys(target);
      },
    });
    expectCode(CONTRACT_CALL_EXECUTION_VALIDATION.InvalidRequest, () =>
      verifyContractCallSigningResult(
        {
          ...reviewed,
          transaction: { ...reviewed.transaction, accessList: oversized },
        },
        { outcome: "rejected", identity: OPERATION_ID },
      ),
    );
    assert.equal(ownKeyReads, 0);

    const revoked = Proxy.revocable([], {});
    revoked.revoke();
    expectCode(CONTRACT_CALL_EXECUTION_VALIDATION.InvalidRequest, () =>
      verifyContractCallSigningResult(
        {
          ...reviewed,
          transaction: {
            ...reviewed.transaction,
            accessList: revoked.proxy,
          },
        },
        { outcome: "rejected", identity: OPERATION_ID },
      ),
    );
  });

  test("captures request and result descriptors without ordinary reads", async () => {
    const reviewed = request();
    const rawTransaction = await signedRaw(reviewed);
    let ordinaryReads = 0;
    const signer = new Proxy(reviewed.signer, {
      get() {
        ordinaryReads += 1;
        throw new Error("signer getter");
      },
    });
    const proxied = new Proxy(
      { ...reviewed, signer },
      {
        get() {
          ordinaryReads += 1;
          throw new Error("request getter");
        },
      },
    );
    const verified = verifyContractCallSigningResult(
      proxied,
      { outcome: "signed", identity: OPERATION_ID, rawTransaction },
      () => OBSERVED + 3,
    );
    assert.equal(verified.outcome, "signed");
    assert.equal(ordinaryReads, 0);

    let resultReads = 0;
    const accessor = {
      get outcome() {
        resultReads += 1;
        return "signed";
      },
      identity: OPERATION_ID,
      rawTransaction,
    };
    expectCode(CONTRACT_CALL_EXECUTION_VALIDATION.InvalidResultShape, () =>
      verifyContractCallSigningResult(reviewed, accessor, () => OBSERVED + 3),
    );
    assert.equal(resultReads, 0);
  });

  test("rejects nested signer scalar objects without coercion", () => {
    const reviewed = request();
    let coercions = 0;
    const hostileScalar = Object.freeze({
      trim() {
        coercions += 1;
        return "forged";
      },
      toString() {
        coercions += 1;
        return "forged";
      },
      [Symbol.toPrimitive]() {
        coercions += 1;
        return "forged";
      },
    });
    for (const field of [
      "id",
      "type",
      "address",
      "vaultId",
      "derivationPath",
    ] as const) {
      expectCode(CONTRACT_CALL_EXECUTION_VALIDATION.InvalidRequest, () =>
        verifyContractCallSigningResult(
          {
            ...reviewed,
            signer: { ...reviewed.signer, [field]: hostileScalar },
          },
          { outcome: "rejected", identity: OPERATION_ID },
        ),
      );
    }
    assert.equal(coercions, 0);
  });

  test("rejects oversized signer and address strings at cheap bounds", () => {
    const reviewed = request();
    const oversized = "a".repeat(1_000_000);
    const signerCandidates = [
      { ...reviewed.signer, id: oversized },
      { ...reviewed.signer, address: `0x${oversized}` },
      { ...reviewed.signer, vaultId: oversized },
      { ...reviewed.signer, derivationPath: `m/${oversized}` },
    ];
    for (const signer of signerCandidates) {
      expectCode(CONTRACT_CALL_EXECUTION_VALIDATION.InvalidRequest, () =>
        verifyContractCallSigningResult(
          { ...reviewed, signer },
          { outcome: "rejected", identity: OPERATION_ID },
        ),
      );
    }

    const addressCandidates = [
      {
        ...reviewed,
        intent: { ...reviewed.intent, account: `0x${oversized}` },
      },
      {
        ...reviewed,
        intent: {
          ...reviewed.intent,
          call: { ...reviewed.intent.call, to: `0x${oversized}` },
        },
      },
      {
        ...reviewed,
        transaction: { ...reviewed.transaction, to: `0x${oversized}` },
      },
    ];
    for (const candidate of addressCandidates) {
      expectCode(CONTRACT_CALL_EXECUTION_VALIDATION.InvalidRequest, () =>
        verifyContractCallSigningResult(candidate, {
          outcome: "rejected",
          identity: OPERATION_ID,
        }),
      );
    }
  });

  test("maps revoked and error-spoofing Proxy traps to fresh boundary codes", async () => {
    const reviewed = request();
    const rawTransaction = await signedRaw(reviewed);
    const signed = {
      outcome: "signed",
      identity: OPERATION_ID,
      rawTransaction,
    };

    const revokedRequest = Proxy.revocable({ ...reviewed }, {});
    revokedRequest.revoke();
    expectCode(CONTRACT_CALL_EXECUTION_VALIDATION.InvalidRequest, () =>
      verifyContractCallSigningResult(
        revokedRequest.proxy,
        signed,
        () => OBSERVED + 3,
      ),
    );

    const revokedResult = Proxy.revocable(signed, {});
    revokedResult.revoke();
    expectCode(CONTRACT_CALL_EXECUTION_VALIDATION.InvalidResultShape, () =>
      verifyContractCallSigningResult(
        reviewed,
        revokedResult.proxy,
        () => OBSERVED + 3,
      ),
    );

    const spoof = new ContractCallExecutionError(
      CONTRACT_CALL_EXECUTION_VALIDATION.IdentityMismatch,
    );
    const spoofedResult = new Proxy(signed, {
      getOwnPropertyDescriptor() {
        throw spoof;
      },
    });
    assert.throws(
      () =>
        verifyContractCallSigningResult(
          reviewed,
          spoofedResult,
          () => OBSERVED + 3,
        ),
      (error) =>
        error instanceof ContractCallExecutionError &&
        error !== spoof &&
        error.code === CONTRACT_CALL_EXECUTION_VALIDATION.InvalidResultShape,
    );
  });
});
