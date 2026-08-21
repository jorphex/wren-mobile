import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  admitSessionRequest,
  createSessionGrant,
  EIP712_V3_METHOD,
  EIP712_V4_METHOD,
  PERSONAL_SIGN_METHOD,
  SessionAdmissionError,
  supportedSessionMethods,
  WALLET_CALL_SESSION_METHODS,
  type IncomingSessionRequest,
  type SessionAdmissionContext,
  type SessionGrant,
} from "./walletConnect";
import { createSecretAccount, createWatchOnlyAccount } from "./account";

const topic = "a".repeat(64);
const now = 1_800_000_000;
const grant: SessionGrant = createSessionGrant(topic, now + 3_600, {
  eip155: {
    chains: ["eip155:1"],
    accounts: ["eip155:1:0x000000000000000000000000000000000000dEaD"],
    methods: ["eth_accounts", "eth_requestAccounts"],
  },
});
const request: IncomingSessionRequest = Object.freeze({
  topic,
  id: 7,
  chainId: "eip155:1",
  method: "eth_accounts",
  params: Object.freeze([]),
  expiresAt: now + 300,
});
const watchAccount = createWatchOnlyAccount(
  "0x000000000000000000000000000000000000dEaD",
);
const watchContext: SessionAdmissionContext = Object.freeze({
  account: watchAccount,
  supportedMethods: supportedSessionMethods(watchAccount, false),
});

function expectFailure(
  code: SessionAdmissionError["code"],
  update: Partial<IncomingSessionRequest>,
) {
  assert.throws(
    () =>
      admitSessionRequest(grant, { ...request, ...update }, now, watchContext),
    (error) => error instanceof SessionAdmissionError && error.code === code,
  );
}

