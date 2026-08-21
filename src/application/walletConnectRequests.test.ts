import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { keccak256, Wallet } from "ethers";

import {
  createSecretAccount,
  createWatchOnlyAccount,
  type Account,
} from "../domain/account";
import {
  createSessionGrant,
  EIP712_V3_METHOD,
  EIP712_V4_METHOD,
  supportedSessionMethods,
  type IncomingSessionRequest,
  type SupportedSessionMethod,
} from "../domain/walletConnect";
import {
  resolveWalletConnectRequest,
  type WalletConnectRequestRuntime,
} from "./walletConnectRequests";

const now = 1_800_000_000;
const topic = "a".repeat(64);
const wallet = new Wallet(
  "0x0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
);
const signer = createSecretAccount({
  type: "seed",
  address: wallet.address,
  vaultId: "0123456789abcdef0123456789abcdef",
  derivationPath: "m/44'/60'/0'/0/0",
});
const request: IncomingSessionRequest = Object.freeze({
  topic,
  id: 7,
  chainId: "eip155:1",
  method: "personal_sign",
  params: Object.freeze(["hello", signer.address]),
  expiresAt: now + 300,
});

const typedDataPayload = JSON.stringify({
  types: {
    EIP712Domain: [
      { name: "name", type: "string" },
      { name: "chainId", type: "uint256" },
    ],
    Message: [{ name: "contents", type: "string" }],
  },
  primaryType: "Message",
  domain: { name: "Example", chainId: 1 },
  message: { contents: "Hello, Wren!" },
});

function runtime(
  account: Account = signer,
  supportedMethods: readonly SupportedSessionMethod[] = supportedSessionMethods(
    account,
    account.type !== "watch",
  ),
): WalletConnectRequestRuntime {
  return Object.freeze({
    grant: createSessionGrant(topic, now + 3_600, {
      eip155: {
        accounts: [`eip155:1:${account.address}`],
        methods: [...supportedMethods],
      },
    }),
    account,
    supportedMethods,
    requester: { label: "Example", url: "https://example.com" },
  });
}

async function unexpectedEip712V4(): Promise<never> {
  throw new Error("must not run");
}

