import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  assembleNativeSendReview as createNativeSendReview,
  NATIVE_SEND_VALIDATION,
  NativeSendValidationError,
  parseNativeSendAmount,
  type NativeSendReviewInput,
  type NativeSendValidationCode,
} from "./send";

const ADDRESS = "0x000000000000000000000000000000000000dEaD";
const RECIPIENT = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
const CONTACT_ID = `contact:${"a".repeat(32)}`;
const VAULT_ID = "1".repeat(32);

function validInput(): NativeSendReviewInput {
  return {
    signerId: `local:${VAULT_ID}:${ADDRESS.toLowerCase()}`,
    signerType: "seed",
    signerAddress: ADDRESS,
    signerVaultId: VAULT_ID,
    signerDerivationPath: "m/44'/60'/0'/0/0",
    chainId: "eip155:1",
    chainName: "Mainnet",
    currencySymbol: "ETH",
    currencyDecimals: 18,
    testnet: false,
    networkAvailable: true,
    balance: {
      address: ADDRESS,
      chainId: "eip155:1",
      baseUnits: 2_000_000_000_000_000_000n,
      currencySymbol: "ETH",
      currencyDecimals: 18,
      block: { kind: "number", number: 20_000_000n },
      retrievedAtMs: 1_700_000_000_000,
    },
    recipientAddress: RECIPIENT,
    amountDecimal: "1.2300",
  };
}

function expectCode(
  code: NativeSendValidationCode,
  update: Partial<NativeSendReviewInput>,
): void {
  assert.throws(
    () => createNativeSendReview({ ...validInput(), ...update }),
    (error) =>
      error instanceof NativeSendValidationError && error.code === code,
  );
}

describe("native send amount parsing", () => {
  test("converts decimal input to uint256 base units without floating point", () => {
    assert.equal(parseNativeSendAmount("1", 18), 1_000_000_000_000_000_000n);
    assert.equal(parseNativeSendAmount(".1", 18), 100_000_000_000_000_000n);
    assert.equal(parseNativeSendAmount("1.", 18), 1_000_000_000_000_000_000n);
    assert.equal(parseNativeSendAmount("01.2300", 6), 1_230_000n);
    assert.equal(parseNativeSendAmount("0", 0), 0n);
    assert.equal(
      parseNativeSendAmount(((1n << 256n) - 1n).toString(), 0),
      (1n << 256n) - 1n,
    );
  });

  test("rejects malformed, overprecise, oversized, and non-string amounts", () => {
    for (const [amount, decimals] of [
      ["", 18],
      [" 1", 18],
      ["1e3", 18],
      ["1.2.3", 18],
      ["0.01", 1],
      ["1", -1],
      ["1", 256],
      ["1", 1.5],
      [1, 18],
      ["1".repeat(513), 18],
      [(1n << 256n).toString(), 0],
    ] as const) {
      assert.throws(
        () => parseNativeSendAmount(amount, decimals),
        (error) =>
          error instanceof NativeSendValidationError &&
          error.code === NATIVE_SEND_VALIDATION.AmountInvalid,
      );
    }
  });
});