describe("WalletConnect request admission", () => {
  test("keeps personal and EIP-712 V3/V4 capabilities independently enabled", () => {
    const signer = createSecretAccount({
      type: "seed",
      address: watchAccount.address,
      vaultId: "0123456789abcdef0123456789abcdef",
      derivationPath: "m/44'/60'/0'/0/0",
    });

    assert.deepEqual(supportedSessionMethods(signer, false, false), [
      "eth_accounts",
      "eth_requestAccounts",
    ]);
    assert.deepEqual(supportedSessionMethods(signer, true, false), [
      "eth_accounts",
      "eth_requestAccounts",
      PERSONAL_SIGN_METHOD,
    ]);
    assert.deepEqual(supportedSessionMethods(signer, false, true), [
      "eth_accounts",
      "eth_requestAccounts",
      EIP712_V4_METHOD,
    ]);
    assert.deepEqual(supportedSessionMethods(signer, true, true), [
      "eth_accounts",
      "eth_requestAccounts",
      PERSONAL_SIGN_METHOD,
      EIP712_V4_METHOD,
    ]);
    assert.deepEqual(
      supportedSessionMethods(signer, false, false, false, false, false, true),
      ["eth_accounts", "eth_requestAccounts", EIP712_V3_METHOD],
    );
    assert.deepEqual(
      supportedSessionMethods(signer, false, true, false, false, false, true),
      [
        "eth_accounts",
        "eth_requestAccounts",
        EIP712_V3_METHOD,
        EIP712_V4_METHOD,
      ],
    );
    assert.deepEqual(supportedSessionMethods(watchAccount, true, true), [
      "eth_accounts",
      "eth_requestAccounts",
    ]);
    const advertised = supportedSessionMethods(signer, true, true);
    for (const method of [
      "wallet_sendCalls",
      "wallet_getCallsStatus",
      "wallet_showCallsStatus",
      "wallet_getCapabilities",
      "eth_sendTransaction",
      "wallet_switchEthereumChain",
      "wallet_addEthereumChain",
      "eth_sign",
      EIP712_V3_METHOD,
    ]) {
      assert.equal(advertised.includes(method as never), false, method);
    }
    assert.deepEqual(supportedSessionMethods(signer, true, true, true), [
      "eth_accounts",
      "eth_requestAccounts",
      PERSONAL_SIGN_METHOD,
      EIP712_V4_METHOD,
      ...WALLET_CALL_SESSION_METHODS,
    ]);
    assert.deepEqual(supportedSessionMethods(watchAccount, true, true, true), [
      "eth_accounts",
      "eth_requestAccounts",
    ]);
    assert.deepEqual(
      supportedSessionMethods(signer, false, false, false, false, true),
      ["eth_accounts", "eth_requestAccounts", "wallet_switchEthereumChain"],
    );
  });

  test("admits EIP-712 V3 only with its exact selected capability", () => {
    const signer = createSecretAccount({
      type: "seed",
      address: watchAccount.address,
      vaultId: "0123456789abcdef0123456789abcdef",
      derivationPath: "m/44'/60'/0'/0/0",
    });
    const v3Grant = createSessionGrant(topic, now + 3_600, {
      "eip155:1": {
        accounts: [...grant.accounts],
        methods: [EIP712_V3_METHOD],
      },
    });
    const v3Request = {
      ...request,
      method: EIP712_V3_METHOD,
      params: [signer.address, "{}"],
    };
    const methods = supportedSessionMethods(
      signer,
      false,
      false,
      false,
      false,
      false,
      true,
    );
    assert.equal(
      admitSessionRequest(v3Grant, v3Request, now, {
        account: signer,
        supportedMethods: methods,
      }).method,
      EIP712_V3_METHOD,
    );
    assert.throws(
      () =>
        admitSessionRequest(v3Grant, v3Request, now, {
          account: signer,
          supportedMethods: supportedSessionMethods(signer, false),
        }),
      (error) =>
        error instanceof SessionAdmissionError &&
        error.code === "method-unsupported",
    );
  });

  test("derives approved chains from CAIP-10 accounts", () => {
    const account = "0x000000000000000000000000000000000000dEaD";
    const derived = createSessionGrant(topic, now + 300, {
      eip155: {
        accounts: [`eip155:1:${account}`, `eip155:10:${account}`],
        methods: ["eth_accounts"],
      },
    });

    assert.deepEqual(derived.chains, ["eip155:1", "eip155:10"]);
    assert.deepEqual(derived.accounts, [
      `eip155:1:${account}`,
      `eip155:10:${account}`,
    ]);
  });

  test("admits an exact approved request into an immutable local identity", () => {
    const admitted = admitSessionRequest(grant, request, now, watchContext);

    assert.equal(admitted.identity, `${topic}:7`);
    assert.equal(
      admitted.account,
      "0x000000000000000000000000000000000000dead",
    );
    assert.equal(admitted.method, "eth_accounts");
    assert.equal(Object.isFrozen(admitted), true);
  });

  test("rejects wrong-session and expired requests", () => {
    expectFailure("invalid-session", { topic: "b".repeat(64) });
    expectFailure("request-expired", { expiresAt: now });
    expectFailure("request-expired", { expiresAt: grant.expiresAt + 1 });
    expectFailure("request-expired", { expiresAt: now + 901 });
  });

  test("rejects unapproved chains and methods", () => {
    expectFailure("chain-not-approved", { chainId: "eip155:10" });
    expectFailure("method-not-approved", { method: "personal_sign" });
  });

  test("distinguishes approved but unsupported methods", () => {
    assert.throws(
      () =>
        admitSessionRequest(
          createSessionGrant(topic, now + 3_600, {
            eip155: {
              chains: ["eip155:1"],
              accounts: [...grant.accounts],
              methods: [...grant.methods, "personal_sign"],
            },
          }),
          { ...request, method: "personal_sign" },
          now,
          watchContext,
        ),
      (error) =>
        error instanceof SessionAdmissionError &&
        error.code === "method-unsupported",
    );
  });

  test("rejects requests when the selected chain has no approved account", () => {
    const chainGrant = createSessionGrant(topic, now + 3_600, {
      eip155: {
        chains: ["eip155:10"],
        accounts: ["eip155:1:0x000000000000000000000000000000000000dEaD"],
        methods: ["eth_accounts"],
      },
    });

    assert.throws(
      () =>
        admitSessionRequest(
          chainGrant,
          { ...request, chainId: "eip155:10" },
          now,
          watchContext,
        ),
      (error) =>
        error instanceof SessionAdmissionError &&
        error.code === "account-not-approved",
    );
  });

  test("admits personal_sign only for an approved selected signer with a live signing capability", () => {
    const signer = createSecretAccount({
      type: "seed",
      address: watchAccount.address,
      vaultId: "0123456789abcdef0123456789abcdef",
      derivationPath: "m/44'/60'/0'/0/0",
    });
    const signingGrant = createSessionGrant(topic, now + 3_600, {
      eip155: {
        chains: ["eip155:1"],
        accounts: [...grant.accounts],
        methods: [...grant.methods, PERSONAL_SIGN_METHOD],
      },
    });
    const signingRequest = {
      ...request,
      method: PERSONAL_SIGN_METHOD,
      params: ["hello", signer.address],
    };

    const admitted = admitSessionRequest(signingGrant, signingRequest, now, {
      account: signer,
      supportedMethods: supportedSessionMethods(signer, true),
    });
    assert.equal(admitted.method, PERSONAL_SIGN_METHOD);
    assert.equal(admitted.account, signer.address.toLowerCase());

    assert.throws(
      () =>
        admitSessionRequest(signingGrant, signingRequest, now, {
          account: signer,
          supportedMethods: supportedSessionMethods(signer, false),
        }),
      (error) =>
        error instanceof SessionAdmissionError &&
        error.code === "method-unsupported",
    );
  });

  test("admits EIP-712 v4 only in its approved EIP-155 chain namespace", () => {
    const signer = createSecretAccount({
      type: "seed",
      address: watchAccount.address,
      vaultId: "0123456789abcdef0123456789abcdef",
      derivationPath: "m/44'/60'/0'/0/0",
    });
    const eip712Request = {
      ...request,
      method: EIP712_V4_METHOD,
      params: [signer.address, "{}"],
    };
    const sameChainGrant = createSessionGrant(topic, now + 3_600, {
      "eip155:1": {
        accounts: [...grant.accounts],
        methods: [EIP712_V4_METHOD],
      },
    });
    const admitted = admitSessionRequest(sameChainGrant, eip712Request, now, {
      account: signer,
      supportedMethods: supportedSessionMethods(signer, false, true),
    });
    assert.equal(admitted.method, EIP712_V4_METHOD);

    for (const deniedGrant of [
      createSessionGrant(topic, now + 3_600, {
        "eip155:1": {
          accounts: [...grant.accounts],
          methods: ["eth_accounts"],
        },
        "eip155:10": {
          accounts: [`eip155:10:${signer.address}`],
          methods: [EIP712_V4_METHOD],
        },
      }),
      createSessionGrant(topic, now + 3_600, {
        eip155: {
          chains: ["eip155:1"],
          accounts: [...grant.accounts],
          methods: ["eth_accounts"],
        },
        solana: {
          accounts: ["solana:mainnet:attacker"],
          methods: [EIP712_V4_METHOD],
        },
      }),
    ]) {
      assert.throws(
        () =>
          admitSessionRequest(deniedGrant, eip712Request, now, {
            account: signer,
            supportedMethods: supportedSessionMethods(signer, false, true),
          }),
        (error) =>
          error instanceof SessionAdmissionError &&
          error.code === "method-not-approved",
      );
    }

    assert.throws(
      () =>
        admitSessionRequest(sameChainGrant, eip712Request, now, {
          account: watchAccount,
          supportedMethods: supportedSessionMethods(watchAccount, false, true),
        }),
      (error) =>
        error instanceof SessionAdmissionError &&
        error.code === "method-unsupported",
    );
  });

  test("never substitutes another approved account for the selected account", () => {
    const other = createWatchOnlyAccount(
      "0x0000000000000000000000000000000000000001",
    );
    assert.throws(
      () =>
        admitSessionRequest(grant, request, now, {
          account: other,
          supportedMethods: supportedSessionMethods(other, false),
        }),
      (error) =>
        error instanceof SessionAdmissionError &&
        error.code === "account-not-approved",
    );

    const multiAccountGrant = createSessionGrant(topic, now + 3_600, {
      eip155: {
        chains: ["eip155:1"],
        accounts: [...grant.accounts, `eip155:1:${other.address}`],
        methods: [...grant.methods],
      },
    });
    const admitted = admitSessionRequest(multiAccountGrant, request, now, {
      account: other,
      supportedMethods: supportedSessionMethods(other, false),
    });
    assert.equal(admitted.account, other.address.toLowerCase());
  });

  test("keeps method authorization bound to the same EIP-155 chain namespace", () => {
    const crossNamespace = createSessionGrant(topic, now + 3_600, {
      eip155: {
        chains: ["eip155:1"],
        accounts: [...grant.accounts],
        methods: ["eth_accounts"],
      },
      solana: {
        accounts: ["solana:mainnet:attacker"],
        methods: [PERSONAL_SIGN_METHOD],
      },
    });
    const signer = createSecretAccount({
      type: "seed",
      address: watchAccount.address,
      vaultId: "0123456789abcdef0123456789abcdef",
      derivationPath: "m/44'/60'/0'/0/0",
    });
    assert.throws(
      () =>
        admitSessionRequest(
          crossNamespace,
          { ...request, method: PERSONAL_SIGN_METHOD },
          now,
          {
            account: signer,
            supportedMethods: supportedSessionMethods(signer, true),
          },
        ),
      (error) =>
        error instanceof SessionAdmissionError &&
        error.code === "method-not-approved",
    );

    const crossChain = createSessionGrant(topic, now + 3_600, {
      "eip155:1": {
        accounts: [...grant.accounts],
        methods: ["eth_accounts"],
      },
      "eip155:10": {
        accounts: [`eip155:10:${watchAccount.address}`],
        methods: [PERSONAL_SIGN_METHOD],
      },
    });
    assert.throws(
      () =>
        admitSessionRequest(
          crossChain,
          { ...request, method: PERSONAL_SIGN_METHOD },
          now,
          {
            account: signer,
            supportedMethods: supportedSessionMethods(signer, true),
          },
        ),
      (error) =>
        error instanceof SessionAdmissionError &&
        error.code === "method-not-approved",
    );
  });
});