describe("WalletConnect request resolution", () => {
  test("revalidates the exact signer before native review and settlement", async () => {
    const signature = await wallet.signMessage("hello");
    let reads = 0;
    const resolution = await resolveWalletConnectRequest(request, {
      nowSeconds: () => now,
      readRuntime: () => {
        reads += 1;
        return runtime();
      },
      eip712V4: unexpectedEip712V4,
      personalSign: async (account, review) => {
        assert.equal(account.id, signer.id);
        assert.equal(review.messageHex, "0x68656c6c6f");
        return Object.freeze({
          outcome: "signed",
          identity: review.identity,
          signature,
        });
      },
    });

    assert.deepEqual(resolution, { outcome: "result", value: signature });
    assert.equal(reads, 3);
  });

  test("does not launch native review after account or capability changes", async () => {
    let signingCalls = 0;
    let reads = 0;
    const other = createSecretAccount({
      type: "seed",
      address: signer.address,
      vaultId: "fedcba9876543210fedcba9876543210",
      derivationPath: "m/44'/60'/0'/0/0",
    });
    const resolution = await resolveWalletConnectRequest(request, {
      nowSeconds: () => now,
      readRuntime: () => {
        reads += 1;
        return reads === 1 ? runtime() : runtime(other);
      },
      eip712V4: unexpectedEip712V4,
      personalSign: async () => {
        signingCalls += 1;
        throw new Error("must not run");
      },
    });

    assert.equal(resolution.outcome, "error");
    assert.equal(signingCalls, 0);
  });

  test("discards a signature when the session, signer, or request expires during review", async () => {
    const signature = await wallet.signMessage("hello");
    for (const change of ["session", "signer", "expiry"] as const) {
      let reads = 0;
      let clock = now;
      const resolution = await resolveWalletConnectRequest(request, {
        nowSeconds: () => clock,
        readRuntime: () => {
          reads += 1;
          if (reads < 3) return runtime();
          if (change === "session") return undefined;
          if (change === "signer") {
            return runtime(
              createWatchOnlyAccount(
                "0x0000000000000000000000000000000000000001",
              ),
            );
          }
          clock = request.expiresAt;
          return runtime();
        },
        eip712V4: unexpectedEip712V4,
        personalSign: async (_account, review) => ({
          outcome: "signed",
          identity: review.identity,
          signature,
        }),
      });

      assert.equal(resolution.outcome, "error", change);
    }
  });

  test("maps rejection to 4001 and malformed or unauthorized requests to 4100", async () => {
    const rejected = await resolveWalletConnectRequest(request, {
      nowSeconds: () => now,
      readRuntime: () => runtime(),
      eip712V4: unexpectedEip712V4,
      personalSign: async (_account, review) => ({
        outcome: "rejected",
        identity: review.identity,
      }),
    });
    assert.deepEqual(rejected, {
      outcome: "error",
      code: 4001,
      message: "User rejected the request.",
    });

    const unauthorized = await resolveWalletConnectRequest(
      {
        ...request,
        params: ["hello", "0x0000000000000000000000000000000000000001"],
      },
      {
        nowSeconds: () => now,
        readRuntime: () => runtime(),
        eip712V4: unexpectedEip712V4,
        personalSign: async () => {
          throw new Error("must not run");
        },
      },
    );
    assert.equal(unauthorized.outcome, "error");
    if (unauthorized.outcome === "error") assert.equal(unauthorized.code, 4100);
  });

  test("answers discovery methods without invoking the signer", async () => {
    const watch = createWatchOnlyAccount(signer.address);
    const resolution = await resolveWalletConnectRequest(
      { ...request, method: "eth_accounts", params: [] },
      {
        nowSeconds: () => now,
        readRuntime: () => runtime(watch),
        eip712V4: unexpectedEip712V4,
        personalSign: async () => {
          throw new Error("must not run");
        },
      },
    );
    assert.deepEqual(resolution, {
      outcome: "result",
      value: [watch.address.toLowerCase()],
    });

    const malformed = await resolveWalletConnectRequest(
      { ...request, method: "eth_accounts", params: ["unexpected"] },
      {
        nowSeconds: () => now,
        readRuntime: () => runtime(watch),
        eip712V4: unexpectedEip712V4,
        personalSign: async () => {
          throw new Error("must not run");
        },
      },
    );
    assert.equal(malformed.outcome, "error");
  });

  test("creates the exact EIP-712 v4 review and invokes only the v4 signer", async () => {
    const signature = `0x${"12".repeat(65)}`;
    const eip712Request: IncomingSessionRequest = {
      ...request,
      id: 8,
      method: EIP712_V4_METHOD,
      params: [signer.address, typedDataPayload],
    };
    let personalCalls = 0;
    let eip712Calls = 0;
    const resolution = await resolveWalletConnectRequest(eip712Request, {
      nowSeconds: () => now,
      readRuntime: () =>
        runtime(signer, supportedSessionMethods(signer, false, true)),
      personalSign: async () => {
        personalCalls += 1;
        throw new Error("must not run");
      },
      eip712V4: async (account, review) => {
        eip712Calls += 1;
        assert.equal(account.id, signer.id);
        assert.equal(review.identity, `${topic}:8`);
        assert.equal(review.chainId, "eip155:1");
        assert.equal(review.address, signer.address.toLowerCase());
        assert.equal(
          review.typedDataHex,
          `0x${Buffer.from(typedDataPayload, "utf8").toString("hex")}`,
        );
        assert.equal(review.signedData.message.contents, "Hello, Wren!");
        return { outcome: "signed", identity: review.identity, signature };
      },
    });

    assert.deepEqual(resolution, { outcome: "result", value: signature });
    assert.equal(eip712Calls, 1);
    assert.equal(personalCalls, 0);
  });

  test("preserves exact V3 bytes and validates native evidence before settlement", async () => {
    const signature = `0x${"12".repeat(65)}` as `0x${string}`;
    const v3Request: IncomingSessionRequest = {
      ...request,
      id: 9,
      method: EIP712_V3_METHOD,
      params: [signer.address, typedDataPayload],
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
    let v3Calls = 0;
    let v4Calls = 0;
    const resolution = await resolveWalletConnectRequest(v3Request, {
      nowSeconds: () => now,
      readRuntime: () => runtime(signer, methods),
      personalSign: async () => {
        throw new Error("must not run");
      },
      eip712V4: async () => {
        v4Calls += 1;
        throw new Error("must not run");
      },
      eip712V3: async (account, review) => {
        v3Calls += 1;
        assert.equal(account.id, signer.id);
        assert.equal(review.identity, `${topic}:9`);
        assert.equal(review.version, "V3");
        assert.equal(review.signable, false);
        assert.equal(
          review.typedDataHex,
          `0x${Buffer.from(typedDataPayload, "utf8").toString("hex")}`,
        );
        return {
          outcome: "signed",
          identity: review.identity,
          inputCommitment: keccak256(review.typedDataHex) as `0x${string}`,
          digest: `0x${"34".repeat(32)}`,
          signature,
          signer: review.address,
        };
      },
    });

    assert.deepEqual(resolution, { outcome: "result", value: signature });
    assert.equal(v3Calls, 1);
    assert.equal(v4Calls, 0);
  });

  test("rejects malformed V3 params and mismatched native evidence", async () => {
    const methods = supportedSessionMethods(
      signer,
      false,
      false,
      false,
      false,
      false,
      true,
    );
    const v3Request: IncomingSessionRequest = {
      ...request,
      method: EIP712_V3_METHOD,
      params: [signer.address, typedDataPayload],
    };
    for (const params of [
      [signer.address],
      [typedDataPayload, signer.address],
      [signer.address, { typedDataPayload }],
      ["0x0000000000000000000000000000000000000001", typedDataPayload],
    ]) {
      let calls = 0;
      const resolution = await resolveWalletConnectRequest(
        { ...v3Request, params },
        {
          nowSeconds: () => now,
          readRuntime: () => runtime(signer, methods),
          personalSign: async () => {
            throw new Error("must not run");
          },
          eip712V4: unexpectedEip712V4,
          eip712V3: async () => {
            calls += 1;
            throw new Error("must not run");
          },
        },
      );
      assert.equal(resolution.outcome, "error");
      assert.equal(calls, 0);
    }

    const mismatched = await resolveWalletConnectRequest(v3Request, {
      nowSeconds: () => now,
      readRuntime: () => runtime(signer, methods),
      personalSign: async () => {
        throw new Error("must not run");
      },
      eip712V4: unexpectedEip712V4,
      eip712V3: async (_account, review) => ({
        outcome: "signed",
        identity: review.identity,
        inputCommitment: `0x${"00".repeat(32)}`,
        digest: `0x${"34".repeat(32)}`,
        signature: `0x${"12".repeat(65)}`,
        signer: review.address,
      }),
    });
    assert.deepEqual(mismatched, {
      outcome: "error",
      code: 4100,
      message: "Request is not authorized by this Wren session.",
    });
  });

  test("rejects malformed, reversed, object, and wrong-address v4 params", async () => {
    const eip712Request: IncomingSessionRequest = {
      ...request,
      method: EIP712_V4_METHOD,
      params: [signer.address, typedDataPayload],
    };
    for (const params of [
      [signer.address],
      [typedDataPayload, signer.address],
      [signer.address, { typedDataPayload }],
      ["0x0000000000000000000000000000000000000001", typedDataPayload],
    ]) {
      let calls = 0;
      const resolution = await resolveWalletConnectRequest(
        { ...eip712Request, params },
        {
          nowSeconds: () => now,
          readRuntime: () =>
            runtime(signer, supportedSessionMethods(signer, false, true)),
          personalSign: async () => {
            throw new Error("must not run");
          },
          eip712V4: async () => {
            calls += 1;
            throw new Error("must not run");
          },
        },
      );
      assert.equal(resolution.outcome, "error");
      assert.equal(calls, 0);
    }
  });

  test("rejects v4 for watch accounts and re-admits live signer, session, and expiry", async () => {
    const eip712Request: IncomingSessionRequest = {
      ...request,
      method: EIP712_V4_METHOD,
      params: [signer.address, typedDataPayload],
    };
    const watch = createWatchOnlyAccount(signer.address);
    let calls = 0;
    const watchResult = await resolveWalletConnectRequest(eip712Request, {
      nowSeconds: () => now,
      readRuntime: () =>
        runtime(watch, [
          "eth_accounts",
          "eth_requestAccounts",
          EIP712_V4_METHOD,
        ]),
      personalSign: async () => {
        throw new Error("must not run");
      },
      eip712V4: async () => {
        calls += 1;
        throw new Error("must not run");
      },
    });
    assert.equal(watchResult.outcome, "error");
    assert.equal(calls, 0);

    for (const change of ["signer", "session", "expiry"] as const) {
      let reads = 0;
      let clock = now;
      const resolution = await resolveWalletConnectRequest(eip712Request, {
        nowSeconds: () => clock,
        readRuntime: () => {
          reads += 1;
          if (reads < 3)
            return runtime(
              signer,
              supportedSessionMethods(signer, false, true),
            );
          if (change === "session") return undefined;
          if (change === "signer") {
            return runtime(createWatchOnlyAccount(signer.address), [
              "eth_accounts",
              "eth_requestAccounts",
              EIP712_V4_METHOD,
            ]);
          }
          clock = eip712Request.expiresAt;
          return runtime(signer, supportedSessionMethods(signer, false, true));
        },
        personalSign: async () => {
          throw new Error("must not run");
        },
        eip712V4: async (_account, review) => ({
          outcome: "signed",
          identity: review.identity,
          signature: `0x${"34".repeat(65)}`,
        }),
      });
      assert.equal(resolution.outcome, "error", change);
    }
  });

  test("fails closed for a wrong v4 result identity or rejected result", async () => {
    const eip712Request: IncomingSessionRequest = {
      ...request,
      method: EIP712_V4_METHOD,
      params: [signer.address, typedDataPayload],
    };
    const resolution = await resolveWalletConnectRequest(eip712Request, {
      nowSeconds: () => now,
      readRuntime: () =>
        runtime(signer, supportedSessionMethods(signer, false, true)),
      personalSign: async () => {
        throw new Error("must not run");
      },
      eip712V4: async () => ({
        outcome: "signed",
        identity: `${topic}:other`,
        signature: `0x${"56".repeat(65)}`,
      }),
    });

    assert.deepEqual(resolution, {
      outcome: "error",
      code: 4100,
      message: "Request is not authorized by this Wren session.",
    });

    const rejected = await resolveWalletConnectRequest(eip712Request, {
      nowSeconds: () => now,
      readRuntime: () =>
        runtime(signer, supportedSessionMethods(signer, false, true)),
      personalSign: async () => {
        throw new Error("must not run");
      },
      eip712V4: async (_account, review) => ({
        outcome: "rejected",
        identity: review.identity,
      }),
    });
    assert.deepEqual(rejected, {
      outcome: "error",
      code: 4001,
      message: "User rejected the request.",
    });
  });
});
