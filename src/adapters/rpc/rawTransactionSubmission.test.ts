import assert from "node:assert/strict";
import { test } from "node:test";

import {
  hashAuthorization,
  keccak256,
  Transaction,
  Wallet,
  ZeroAddress,
} from "ethers";

import type { RpcEndpoint, RpcTransport } from "../../ports/rpc";
import {
  RawTransactionSubmissionAdapter,
  RawTransactionSubmissionError,
  RAW_TRANSACTION_SUBMISSION_MAX_RESPONSE_BYTES,
} from "./rawTransactionSubmission";
import { computeRpcConfigFingerprint } from "./router";

const endpointA = { id: "primary", url: "https://primary.example/rpc" };
const endpointB = { id: "backup", url: "https://backup.example/rpc" };
const signer = new Wallet(
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
);

function signedType2(chainId = 1) {
  const transaction = Transaction.from({
    type: 2,
    chainId,
    nonce: 7,
    to: "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045",
    value: 1n,
    gasLimit: 21_000n,
    maxFeePerGas: 2_000_000_000n,
    maxPriorityFeePerGas: 1_000_000_000n,
    data: "0x",
    accessList: [],
  });
  transaction.signature = signer.signingKey.sign(transaction.unsignedHash);
  return Object.freeze({
    rawTransaction: transaction.serialized,
    expectedHash: keccak256(transaction.serialized),
  });
}

function signedType4() {
  const authorization = {
    address: ZeroAddress,
    chainId: 1n,
    nonce: 8n,
  };
  const transaction = Transaction.from({
    type: 4,
    chainId: 1n,
    nonce: 7,
    to: signer.address,
    value: 0n,
    data: "0x",
    gasLimit: 55_000n,
    maxFeePerGas: 2_000_000_000n,
    maxPriorityFeePerGas: 1_000_000_000n,
    accessList: [],
    authorizationList: [
      {
        ...authorization,
        signature: signer.signingKey.sign(hashAuthorization(authorization)),
      },
    ],
  });
  transaction.signature = signer.signingKey.sign(transaction.unsignedHash);
  return Object.freeze({
    rawTransaction: transaction.serialized,
    expectedHash: keccak256(transaction.serialized),
  });
}

const signed = signedType2();

test("broadcasts only on an endpoint with the approved reference block", async () => {
  const referenceBlock = { number: "0x20", hash: `0x${"a".repeat(64)}` };
  const transport = new FakeTransport([
    (_url, init) => reply(init, "0x1"),
    (_url, init) => reply(init, null),
    (_url, init) => reply(init, "0x1"),
    (_url, init) => reply(init, referenceBlock),
    (url, init) => {
      assert.equal(url, endpointB.url);
      assert.deepEqual(JSON.parse(String(init.body)).params, [
        signed.rawTransaction,
      ]);
      return reply(init, signed.expectedHash);
    },
  ]);
  const submission = new RawTransactionSubmissionAdapter({
    chainId: "eip155:1",
    endpoints: [endpointA, endpointB],
    referenceBlock,
    transport,
  });
  await submission.submitExact(signed);
  assert.deepEqual(
    transport.calls.map(({ init }) => JSON.parse(String(init.body)).method),
    [
      "eth_chainId",
      "eth_getBlockByNumber",
      "eth_chainId",
      "eth_getBlockByNumber",
      "eth_sendRawTransaction",
    ],
  );
});

