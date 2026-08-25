import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";
import { Transaction } from "ethers";

import {
  BASE_GAS_PRICE_ORACLE,
  CONTRACT_CALL_PREFLIGHT_PROFILE,
  CONTRACT_CALL_PREFLIGHT_VALIDATION,
  ContractCallPreflightError,
  createContractCallPreflight,
  MAX_CONTRACT_CALL_DATA_BYTES,
  prepareContractCallPreflight,
  revalidateContractCallPreflight,
  type ContractCallPreflightInput,
} from "./contractCallPreflight";

const SENDER = "0x000000000000000000000000000000000000dEaD";
const TARGET = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
const HASH_A = `0x${"a".repeat(64)}`;
const HASH_B = `0x${"b".repeat(64)}`;
const OBSERVED = 1_700_000_000_000;

function validInput(): ContractCallPreflightInput {
  return {
    intent: {
      identity: "wc:request-1",
      fingerprint: HASH_A,
      expiresAtMs: OBSERVED + 90_000,
      account: SENDER,
      chainId: "eip155:1",
      call: { to: TARGET, value: 0n, data: "0x1234" },
    },
    signer: {
      id: `local:${"1".repeat(32)}:${SENDER.toLowerCase()}`,
      type: "seed",
      address: SENDER,
      vaultId: "1".repeat(32),
      derivationPath: "m/44'/60'/0'/0/0",
    },
    chain: {
      id: "eip155:1",
      name: "Mainnet",
      testnet: false,
      currency: { symbol: "ETH", decimals: 18 },
    },
    call: { to: TARGET, value: 0n, data: "0x1234" },
    configFingerprint: HASH_B,
    additionalFeeSemantics: "none",
    anchoredBlock: {
      number: "0x64",
      hash: HASH_A,
      gasLimit: "0x1c9c380",
    },
    balances: { anchored: "0xde0b6b3a7640000", pending: "0xde0b6b3a7640000" },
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
}

function proof() {
  return {
    blockNumber: "0x65",
    blockHash: HASH_B,
    parentHash: HASH_A,
    gasUsed: "0xc350",
    callCount: 1,
    succeeded: true,
  };
}

function fixedEarnInput(
  chainId: "eip155:8453" | "eip155:747474",
): ContractCallPreflightInput {
  const base = validInput();
  const name = chainId === "eip155:8453" ? "Base" : "Katana";
  const unsigned = Transaction.from({
    type: 2,
    chainId: BigInt(chainId.slice("eip155:".length)),
    nonce: 7,
    to: TARGET,
    value: 0n,
    gasLimit: 75_000n,
    maxFeePerGas: 0x870ab1a8n,
    maxPriorityFeePerGas: 0x3b9aca00n,
    data: "0x1234",
    accessList: [],
  }).unsignedSerialized as `0x02${string}`;
  return {
    ...base,
    intent: { ...base.intent, chainId },
    chain: {
      id: chainId,
      name,
      testnet: false,
      currency: { symbol: "ETH", decimals: 18 },
    },
    ...(chainId === "eip155:8453"
      ? {
          additionalFeeSemantics: "op-stack-l1-fee" as const,
          additionalFee: {
            kind: "op-stack-l1-fee" as const,
            l1Fee: "0x123",
            oracle: BASE_GAS_PRICE_ORACLE,
            unsignedTransaction: unsigned,
          },
        }
      : {
          additionalFeeSemantics: "none" as const,
          additionalFee: { kind: "none" as const, l1Fee: "0x0" },
        }),
  };
}

function finalReview(input = validInput()) {
  return createContractCallPreflight({
    prepared: prepareContractCallPreflight(input),
    simulation: proof(),
    evaluatedAtMs: OBSERVED + 1,
  });
}

function expectCode(code: string, operation: () => unknown): void {
  assert.throws(
    operation,
    (error) =>
      error instanceof ContractCallPreflightError && error.code === code,
  );
}

describe("contract call preflight", () => {
  test("prepares one immutable type-2 contract call and final evidence", () => {
    const prepared = prepareContractCallPreflight(validInput());
    const review = finalReview();

    assert.deepEqual(prepared.simulationCall, {
      type: "0x2",
      nonce: "0x7",
      from: SENDER,
      to: TARGET,
      gas: "0x124f8",
      value: "0x0",
      input: "0x1234",
      maxFeePerGas: "0x870ab1a8",
      maxPriorityFeePerGas: "0x3b9aca00",
      accessList: [],
    });
    assert.equal(review.profile, CONTRACT_CALL_PREFLIGHT_PROFILE);
    assert.equal(review.confirmable, false);
    assert.equal(review.call.value, 0n);
    assert.equal(review.gas.estimated, 50_000n);
    assert.equal(review.gas.limit, 75_000n);
    assert.equal(review.fee.maxBaseFeePerGas, 1_265_625_000n);
    assert.equal(review.maximumFee, 169_921_875_000_000n);
    assert.equal(review.evidence.code.sender.classification, "no-code");
    assert.equal(review.evidence.code.target.code, "0x6000");
    assert.equal(review.evidence.code.target.classification, "contract");
    assert.deepEqual(review.risks, ["opaque-contract-call"]);
    assert.equal(
      prepared.fingerprint,
      "0x9a0d30bb966f1e64bf0f606bf3ddcfa36e867dce448b215e5c738b188c8967f1",
    );
    assert.equal(
      review.fingerprint,
      "0x3c25f868b3a9a38da89d8d0c0ac4c8768b589dff02c8427ecced2e321ec1a103",
    );
    assert.notEqual(prepared.fingerprint, review.fingerprint);
    assert.match(review.unsignedTransaction.serialized, /^0x02[0-9a-f]+$/);
    for (const value of [
      prepared,
      prepared.source,
      prepared.simulationCall,
      prepared.unsignedTransaction,
      review,
      review.intent,
      review.signer,
      review.chain,
      review.call,
      review.evidence,
      review.evidence.code.target,
      review.evidence.simulation,
      review.intent.call,
      review.risks,
    ]) {
      assert.equal(Object.isFrozen(value), true);
    }
  });

  test("revalidates into a newly owned exact snapshot", () => {
    const review = finalReview();
    let reads = 0;
    const proxiedEvidence = new Proxy(review.evidence, {
      get() {
        reads += 1;
        throw new Error("direct read");
      },
    });
    const proxied = new Proxy(
      { ...review, evidence: proxiedEvidence },
      {
        get() {
          reads += 1;
          throw new Error("direct read");
        },
      },
    );
    const rebuilt = revalidateContractCallPreflight(proxied);
    assert.deepEqual(rebuilt, review);
    assert.notEqual(rebuilt, review);
    assert.equal(reads, 0);

    for (const forged of [
      { ...review, fingerprint: HASH_A },
      { ...review, profile: "other" },
      { ...review, maximumCost: review.maximumCost + 1n },
      { ...review, call: { ...review.call, data: "0xabcd" } },
      { ...review, risks: [...review.risks, "testnet"] },
      {
        ...review,
        evidence: {
          ...review.evidence,
          code: {
            ...review.evidence.code,
            target: {
              ...review.evidence.code.target,
              hash: HASH_A,
            },
          },
        },
      },
      {
        ...review,
        evidence: {
          ...review.evidence,
          code: {
            ...review.evidence.code,
            target: {
              ...review.evidence.code.target,
              code: "0x6001",
            },
          },
        },
      },
    ]) {
      assert.throws(() => revalidateContractCallPreflight(forged));
    }
  });

  test("cross-binds the intent account, chain, and sole call projection", () => {
    const otherAccount = "0x000000000000000000000000000000000000bEEF";
    for (const intent of [
      { ...validInput().intent, account: otherAccount },
      { ...validInput().intent, chainId: "eip155:11155111" },
      {
        ...validInput().intent,
        call: { ...validInput().intent.call, to: otherAccount },
      },
      {
        ...validInput().intent,
        call: { ...validInput().intent.call, value: 1n },
      },
      {
        ...validInput().intent,
        call: { ...validInput().intent.call, data: "0xabcd" },
      },
    ]) {
      expectCode(CONTRACT_CALL_PREFLIGHT_VALIDATION.IntentInvalid, () =>
        prepareContractCallPreflight({ ...validInput(), intent }),
      );
    }

    const review = finalReview();
    for (const forgedIntent of [
      { ...review.intent, account: otherAccount },
      { ...review.intent, chainId: "eip155:11155111" },
      {
        ...review.intent,
        call: { ...review.intent.call, data: "0xabcd" },
      },
    ]) {
      assert.throws(() =>
        revalidateContractCallPreflight({
          ...review,
          intent: forgedIntent,
        }),
      );
    }
  });

  test("pins Mainnet and Sepolia display metadata and chain identity", () => {
    const sepolia: ContractCallPreflightInput = {
      ...validInput(),
      intent: {
        ...validInput().intent,
        chainId: "eip155:11155111",
      },
      chain: {
        id: "eip155:11155111",
        name: "Sepolia",
        testnet: true,
        currency: { symbol: "sepETH", decimals: 18 },
      },
    };
    const review = finalReview(sepolia);
    assert.deepEqual(review.risks, ["opaque-contract-call", "testnet"]);

    for (const chain of [
      { ...validInput().chain, name: "Ethereum" },
      { ...validInput().chain, testnet: true },
      { ...validInput().chain, currency: { symbol: "ETH", decimals: 6 } },
    ]) {
      expectCode(CONTRACT_CALL_PREFLIGHT_VALIDATION.ChainMismatch, () =>
        prepareContractCallPreflight({ ...validInput(), chain }),
      );
    }
    expectCode(CONTRACT_CALL_PREFLIGHT_VALIDATION.UnsupportedChain, () =>
      prepareContractCallPreflight({
        ...validInput(),
        chain: {
          ...validInput().chain,
          id: "eip155:8453",
          name: "Base",
        },
      }),
    );
  });

  test("admits exact Base and fixed-Earn Katana additional-fee policies", () => {
    const base = fixedEarnInput("eip155:8453");
    const baseReview = finalReview(base);
    assert.deepEqual(baseReview.evidence.additionalFee, {
      kind: "op-stack-l1-fee",
      l1Fee: 0x123n,
      oracle: BASE_GAS_PRICE_ORACLE,
      unsignedTransaction: baseReview.unsignedTransaction.serialized,
    });
    assert.equal(baseReview.maximumCost, finalReview().maximumCost + 0x123n);
    assert.notEqual(baseReview.fingerprint, finalReview().fingerprint);

    for (const additionalFee of [
      {
        ...base.additionalFee!,
        oracle: "0x0000000000000000000000000000000000000001",
      },
      {
        ...base.additionalFee!,
        unsignedTransaction: `0x02${"00".repeat(10)}`,
      },
    ]) {
      expectCode(
        CONTRACT_CALL_PREFLIGHT_VALIDATION.AdditionalFeeUnsupported,
        () => prepareContractCallPreflight({ ...base, additionalFee }),
      );
    }
    const { additionalFee: _ignored, ...genericBase } = base;
    expectCode(CONTRACT_CALL_PREFLIGHT_VALIDATION.UnsupportedChain, () =>
      prepareContractCallPreflight({
        ...genericBase,
        additionalFeeSemantics: "none",
      }),
    );

    const katanaReview = finalReview(fixedEarnInput("eip155:747474"));
    assert.deepEqual(katanaReview.evidence.additionalFee, {
      kind: "none",
      l1Fee: 0n,
    });
    assert.equal(katanaReview.maximumCost, finalReview().maximumCost);
  });

  test("requires a nonzero checksummed, code-bearing target and code-free sender", () => {
    for (const to of [
      TARGET.toLowerCase(),
      "0x0000000000000000000000000000000000000000",
      "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96044",
    ]) {
      expectCode(CONTRACT_CALL_PREFLIGHT_VALIDATION.CallInvalid, () =>
        prepareContractCallPreflight({
          ...validInput(),
          call: { ...validInput().call, to },
        }),
      );
    }
    expectCode(CONTRACT_CALL_PREFLIGHT_VALIDATION.TargetCodeMissing, () =>
      prepareContractCallPreflight({
        ...validInput(),
        code: { sender: "0x", target: "0x" },
      }),
    );
    expectCode(CONTRACT_CALL_PREFLIGHT_VALIDATION.SenderCodePresent, () =>
      prepareContractCallPreflight({
        ...validInput(),
        code: { sender: "0x6000", target: "0x6000" },
      }),
    );
  });

  test("allows zero value, bounds lowercase calldata, and derives ordered risks", () => {
    const delegated: ContractCallPreflightInput = {
      ...validInput(),
      intent: {
        ...validInput().intent,
        chainId: "eip155:11155111",
        call: { to: TARGET, value: 1n, data: "0x" },
      },
      chain: {
        id: "eip155:11155111",
        name: "Sepolia",
        testnet: true,
        currency: { symbol: "sepETH", decimals: 18 },
      },
      call: { to: TARGET, value: 1n, data: "0x" },
      code: {
        sender: "0x",
        target: `0xef0100${TARGET.slice(2).toLowerCase()}`,
      },
    };
    assert.deepEqual(finalReview(delegated).risks, [
      "opaque-contract-call",
      "native-value",
      "empty-calldata",
      "testnet",
      "target-eip-7702-delegation",
    ]);

    for (const invalidData of [
      "0xAB",
      "0x0",
      `0x${"00".repeat(MAX_CONTRACT_CALL_DATA_BYTES + 1)}`,
    ]) {
      expectCode(CONTRACT_CALL_PREFLIGHT_VALIDATION.CallInvalid, () =>
        prepareContractCallPreflight({
          ...validInput(),
          call: { ...validInput().call, data: invalidData },
        }),
      );
    }
  });

  test("rejects non-type-2 fees, nonce races, invalid gas and insufficient balance", () => {
    expectCode(CONTRACT_CALL_PREFLIGHT_VALIDATION.FeeInvalid, () =>
      prepareContractCallPreflight({
        ...validInput(),
        fee: { kind: "legacy", gasPrice: "0x1" },
      }),
    );
    expectCode(CONTRACT_CALL_PREFLIGHT_VALIDATION.PendingNonceMismatch, () =>
      prepareContractCallPreflight({
        ...validInput(),
        nonces: { anchored: "0x7", pending: "0x8" },
      }),
    );
    expectCode(CONTRACT_CALL_PREFLIGHT_VALIDATION.GasInvalid, () =>
      prepareContractCallPreflight({ ...validInput(), gasEstimate: "0x0" }),
    );
    expectCode(CONTRACT_CALL_PREFLIGHT_VALIDATION.InsufficientBalance, () =>
      prepareContractCallPreflight({
        ...validInput(),
        balances: { anchored: "0x1", pending: "0x1" },
      }),
    );
  });

  test("enforces the 60-second and intent TTLs and a live evaluation", () => {
    expectCode(CONTRACT_CALL_PREFLIGHT_VALIDATION.ExpiryInvalid, () =>
      prepareContractCallPreflight({
        ...validInput(),
        expiresAtMs: OBSERVED + 60_001,
      }),
    );
    expectCode(CONTRACT_CALL_PREFLIGHT_VALIDATION.ExpiryInvalid, () =>
      prepareContractCallPreflight({
        ...validInput(),
        intent: { ...validInput().intent, expiresAtMs: OBSERVED + 59_999 },
      }),
    );
    const prepared = prepareContractCallPreflight(validInput());
    for (const evaluatedAtMs of [OBSERVED - 1, OBSERVED + 60_000]) {
      expectCode(CONTRACT_CALL_PREFLIGHT_VALIDATION.ExpiryInvalid, () =>
        createContractCallPreflight({
          prepared,
          simulation: proof(),
          evaluatedAtMs,
        }),
      );
    }
  });

  test("requires an exact successful successor-block simulation proof", () => {
    const prepared = prepareContractCallPreflight(validInput());
    for (const simulation of [
      { ...proof(), blockNumber: "0x64" },
      { ...proof(), parentHash: HASH_B },
      { ...proof(), gasUsed: "0x0" },
      { ...proof(), callCount: 2 },
      { ...proof(), succeeded: false },
      { ...proof(), returnData: "0x" },
    ]) {
      expectCode(CONTRACT_CALL_PREFLIGHT_VALIDATION.SimulationInvalid, () =>
        createContractCallPreflight({
          prepared,
          simulation,
          evaluatedAtMs: OBSERVED + 1,
        }),
      );
    }
  });

  test("snapshots a stateful prepared source exactly once", () => {
    const preparedA = prepareContractCallPreflight(validInput());
    const inputB: ContractCallPreflightInput = {
      ...validInput(),
      intent: {
        ...validInput().intent,
        call: { ...validInput().intent.call, data: "0xabcd" },
      },
      call: { ...validInput().call, data: "0xabcd" },
    };
    const preparedB = prepareContractCallPreflight(inputB);
    let snapshots = 0;
    let active = preparedA.source;
    const alternatingSource = new Proxy(
      { ...preparedA.source },
      {
        ownKeys() {
          snapshots += 1;
          active = snapshots === 1 ? preparedA.source : preparedB.source;
          return Reflect.ownKeys(active);
        },
        getOwnPropertyDescriptor(_target, key) {
          const descriptor = Object.getOwnPropertyDescriptor(active, key);
          return descriptor && "value" in descriptor
            ? {
                configurable: true,
                enumerable: true,
                writable: true,
                value: descriptor.value,
              }
            : descriptor;
        },
      },
    );
    const mismatchedPrepared = {
      ...preparedB,
      source: alternatingSource,
    };

    expectCode(CONTRACT_CALL_PREFLIGHT_VALIDATION.PreparedInvalid, () =>
      createContractCallPreflight({
        prepared: mismatchedPrepared,
        simulation: proof(),
        evaluatedAtMs: OBSERVED + 1,
      }),
    );
    assert.equal(snapshots, 1);
  });

  test("rejects accessors, symbols, nonplain values, sparse arrays and revoked proxies", () => {
    const getterRoot = { ...validInput() };
    Object.defineProperty(getterRoot, "call", {
      enumerable: true,
      get() {
        throw new Error("must not run");
      },
    });
    expectCode(CONTRACT_CALL_PREFLIGHT_VALIDATION.InvalidShape, () =>
      prepareContractCallPreflight(getterRoot),
    );
    expectCode(CONTRACT_CALL_PREFLIGHT_VALIDATION.InvalidShape, () =>
      prepareContractCallPreflight({
        ...validInput(),
        [Symbol("extra")]: true,
      }),
    );
    expectCode(CONTRACT_CALL_PREFLIGHT_VALIDATION.InvalidShape, () =>
      prepareContractCallPreflight(
        Object.assign(Object.create([]), validInput()),
      ),
    );
    const { proxy, revoke } = Proxy.revocable(validInput(), {});
    revoke();
    expectCode(CONTRACT_CALL_PREFLIGHT_VALIDATION.InvalidShape, () =>
      prepareContractCallPreflight(proxy),
    );

    const review = finalReview();
    const sparse: unknown[] = [];
    sparse.length = 1;
    assert.throws(() =>
      revalidateContractCallPreflight({ ...review, risks: sparse }),
    );
  });

  test("rejects oversized risk arrays before enumerating their keys", () => {
    const review = finalReview();
    let ownKeyReads = 0;
    const oversized = new Proxy(new Array(1_000_000), {
      ownKeys(target) {
        ownKeyReads += 1;
        return Reflect.ownKeys(target);
      },
    });
    expectCode(CONTRACT_CALL_PREFLIGHT_VALIDATION.InvalidShape, () =>
      revalidateContractCallPreflight({ ...review, risks: oversized }),
    );
    assert.equal(ownKeyReads, 0);
  });

  test("rejects nonempty access lists before enumerating their keys", () => {
    const prepared = prepareContractCallPreflight(validInput());
    let ownKeyReads = 0;
    const oversized = new Proxy(new Array(1_000_000), {
      ownKeys(target) {
        ownKeyReads += 1;
        return Reflect.ownKeys(target);
      },
    });
    expectCode(CONTRACT_CALL_PREFLIGHT_VALIDATION.PreparedInvalid, () =>
      createContractCallPreflight({
        prepared: {
          ...prepared,
          simulationCall: { ...prepared.simulationCall, accessList: oversized },
        },
        simulation: proof(),
        evaluatedAtMs: OBSERVED + 1,
      }),
    );
    assert.equal(ownKeyReads, 0);

    const revoked = Proxy.revocable([], {});
    revoked.revoke();
    expectCode(CONTRACT_CALL_PREFLIGHT_VALIDATION.PreparedInvalid, () =>
      createContractCallPreflight({
        prepared: {
          ...prepared,
          simulationCall: {
            ...prepared.simulationCall,
            accessList: revoked.proxy,
          },
        },
        simulation: proof(),
        evaluatedAtMs: OBSERVED + 1,
      }),
    );
  });

  test("rejects nonprimitive signer fields without coercing attacker objects", () => {
    let coercions = 0;
    const attacker = {
      [Symbol.toPrimitive]() {
        coercions += 1;
        return "seed";
      },
      toString() {
        coercions += 1;
        return "seed";
      },
    };
    for (const key of [
      "id",
      "type",
      "address",
      "vaultId",
      "derivationPath",
    ] as const) {
      expectCode(CONTRACT_CALL_PREFLIGHT_VALIDATION.SignerInvalid, () =>
        prepareContractCallPreflight({
          ...validInput(),
          signer: { ...validInput().signer, [key]: attacker },
        }),
      );
    }
    assert.equal(coercions, 0);
  });

  test("rejects oversized signer and regex inputs at cheap bounds", () => {
    const oversized = "a".repeat(1_000_000);
    for (const signer of [
      { ...validInput().signer, id: oversized },
      { ...validInput().signer, address: `0x${oversized}` },
      { ...validInput().signer, vaultId: oversized },
      { ...validInput().signer, derivationPath: `m/${oversized}` },
    ]) {
      expectCode(CONTRACT_CALL_PREFLIGHT_VALIDATION.SignerInvalid, () =>
        prepareContractCallPreflight({ ...validInput(), signer }),
      );
    }

    const invalidCases: readonly [string, ContractCallPreflightInput][] = [
      [
        CONTRACT_CALL_PREFLIGHT_VALIDATION.IntentInvalid,
        {
          ...validInput(),
          intent: { ...validInput().intent, identity: oversized },
        },
      ],
      [
        CONTRACT_CALL_PREFLIGHT_VALIDATION.IntentInvalid,
        {
          ...validInput(),
          intent: { ...validInput().intent, account: `0x${oversized}` },
        },
      ],
      [
        CONTRACT_CALL_PREFLIGHT_VALIDATION.IntentInvalid,
        {
          ...validInput(),
          intent: {
            ...validInput().intent,
            call: { ...validInput().intent.call, to: `0x${oversized}` },
          },
        },
      ],
      [
        CONTRACT_CALL_PREFLIGHT_VALIDATION.CallInvalid,
        {
          ...validInput(),
          call: { ...validInput().call, to: `0x${oversized}` },
        },
      ],
      [
        CONTRACT_CALL_PREFLIGHT_VALIDATION.IntentInvalid,
        {
          ...validInput(),
          intent: { ...validInput().intent, fingerprint: `0x${oversized}` },
        },
      ],
      [
        CONTRACT_CALL_PREFLIGHT_VALIDATION.BlockInvalid,
        {
          ...validInput(),
          anchoredBlock: {
            ...validInput().anchoredBlock,
            hash: `0x${oversized}`,
          },
        },
      ],
    ];
    for (const [code, candidate] of invalidCases)
      expectCode(code, () => prepareContractCallPreflight(candidate));
  });

  test("revalidation is structural only and never grants signing authority", () => {
    const historical = finalReview();
    const rebuilt = revalidateContractCallPreflight(historical);
    assert.equal(rebuilt.confirmable, false);
    assert.equal(Object.hasOwn(rebuilt, "sign"), false);
    assert.equal(Object.hasOwn(rebuilt, "authorize"), false);
    assert.equal(Object.hasOwn(rebuilt, "broadcast"), false);
    assert.equal(rebuilt.evidence.expiresAtMs < Date.now(), true);
  });

  test("stays dormant and imports no application, transport, persistence, or UI authority", () => {
    const source = readFileSync(
      new URL("./contractCallPreflight.ts", import.meta.url),
      "utf8",
    );
    assert.doesNotMatch(
      source,
      /from ["']\.\.\/(?:application|adapters|ports|components)\//,
    );
    assert.doesNotMatch(
      source,
      /from ["'](?:expo|react|@walletconnect|@reown)/,
    );
  });

  test("fingerprints bind intent, call, execution evidence and risk order", () => {
    const base = validInput();
    const originalPrepared = prepareContractCallPreflight(base);
    const originalFinal = finalReview(base);
    const changes: ContractCallPreflightInput[] = [
      {
        ...base,
        intent: { ...base.intent, identity: "wc:request-2" },
      },
      {
        ...base,
        intent: {
          ...base.intent,
          call: { ...base.intent.call, value: 1n },
        },
        call: { ...base.call, value: 1n },
      },
      {
        ...base,
        intent: {
          ...base.intent,
          call: { ...base.intent.call, data: "0xabcd" },
        },
        call: { ...base.call, data: "0xabcd" },
      },
      { ...base, code: { ...base.code, target: "0x6001" } },
      { ...base, anchoredBlock: { ...base.anchoredBlock, hash: HASH_B } },
    ];
    for (const changed of changes) {
      assert.notEqual(
        prepareContractCallPreflight(changed).fingerprint,
        originalPrepared.fingerprint,
      );
    }
    const changedProof = createContractCallPreflight({
      prepared: originalPrepared,
      simulation: { ...proof(), blockHash: HASH_A },
      evaluatedAtMs: OBSERVED + 1,
    });
    assert.notEqual(changedProof.fingerprint, originalFinal.fingerprint);
    const changedTime = createContractCallPreflight({
      prepared: originalPrepared,
      simulation: proof(),
      evaluatedAtMs: OBSERVED + 2,
    });
    assert.notEqual(changedTime.fingerprint, originalFinal.fingerprint);
  });
});