describe("native send review", () => {
  test("creates a deeply immutable, exact, unpriced native transfer draft", () => {
    const review = createNativeSendReview(validInput());

    assert.deepEqual(review, {
      phase: "unpriced-request-draft",
      confirmable: false,
      signer: {
        id: `local:${VAULT_ID}:${ADDRESS.toLowerCase()}`,
        type: "seed",
        address: ADDRESS,
        vaultId: VAULT_ID,
        derivationPath: "m/44'/60'/0'/0/0",
      },
      chain: {
        id: "eip155:1",
        name: "Mainnet",
        testnet: false,
        currency: { symbol: "ETH", decimals: 18 },
      },
      recipient: { address: RECIPIENT },
      balance: {
        address: ADDRESS,
        chainId: "eip155:1",
        baseUnits: 2_000_000_000_000_000_000n,
        currencySymbol: "ETH",
        currencyDecimals: 18,
        block: { kind: "number", number: 20_000_000n },
        retrievedAtMs: 1_700_000_000_000,
      },
      amount: {
        decimal: "1.23",
        baseUnits: 1_230_000_000_000_000_000n,
        availableBaseUnits: 2_000_000_000_000_000_000n,
        remainingBaseUnits: 770_000_000_000_000_000n,
      },
      transferIntent: {
        kind: "native-transfer",
        recipientAddress: RECIPIENT,
        amountBaseUnits: 1_230_000_000_000_000_000n,
      },
      risks: ["fee-and-preflight-missing"],
    });
    for (const nested of [
      review,
      review.signer,
      review.chain,
      review.chain.currency,
      review.recipient,
      review.balance,
      review.balance.block,
      review.amount,
      review.transferIntent,
      review.risks,
    ]) {
      assert.equal(Object.isFrozen(nested), true);
    }
  });

  test("preserves desktop zero-value acceptance but makes its risk explicit", () => {
    const review = createNativeSendReview({
      ...validInput(),
      amountDecimal: "0.000",
    });
    assert.equal(review.amount.baseUnits, 0n);
    assert.equal(review.amount.decimal, "0");
    assert.equal(review.transferIntent.amountBaseUnits, 0n);
    assert.deepEqual(review.risks, ["fee-and-preflight-missing", "zero-value"]);
  });

  test("binds local contact provenance to the exact canonical recipient", () => {
    const review = createNativeSendReview({
      ...validInput(),
      recipientContact: {
        kind: "contact",
        contactId: CONTACT_ID,
        label: "Vitalik",
        address: RECIPIENT,
        contactUpdatedAt: 42,
        trust: "local-unverified",
      },
    });
    assert.deepEqual(review.recipient.contact, {
      kind: "contact",
      contactId: CONTACT_ID,
      label: "Vitalik",
      address: RECIPIENT,
      contactUpdatedAt: 42,
      trust: "local-unverified",
    });
    assert.deepEqual(review.risks, [
      "fee-and-preflight-missing",
      "local-contact-unverified",
    ]);

    expectCode(NATIVE_SEND_VALIDATION.ContactInvalid, {
      recipientContact: {
        kind: "contact",
        contactId: CONTACT_ID,
        label: "Wrong recipient",
        address: ADDRESS,
        contactUpdatedAt: 42,
        trust: "local-unverified",
      },
    });
    expectCode(NATIVE_SEND_VALIDATION.ContactInvalid, {
      recipientContact: {
        kind: "contact",
        contactId: CONTACT_ID,
        label: "Vitalik",
        address: RECIPIENT.toLowerCase(),
        contactUpdatedAt: 42,
        trust: "local-unverified",
      },
    });
  });

  test("reports deterministic bounded risks", () => {
    const review = createNativeSendReview({
      ...validInput(),
      chainId: "eip155:11155111",
      chainName: "Sepolia",
      testnet: true,
      balance: {
        ...validInput().balance,
        chainId: "eip155:11155111",
      },
      recipientAddress: ADDRESS,
      amountDecimal: "0",
      recipientContact: {
        kind: "contact",
        contactId: CONTACT_ID,
        label: "My wallet",
        address: ADDRESS,
        contactUpdatedAt: 42,
        trust: "local-unverified",
      },
    });
    assert.deepEqual(review.risks, [
      "fee-and-preflight-missing",
      "zero-value",
      "self-transfer",
      "local-contact-unverified",
      "testnet",
    ]);
    assert.equal(review.confirmable, false);
  });

  test("rejects watch-only and malformed signer identity", () => {
    expectCode(NATIVE_SEND_VALIDATION.WatchOnly, {
      signerId: `watch:${ADDRESS.toLowerCase()}`,
      signerType: "watch",
    });
    expectCode(NATIVE_SEND_VALIDATION.SignerInvalid, {
      signerId: `local:${VAULT_ID}:${RECIPIENT.toLowerCase()}`,
    });
    expectCode(NATIVE_SEND_VALIDATION.SignerInvalid, {
      signerAddress: ADDRESS.toLowerCase(),
    });
    expectCode(NATIVE_SEND_VALIDATION.SignerInvalid, {
      signerVaultId: "2".repeat(32),
    });
    expectCode(NATIVE_SEND_VALIDATION.SignerInvalid, {
      signerDerivationPath: "m/44'/60'/0'/0/01",
    });
    expectCode(NATIVE_SEND_VALIDATION.SignerInvalid, {
      signerType: "private-key",
    });
    expectCode(NATIVE_SEND_VALIDATION.SignerInvalid, {
      signerType: "hardware" as NativeSendReviewInput["signerType"],
    });
  });

  test("requires an available network with the desktop error code", () => {
    expectCode(NATIVE_SEND_VALIDATION.NetworkUnavailable, {
      networkAvailable: false,
    });
    expectCode(NATIVE_SEND_VALIDATION.NetworkUnavailable, {
      networkAvailable: 1 as unknown as boolean,
    });
  });

  test("rejects malformed chain, currency, balance, and recipient context", () => {
    expectCode(NATIVE_SEND_VALIDATION.ChainInvalid, { chainId: "eip155:01" });
    expectCode(NATIVE_SEND_VALIDATION.ChainInvalid, { chainName: " Mainnet" });
    expectCode(NATIVE_SEND_VALIDATION.ChainInvalid, {
      testnet: 1 as unknown as boolean,
    });
    expectCode(NATIVE_SEND_VALIDATION.CurrencyInvalid, {
      currencySymbol: "E\u202eTH",
    });
    expectCode(NATIVE_SEND_VALIDATION.CurrencyInvalid, {
      currencyDecimals: 256,
    });
    expectCode(NATIVE_SEND_VALIDATION.BalanceInvalid, {
      balance: { ...validInput().balance, baseUnits: -1n },
    });
    expectCode(NATIVE_SEND_VALIDATION.BalanceInvalid, {
      balance: { ...validInput().balance, baseUnits: 1n << 256n },
    });
    expectCode(NATIVE_SEND_VALIDATION.RecipientInvalid, {
      recipientAddress: "0x1234",
    });
    expectCode(NATIVE_SEND_VALIDATION.RecipientInvalid, {
      recipientAddress: "0x0000000000000000000000000000000000000000",
    });
    expectCode(NATIVE_SEND_VALIDATION.ChainInvalid, {
      chainName: "Main\u2028net",
    });
    expectCode(NATIVE_SEND_VALIDATION.CurrencyInvalid, {
      currencySymbol: "E\uFDD0TH",
    });
  });

  test("binds balance evidence to the exact signer, chain, and currency", () => {
    expectCode(NATIVE_SEND_VALIDATION.BalanceInvalid, {
      balance: { ...validInput().balance, address: RECIPIENT },
    });
    expectCode(NATIVE_SEND_VALIDATION.BalanceInvalid, {
      balance: { ...validInput().balance, chainId: "eip155:10" },
    });
    expectCode(NATIVE_SEND_VALIDATION.BalanceInvalid, {
      balance: { ...validInput().balance, currencySymbol: "MATIC" },
    });
    expectCode(NATIVE_SEND_VALIDATION.BalanceInvalid, {
      balance: { ...validInput().balance, currencyDecimals: 6 },
    });

    const review = createNativeSendReview({
      ...validInput(),
      balance: {
        ...validInput().balance,
        block: { kind: "tag", tag: "safe" },
      },
    });
    assert.deepEqual(review.balance.block, { kind: "tag", tag: "safe" });
    assert.equal(review.balance.address, review.signer.address);
    assert.equal(review.balance.chainId, review.chain.id);
    assert.equal(review.balance.currencySymbol, review.chain.currency.symbol);
    assert.equal(
      review.balance.currencyDecimals,
      review.chain.currency.decimals,
    );
  });

  test("rejects malformed or embellished balance evidence", () => {
    for (const balance of [
      { ...validInput().balance, address: ADDRESS.toLowerCase() },
      { ...validInput().balance, retrievedAtMs: -1 },
      { ...validInput().balance, retrievedAtMs: Number.MAX_SAFE_INTEGER },
      { ...validInput().balance, block: { kind: "tag", tag: "unsafe" } },
      { ...validInput().balance, block: { kind: "number", number: -1n } },
      {
        ...validInput().balance,
        block: { kind: "tag", tag: "latest", number: 1n },
      },
      { ...validInput().balance, source: "other" },
    ]) {
      expectCode(NATIVE_SEND_VALIDATION.BalanceInvalid, {
        balance: balance as NativeSendReviewInput["balance"],
      });
    }

    const accessor = { ...validInput().balance };
    Object.defineProperty(accessor, "baseUnits", {
      enumerable: true,
      get: () => 2_000_000_000_000_000_000n,
    });
    expectCode(NATIVE_SEND_VALIDATION.BalanceInvalid, { balance: accessor });
  });

  test("rejects an amount above the bound native balance", () => {
    expectCode(NATIVE_SEND_VALIDATION.AmountExceedsBalance, {
      balance: { ...validInput().balance, baseUnits: 1n },
      amountDecimal: "0.000000000000000002",
    });
    const exact = createNativeSendReview({
      ...validInput(),
      balance: { ...validInput().balance, baseUnits: 1n },
      amountDecimal: "0.000000000000000001",
    });
    assert.equal(exact.amount.remainingBaseUnits, 0n);
  });

  test("rejects extra fields, missing fields, accessors, symbols, and prototypes", () => {
    assert.throws(
      () =>
        createNativeSendReview({
          ...validInput(),
          fee: 1n,
        } as unknown as NativeSendReviewInput),
      (error) =>
        error instanceof NativeSendValidationError &&
        error.code === NATIVE_SEND_VALIDATION.InvalidShape,
    );

    const missing = { ...validInput() } as Record<string, unknown>;
    delete missing.chainId;
    assert.throws(
      () => createNativeSendReview(missing as unknown as NativeSendReviewInput),
      (error) =>
        error instanceof NativeSendValidationError &&
        error.code === NATIVE_SEND_VALIDATION.InvalidShape,
    );

    const accessor = validInput();
    Object.defineProperty(accessor, "amountDecimal", {
      enumerable: true,
      get: () => "1",
    });
    assert.throws(() => createNativeSendReview(accessor));

    const symbolInput = validInput() as NativeSendReviewInput & {
      [key: symbol]: boolean;
    };
    Object.defineProperty(symbolInput, Symbol("hidden"), {
      enumerable: true,
      value: true,
    });
    assert.throws(() => createNativeSendReview(symbolInput));

    assert.throws(() =>
      createNativeSendReview(
        new (class {
          signerId = validInput().signerId;
          signerType = validInput().signerType;
          signerAddress = validInput().signerAddress;
          signerVaultId = validInput().signerVaultId;
          signerDerivationPath = validInput().signerDerivationPath;
          chainId = validInput().chainId;
          chainName = validInput().chainName;
          currencySymbol = validInput().currencySymbol;
          currencyDecimals = validInput().currencyDecimals;
          testnet = validInput().testnet;
          networkAvailable = validInput().networkAvailable;
          balance = validInput().balance;
          recipientAddress = validInput().recipientAddress;
          amountDecimal = validInput().amountDecimal;
        })() as NativeSendReviewInput,
      ),
    );
  });

  test("rejects malformed or embellished contact provenance", () => {
    expectCode(NATIVE_SEND_VALIDATION.ContactInvalid, {
      recipientContact: {
        kind: "contact",
        contactId: CONTACT_ID,
        label: " Vitalik",
        address: RECIPIENT,
        contactUpdatedAt: 42,
        trust: "local-unverified",
      },
    });
    expectCode(NATIVE_SEND_VALIDATION.ContactInvalid, {
      recipientContact: {
        kind: "contact",
        contactId: "contact:bad",
        label: "Vitalik",
        address: RECIPIENT,
        contactUpdatedAt: 42,
        trust: "local-unverified",
      },
    });
    expectCode(NATIVE_SEND_VALIDATION.ContactInvalid, {
      recipientContact: {
        kind: "contact",
        contactId: CONTACT_ID,
        label: "Vitalik",
        address: RECIPIENT,
        contactUpdatedAt: 42,
        trust: "local-unverified",
        note: "not part of provenance",
      } as unknown as NonNullable<NativeSendReviewInput["recipientContact"]>,
    });
    expectCode(NATIVE_SEND_VALIDATION.ContactInvalid, {
      recipientContact: {
        kind: "contact",
        contactId: CONTACT_ID,
        label: "Vitalik",
        address: RECIPIENT,
        contactUpdatedAt: 0,
        trust: "local-unverified",
      },
    });
    expectCode(NATIVE_SEND_VALIDATION.ContactInvalid, {
      recipientContact: {
        kind: "contact",
        contactId: CONTACT_ID,
        label: "Vitalik",
        address: RECIPIENT,
        contactUpdatedAt: 42,
        trust: "verified" as "local-unverified",
      },
    });
  });
});