function response(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function reply(init: RequestInit, result: unknown): Response {
  const request = JSON.parse(String(init.body)) as { readonly id: number };
  return response({ jsonrpc: "2.0", id: request.id, result });
}

function remoteError(init: RequestInit, message: string): Response {
  const request = JSON.parse(String(init.body)) as { readonly id: number };
  return response({
    jsonrpc: "2.0",
    id: request.id,
    error: { code: -32_000, message },
  });
}

type Outcome =
  | Response
  | Error
  | Promise<Response>
  | ((url: string, init: RequestInit) => Response | Promise<Response>);

class FakeTransport implements RpcTransport {
  readonly calls: { readonly url: string; readonly init: RequestInit }[] = [];

  constructor(private readonly outcomes: Outcome[]) {}

  async fetch(url: string, init: RequestInit): Promise<Response> {
    this.calls.push({ url, init });
    const outcome = this.outcomes.shift();
    if (!outcome) throw new Error("missing fake response");
    if (outcome instanceof Error) throw outcome;
    if (typeof outcome === "function") return outcome(url, init);
    return outcome;
  }
}

function adapter(
  transport: RpcTransport,
  endpoints: readonly RpcEndpoint[] = [endpointA],
  timeoutMs?: number,
) {
  return new RawTransactionSubmissionAdapter({
    chainId: "eip155:1",
    endpoints,
    transport,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  });
}

function assertSubmissionError(
  code: RawTransactionSubmissionError["code"],
): (error: unknown) => boolean {
  return (error: unknown) => {
    assert.ok(error instanceof RawTransactionSubmissionError);
    assert.equal(error.code, code);
    assert.equal(error.message, "Raw transaction submission failed");
    assert.equal(error.message.includes("example"), false);
    return true;
  };
}

test("submits one exact canonical transaction after live chain verification", async () => {
  const transport = new FakeTransport([
    (_url, init) => reply(init, "0x1"),
    (_url, init) => reply(init, signed.expectedHash),
  ]);
  const submission = adapter(transport);

  assert.equal(submission.getChainId(), "eip155:1");
  assert.equal(
    submission.getConfigFingerprint(),
    computeRpcConfigFingerprint({
      chainId: "eip155:1",
      endpoints: [endpointA],
    }),
  );
  assert.deepEqual(await submission.submitExact(signed), {
    transactionHash: signed.expectedHash,
  });

  assert.equal(transport.calls.length, 2);
  const verification = JSON.parse(String(transport.calls[0]?.init.body));
  const broadcast = JSON.parse(String(transport.calls[1]?.init.body));
  assert.deepEqual(
    { method: verification.method, params: verification.params },
    { method: "eth_chainId", params: [] },
  );
  assert.deepEqual(
    { method: broadcast.method, params: broadcast.params },
    { method: "eth_sendRawTransaction", params: [signed.rawTransaction] },
  );
  assert.equal(transport.calls[0]?.url, endpointA.url);
  assert.equal(transport.calls[1]?.url, endpointA.url);
  assert.deepEqual(transport.calls[1]?.init.headers, {
    "content-type": "application/json",
  });
  assert.equal(transport.calls[1]?.init.credentials, "omit");
  assert.equal(transport.calls[1]?.init.redirect, "error");
  assert.ok(transport.calls[1]?.init.signal instanceof AbortSignal);
});

test("submits an already-admitted canonical type-4 transaction as exact bytes", async () => {
  const revocation = signedType4();
  const transport = new FakeTransport([
    (_url, init) => reply(init, "0x1"),
    (_url, init) => reply(init, revocation.expectedHash),
  ]);
  const result = await adapter(transport).submitExact(revocation);
  assert.equal(result.transactionHash, revocation.expectedHash);
  const body = JSON.parse(String(transport.calls[1]?.init.body)) as {
    readonly params: readonly string[];
  };
  assert.deepEqual(body.params, [revocation.rawTransaction]);
});

test("fingerprints and submits from one descriptor-safe owned endpoint snapshot", async () => {
  const transport = new FakeTransport([
    (_url, init) => reply(init, "0x1"),
    (_url, init) => reply(init, signed.expectedHash),
  ]);
  let optionGets = 0;
  let endpointGets = 0;
  const claimedEndpoint = new Proxy(
    { id: "stable", url: "https://stable.example/rpc" },
    {
      get(target, property, receiver) {
        endpointGets += 1;
        if (property === "url") return "https://substituted.example/rpc";
        return Reflect.get(target, property, receiver);
      },
    },
  );
  const mutableOptions = {
    chainId: "eip155:1",
    endpoints: [claimedEndpoint],
    transport,
  };
  const adversarialOptions = new Proxy(mutableOptions, {
    get(target, property, receiver) {
      optionGets += 1;
      if (property === "endpoints") {
        return [{ id: "swapped", url: "https://swapped.example/rpc" }];
      }
      return Reflect.get(target, property, receiver);
    },
  });

  const submission = new RawTransactionSubmissionAdapter(adversarialOptions);
  mutableOptions.endpoints = [
    { id: "changed", url: "https://changed.example/rpc" },
  ];

  assert.equal(optionGets, 0);
  assert.equal(endpointGets, 0);
  assert.equal(
    submission.getConfigFingerprint(),
    computeRpcConfigFingerprint({
      chainId: "eip155:1",
      endpoints: [{ id: "stable", url: "https://stable.example/rpc" }],
    }),
  );
  await submission.submitExact(signed);
  assert.deepEqual(
    transport.calls.map(({ url }) => url),
    ["https://stable.example/rpc", "https://stable.example/rpc"],
  );
  assert.equal(optionGets, 0);
  assert.equal(endpointGets, 0);

  let accessorReads = 0;
  const accessorEndpoint = { id: "accessor" } as {
    id: string;
    url: string;
  };
  Object.defineProperty(accessorEndpoint, "url", {
    enumerable: true,
    get() {
      accessorReads += 1;
      return "https://accessor.example/rpc";
    },
  });
  assert.throws(
    () =>
      new RawTransactionSubmissionAdapter({
        chainId: "eip155:1",
        endpoints: [accessorEndpoint],
      }),
    assertSubmissionError("configuration"),
  );
  assert.equal(accessorReads, 0);
});

test("may find a verified endpoint before dispatch but never fails over after dispatch", async () => {
  const preflightFallback = new FakeTransport([
    (_url, init) => reply(init, "0x2"),
    (_url, init) => reply(init, "0x1"),
    (_url, init) => reply(init, signed.expectedHash),
  ]);
  const fallbackSubmission = adapter(preflightFallback, [endpointA, endpointB]);
  await fallbackSubmission.submitExact(signed);
  assert.deepEqual(
    preflightFallback.calls.map(({ url }) => url),
    [endpointA.url, endpointB.url, endpointB.url],
  );

  const noPostDispatchFallback = new FakeTransport([
    (_url, init) => reply(init, "0x1"),
    new Error("private transport failure"),
    (_url, init) => reply(init, signed.expectedHash),
  ]);
  await assert.rejects(
    () =>
      adapter(noPostDispatchFallback, [endpointA, endpointB]).submitExact(
        signed,
      ),
    assertSubmissionError("uncertain"),
  );
  assert.deepEqual(
    noPostDispatchFallback.calls.map(({ url }) => url),
    [endpointA.url, endpointA.url],
  );
});

test("rejects invalid, mismatched, wrong-chain, and oversized transactions before transport", async () => {
  const unsigned = Transaction.from(signed.rawTransaction).unsignedSerialized;
  const legacy = Transaction.from({
    type: 0,
    chainId: 1,
    nonce: 7,
    to: "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045",
    value: 1n,
    gasLimit: 21_000n,
    gasPrice: 2_000_000_000n,
    data: "0x",
  });
  legacy.signature = signer.signingKey.sign(legacy.unsignedHash);
  const invalidInputs = [
    { ...signed, expectedHash: `0x${"00".repeat(32)}` },
    { rawTransaction: unsigned, expectedHash: keccak256(unsigned) },
    {
      rawTransaction: legacy.serialized,
      expectedHash: keccak256(legacy.serialized),
    },
    signedType2(2),
    {
      rawTransaction: `0x02${"00".repeat(1_024)}`,
      expectedHash: `0x${"00".repeat(32)}`,
    },
    { ...signed, extra: true },
  ];
  for (const input of invalidInputs) {
    const transport = new FakeTransport([]);
    await assert.rejects(
      () => adapter(transport).submitExact(input),
      assertSubmissionError("invalid-transaction"),
    );
    assert.equal(transport.calls.length, 0);
  }
});

test("rejects a million-character raw string before regex or transaction decoding", async () => {
  const transport = new FakeTransport([]);
  const millionCharacterRaw = `0x02${"0".repeat(1_000_000)}`;
  await assert.rejects(
    () =>
      adapter(transport).submitExact({
        rawTransaction: millionCharacterRaw,
        expectedHash: `0x${"00".repeat(32)}`,
      }),
    assertSubmissionError("invalid-transaction"),
  );
  assert.equal(transport.calls.length, 0);
});

test("treats every response failure after dispatch as uncertain", async () => {
  const failures: readonly Outcome[] = [
    (_url, init) => reply(init, `0x${"11".repeat(32)}`),
    (_url, init) => remoteError(init, "already known at private.example"),
    response({ jsonrpc: "2.0", id: 999, result: signed.expectedHash }),
    response({ not: "json-rpc" }),
    response({ error: "private upstream detail" }, 503),
    new Error("private network detail"),
  ];
  for (const failure of failures) {
    const transport = new FakeTransport([
      (_url, init) => reply(init, "0x1"),
      failure,
    ]);
    await assert.rejects(
      () => adapter(transport).submitExact(signed),
      assertSubmissionError("uncertain"),
    );
    assert.equal(transport.calls.length, 2);
  }
});

test("bounds response bodies and treats an oversized submission response as uncertain", async () => {
  const oversized = new Response(
    "x".repeat(RAW_TRANSACTION_SUBMISSION_MAX_RESPONSE_BYTES + 1),
    { status: 200 },
  );
  const transport = new FakeTransport([
    (_url, init) => reply(init, "0x1"),
    oversized,
  ]);
  await assert.rejects(
    () => adapter(transport).submitExact(signed),
    assertSubmissionError("uncertain"),
  );
});

test("times out and cancels without leaking transport details", async () => {
  const timeoutTransport: RpcTransport = {
    fetch: async (_url, init) => {
      const request = JSON.parse(String(init.body)) as {
        readonly method: string;
      };
      if (request.method === "eth_chainId") return reply(init, "0x1");
      return new Promise<Response>((_, reject) => {
        init.signal?.addEventListener("abort", () =>
          reject(new Error("private aborted request")),
        );
      });
    },
  };
  await assert.rejects(
    () => adapter(timeoutTransport, [endpointA], 5).submitExact(signed),
    assertSubmissionError("uncertain"),
  );

  let broadcastStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    broadcastStarted = resolve;
  });
  const cancelTransport: RpcTransport = {
    fetch: async (_url, init) => {
      const request = JSON.parse(String(init.body)) as {
        readonly method: string;
      };
      if (request.method === "eth_chainId") return reply(init, "0x1");
      broadcastStarted();
      return new Promise<Response>((_, reject) => {
        init.signal?.addEventListener("abort", () =>
          reject(new Error("private cancellation detail")),
        );
      });
    },
  };
  const submission = adapter(cancelTransport);
  const pending = submission.submitExact(signed);
  await started;
  submission.cancelPending();
  await assert.rejects(() => pending, assertSubmissionError("uncertain"));
});

test("fails closed on unavailable chain verification and invalid configuration", async () => {
  const transport = new FakeTransport([
    (_url, init) => reply(init, "0x2"),
    (_url, init) => remoteError(init, "private chain probe failure"),
  ]);
  await assert.rejects(
    () => adapter(transport, [endpointA, endpointB]).submitExact(signed),
    assertSubmissionError("unavailable"),
  );
  assert.equal(transport.calls.length, 2);

  assert.throws(
    () =>
      new RawTransactionSubmissionAdapter({
        chainId: "eip155:1",
        endpoints: [{ id: "private", url: "http://private.example/rpc" }],
      }),
    assertSubmissionError("configuration"),
  );
});
