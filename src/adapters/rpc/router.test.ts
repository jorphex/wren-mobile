import assert from "node:assert/strict";
import { test } from "node:test";

import {
  computeRpcConfigFingerprint,
  RpcAdapterError,
  RpcRouter,
  RPC_MAX_RESPONSE_BYTES,
  RPC_READ_SESSION_MAX_CALLS,
} from "./router";
import type { RpcEndpoint, RpcTransport } from "../../ports/rpc";
import { readRpcHealthEvidence } from "../../domain/rpcHealthEvidence";

const endpointA = { id: "primary", url: "https://primary.example/rpc" };
const endpointB = { id: "backup", url: "https://backup.example/rpc" };
const READ_METHODS = Object.freeze([
  "eth_blockNumber",
  "eth_getBalance",
  "eth_getCode",
  "eth_getTransactionCount",
]);

function response(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });
}

class FakeTransport implements RpcTransport {
  readonly calls: { url: string; init: RequestInit }[] = [];
  private readonly outcomes: (Response | Error | Promise<Response>)[];

  constructor(...outcomes: (Response | Error | Promise<Response>)[]) {
    this.outcomes = outcomes;
  }

  async fetch(url: string, init: RequestInit): Promise<Response> {
    this.calls.push({ url, init });
    const outcome = this.outcomes.shift();
    if (!outcome) throw new Error("missing fake response");
    if (outcome instanceof Error) throw outcome;
    return outcome;
  }
}

function ok(id: string | number, result: unknown) {
  return response({ jsonrpc: "2.0", id, result });
}

function replyTo(init: RequestInit, result: unknown): Response {
  const request = JSON.parse(String(init.body)) as { readonly id: unknown };
  assert.equal(
    typeof request.id === "string" || typeof request.id === "number",
    true,
  );
  return response({ jsonrpc: "2.0", id: request.id, result });
}

function router(
  transport: RpcTransport,
  endpoints: readonly RpcEndpoint[] = [endpointA, endpointB],
  timeoutMs?: number,
) {
  return new RpcRouter({
    chainId: "eip155:1",
    endpoints,
    transport,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  });
}

test("probes a matching canonical chain and exposes only coarse health", async () => {
  const transport = new FakeTransport(ok(1, "0x1"));
  const rpc = router(transport, [endpointA]);

  const health = await rpc.probe();
  assert.deepEqual(
    health.map(({ id, status }) => ({ id, status })),
    [{ id: "primary", status: "active" }],
  );
  assert.equal(health[0]?.latencyMs !== null, true);
  assert.equal(rpc.getChainId(), "eip155:1");
  assert.equal(rpc.getActiveEndpointId(), "primary");
  assert.equal(
    readRpcHealthEvidence(rpc.getChainId(), rpc.getConfigFingerprint(), [
      endpointA.id,
    ])?.activeEndpointId,
    endpointA.id,
  );
  assert.equal(transport.calls[0]?.init.redirect, "error");
  assert.equal(transport.calls[0]?.init.credentials, "omit");
  assert.deepEqual(transport.calls[0]?.init.headers, {
    "content-type": "application/json",
  });
  assert.equal(transport.calls[0]?.url, endpointA.url);
});

test("rejects a wrong chain and falls through sequentially", async () => {
  const transport = new FakeTransport(ok(1, "0x2"), ok(1, "0x1"));
  const rpc = router(transport);

  const health = await rpc.probe();
  assert.deepEqual(
    health.map(({ id, status }) => ({ id, status })),
    [
      { id: "primary", status: "wrong-network" },
      { id: "backup", status: "active" },
    ],
  );
  assert.deepEqual(
    transport.calls.map((call) => call.url),
    [endpointA.url, endpointB.url],
  );
});

test("rejects an oversized chain quantity before bigint parsing", async () => {
  const transport = new FakeTransport(ok(1, `0x1${"0".repeat(64)}`));
  const health = await router(transport, [endpointA]).probe();
  assert.equal(health[0]?.status, "failed");
});

test("marks later verified endpoints standby", async () => {
  const transport = new FakeTransport(ok(1, "0x1"), ok(1, "0x1"));
  const health = await router(transport).probe();
  assert.deepEqual(
    health.map(({ id, status }) => ({ id, status })),
    [
      { id: "primary", status: "active" },
      { id: "backup", status: "standby" },
    ],
  );
});

test("uses a verified fallback after transport failure", async () => {
  const transport = new FakeTransport(
    ok(1, "0x1"),
    ok(1, "0x1"),
    new Error("private transport detail"),
    ok(1, "0x2"),
  );
  const rpc = router(transport);
  await rpc.probe();
  assert.equal(await rpc.request("eth_blockNumber", []), "0x2");
  assert.equal(rpc.getActiveEndpointId(), "backup");
});

test("never falls through to an endpoint already proven to serve another network", async () => {
  const calls: string[] = [];
  let primaryRequests = 0;
  const rpc = router({
    fetch: async (url, init) => {
      calls.push(url);
      const body = JSON.parse(String(init.body)) as {
        readonly id: string | number;
        readonly method: string;
      };
      if (body.method === "eth_chainId") {
        return replyTo(init, url === endpointA.url ? "0x1" : "0x2");
      }
      if (url === endpointA.url) {
        primaryRequests += 1;
        throw new Error("primary unavailable");
      }
      return replyTo(init, "0xdead");
    },
  });

  await rpc.probe();
  assert.deepEqual(
    rpc.getHealth().map(({ id, status }) => ({ id, status })),
    [
      { id: "primary", status: "active" },
      { id: "backup", status: "wrong-network" },
    ],
  );
  await assert.rejects(() =>
    rpc.request("eth_getBalance", ["0xabc", "latest"]),
  );
  assert.equal(primaryRequests, 1);
  assert.equal(calls.filter((url) => url === endpointB.url).length, 1);
});

test("rejects malformed JSON-RPC responses", async () => {
  const malformed = response({ jsonrpc: "2.0", id: 2, result: "0x1" });
  const transport = new FakeTransport(malformed);
  const rpc = router(transport, [endpointA]);
  const health = await rpc.probe();
  assert.equal(health[0]?.status, "failed");
  await assert.rejects(
    () => rpc.request("eth_chainId"),
    (error: unknown) => {
      assert.ok(error instanceof RpcAdapterError);
      assert.equal(error.message, "RPC request failed");
      assert.equal(error.message.includes(endpointA.url), false);
      return true;
    },
  );
});

test("uses a configurable timeout and abort signal", async () => {
  const transport: RpcTransport = {
    fetch: async (_url, init) =>
      new Promise<Response>((_, reject) => {
        init.signal?.addEventListener("abort", () =>
          reject(new Error("aborted")),
        );
      }),
  };
  const rpc = router(transport, [endpointA], 5);
  const health = await rpc.probe();
  assert.equal(health[0]?.status, "failed");
  await assert.rejects(
    () => rpc.request("eth_chainId"),
    (error: unknown) => {
      assert.ok(error instanceof RpcAdapterError);
      return true;
    },
  );
});

test("passes redirect:error and rejects non-OK responses without reading error text", async () => {
  const transport = new FakeTransport(
    response({ detail: "should not escape" }, 503),
  );
  const rpc = router(transport, [endpointA]);
  await rpc.probe();
  await assert.rejects(
    () => rpc.request("eth_chainId"),
    (error: unknown) => {
      assert.ok(error instanceof RpcAdapterError);
      assert.equal(error.message.includes("should not escape"), false);
      return true;
    },
  );
  assert.equal(transport.calls[0]?.init.redirect, "error");
});

test("fails closed when a response has no safely bounded body", async () => {
  const unbounded = {
    ok: true,
    status: 200,
    headers: new Headers(),
    body: null,
    text: async () => JSON.stringify({ jsonrpc: "2.0", id: 1, result: "0x1" }),
  } as unknown as Response;
  const rpc = router(new FakeTransport(unbounded), [endpointA]);
  const health = await rpc.probe();
  assert.equal(health[0]?.status, "failed");
});

test("rejects a response over the 64 KiB cap before consuming it", async () => {
  const oversized = new Response("{}", {
    status: 200,
    headers: { "content-length": String(RPC_MAX_RESPONSE_BYTES + 1) },
  });
  const rpc = router(new FakeTransport(oversized), [endpointA]);
  const health = await rpc.probe();
  assert.equal(health[0]?.status, "failed");
});

test("applies the deadline while consuming the response body", async () => {
  const rpc = new RpcRouter({
    chainId: "eip155:1",
    endpoints: [{ id: "slow-body", url: "https://slow.example" }],
    timeoutMs: 10,
    transport: async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          pull: () => new Promise<void>(() => undefined),
        }),
        { status: 200 },
      ),
  });

  const startedAt = Date.now();
  const health = await rpc.probe();
  assert.equal(health[0]?.status, "failed");
  assert.ok(Date.now() - startedAt < 250);
});

test("cancels in-flight work without falling through to another endpoint", async () => {
  const calls: string[] = [];
  const rpc = router({
    fetch: (url, init) => {
      calls.push(url);
      return new Promise<Response>((_, reject) => {
        init.signal?.addEventListener("abort", () =>
          reject(new Error("private abort detail")),
        );
      });
    },
  });

  const pending = rpc.request("eth_getBalance", ["0xabc", "latest"]);
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  rpc.cancelPending();
  await assert.rejects(
    pending,
    (error: unknown) =>
      error instanceof RpcAdapterError && error.code === "unavailable",
  );
  assert.deepEqual(calls, [endpointA.url]);
});

test("does not reuse or accept late health from a cancelled probe", async () => {
  let resolveFirst: ((response: Response) => void) | undefined;
  let calls = 0;
  const rpc = router(
    {
      fetch: () => {
        calls += 1;
        if (calls === 1) {
          return new Promise<Response>((resolve) => {
            resolveFirst = resolve;
          });
        }
        return Promise.resolve(ok(1, "0x1"));
      },
    },
    [endpointA],
  );

  const cancelledProbe = rpc.probe();
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  rpc.cancelPending();
  const replacementProbe = rpc.probe();
  await replacementProbe;
  assert.equal(rpc.getActiveEndpointId(), "primary");
  resolveFirst?.(ok(1, "0x2"));
  await cancelledProbe;
  assert.equal(calls, 2);
  assert.equal(rpc.getActiveEndpointId(), "primary");
});

test("sends bounded general requests and returns a strict result", async () => {
  const transport = new FakeTransport(ok(1, "0x1"), ok(1, "0xabc"));
  const rpc = router(transport, [endpointA]);
  await rpc.probe();
  assert.equal(
    await rpc.request("eth_getBalance", ["0xabc", "latest"]),
    "0xabc",
  );
  const request = JSON.parse(String(transport.calls[1]?.init.body));
  assert.deepEqual(request, {
    jsonrpc: "2.0",
    id: 1,
    method: "eth_getBalance",
    params: ["0xabc", "latest"],
  });
});

test("pins a read session to one reverified endpoint with unique request IDs", async () => {
  const calls: {
    readonly url: string;
    readonly body: Record<string, unknown>;
  }[] = [];
  const rpc = router({
    fetch: async (url, init) => {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      calls.push({ url, body });
      return response({
        jsonrpc: "2.0",
        id: body.id,
        result: body.method === "eth_chainId" ? "0x1" : body.method,
      });
    },
  });

  const session = await rpc.openReadSession(READ_METHODS);
  assert.equal(await session.request("eth_getBalance", []), "eth_getBalance");
  assert.equal(await session.request("eth_getCode", []), "eth_getCode");
  session.close();

  assert.deepEqual(
    calls.map(({ url }) => url),
    [endpointA.url, endpointB.url, endpointA.url, endpointA.url, endpointA.url],
  );
  const sessionIds = calls.slice(2).map(({ body }) => body.id);
  assert.equal(new Set(sessionIds).size, 3);
  assert.deepEqual(sessionIds, ["read-1", "read-2", "read-3"]);
});

test("rejects methods outside a read session allowlist before transport", async () => {
  for (const forbiddenMethod of ["eth_sendRawTransaction", "eth_sign"]) {
    let calls = 0;
    const transport: RpcTransport = {
      fetch: async (_url, init) => {
        calls += 1;
        return replyTo(init, "0x1");
      },
    };
    const rpc = router(transport, [endpointA]);
    const session = await rpc.openReadSession(["eth_getBalance"]);
    const callsBeforeForbiddenRequest = calls;

    await assert.rejects(
      () => session.request(forbiddenMethod, []),
      (error: unknown) =>
        error instanceof RpcAdapterError && error.code === "configuration",
    );
    assert.equal(calls, callsBeforeForbiddenRequest);
  }
});

test("rejects invalid read session allowlists before transport", async () => {
  const transport = new FakeTransport();
  const rpc = router(transport, [endpointA]);
  const invalidAllowlists: readonly (readonly string[])[] = [
    [],
    ["eth_getBalance", "eth_getBalance"],
    [""],
    Array.from({ length: 17 }, (_, index) => `eth_read${index}`),
  ];

  for (const allowedMethods of invalidAllowlists) {
    await assert.rejects(
      () => rpc.openReadSession(allowedMethods),
      (error: unknown) =>
        error instanceof RpcAdapterError && error.code === "configuration",
    );
  }
  assert.equal(transport.calls.length, 0);
});

test("a pinned read session never fails over", async () => {
  const calls: string[] = [];
  let sessionCalls = 0;
  const rpc = router({
    fetch: async (url, init) => {
      calls.push(url);
      const body = JSON.parse(String(init.body)) as {
        readonly id: string | number;
      };
      if (typeof body.id === "number") return ok(body.id, "0x1");
      sessionCalls += 1;
      if (sessionCalls === 1) return ok(body.id, "0x1");
      throw new Error("private primary failure");
    },
  });
  const session = await rpc.openReadSession(READ_METHODS);

  await assert.rejects(
    () => session.request("eth_getBalance", []),
    (error: unknown) =>
      error instanceof RpcAdapterError &&
      error.message === "RPC request failed",
  );
  assert.deepEqual(calls, [
    endpointA.url,
    endpointB.url,
    endpointA.url,
    endpointA.url,
  ]);
});

test("bounds a failed trace independently of the completed signing read session", async () => {
  const anchor = `0x${"ab".repeat(32)}`;
  const plain = [
    { blockStateCalls: [{ calls: [] }], validation: true },
    anchor,
  ] as const;
  const traced = [{ ...plain[0], traceTransfers: true }, anchor];
  const oversized = new Response(null, {
    headers: { "content-length": String(RPC_MAX_RESPONSE_BYTES + 1) },
  });
  for (const rejected of [
    response({
      jsonrpc: "2.0",
      id: "read-4",
      error: { code: -32602, message: "unsupported traceTransfers" },
    }),
    oversized,
    new Promise<Response>(() => undefined),
  ]) {
    const transport = new FakeTransport(
      ok(1, "0x1"),
      ok("read-1", "0x1"),
      ok("read-2", []),
      ok("read-3", "0x1"),
      rejected,
    );
    const rpc = router(transport, [endpointA], 50);
    const session = await rpc.openReadSession(
      ["eth_simulateV1", "eth_chainId"],
      {
        maxCalls: 2,
      },
    );
    try {
      assert.deepEqual(await session.request("eth_simulateV1", plain), []);
      assert.equal(await session.request("eth_chainId", []), "0x1");
    } finally {
      session.close();
    }
    assert.equal(
      await rpc.requestSimulationPreview(endpointA.id, traced, 25),
      undefined,
    );
    assert.equal(rpc.getActiveEndpointId(), endpointA.id);
    assert.ok(transport.calls.every(({ url }) => url === endpointA.url));
    assert.deepEqual(
      [transport.calls[2], transport.calls[4]].map(
        (call) => JSON.parse(String(call?.init.body)).params,
      ),
      [plain, traced],
    );
  }
});

test("rejects a wrong chain while opening the pinned endpoint", async () => {
  const transport = new FakeTransport(ok(1, "0x1"), ok("read-1", "0x2"));
  const rpc = router(transport, [endpointA]);

  await assert.rejects(
    () => rpc.openReadSession(READ_METHODS),
    (error: unknown) =>
      error instanceof RpcAdapterError && error.code === "wrong-chain",
  );
  assert.equal(rpc.getHealth()[0]?.status, "failed");
  assert.equal(transport.calls.length, 2);
});

test("caps read-session calls and closes after the cap is exceeded", async () => {
  const transport: RpcTransport = {
    fetch: async (_url, init) => {
      const body = JSON.parse(String(init.body)) as {
        readonly method: string;
      };
      return replyTo(init, body.method === "eth_chainId" ? "0x1" : "0x0");
    },
  };
  const rpc = router(transport, [endpointA]);
  const session = await rpc.openReadSession(READ_METHODS);
  await Promise.all(
    Array.from({ length: RPC_READ_SESSION_MAX_CALLS }, () =>
      session.request("eth_blockNumber", []),
    ),
  );

  await assert.rejects(
    () => session.request("eth_blockNumber", []),
    (error: unknown) =>
      error instanceof RpcAdapterError && error.code === "unavailable",
  );
  await assert.rejects(() => session.request("eth_blockNumber", []));
});

test("pins signing reads to the first endpoint with the exact reference block", async () => {
  const reference = { number: "0x0", hash: `0x${"1".repeat(64)}` };
  const otherHash = `0x${"2".repeat(64)}`;
  let matched = false;
  const referenceUrls: string[] = [];
  const rpc = router({
    async fetch(url, init) {
      const body = JSON.parse(String(init.body));
      if (body.method === "eth_getBlockByNumber") {
        referenceUrls.push(url);
        assert.deepEqual(body.params, ["0x0", false]);
        return replyTo(init, {
          number: "0x0",
          hash: matched && url === endpointB.url ? reference.hash : otherHash,
        });
      }
      if (body.method === "eth_blockNumber") assert.equal(url, endpointB.url);
      return replyTo(init, "0x1");
    },
  });
  const options = { referenceBlock: reference, maxCalls: 17 };
  await assert.rejects(() => rpc.openReadSession(READ_METHODS, options), {
    code: "wrong-chain",
  });
  assert.deepEqual(referenceUrls, [endpointA.url, endpointB.url]);
  referenceUrls.length = 0;
  matched = true;
  const session = await rpc.openReadSession(READ_METHODS, options);
  try {
    assert.deepEqual(referenceUrls, [endpointA.url, endpointB.url]);
    for (let index = 0; index < 17; index++) {
      assert.equal(await session.request("eth_blockNumber"), "0x1");
    }
    await assert.rejects(() => session.request("eth_blockNumber"), {
      code: "unavailable",
    });
  } finally {
    session.close();
  }
});

test("expires a read session at its overall deadline", async () => {
  let calls = 0;
  const rpc = new RpcRouter({
    chainId: "eip155:1",
    endpoints: [endpointA],
    timeoutMs: 100,
    readSessionTimeoutMs: 100,
    transport: async (_url, init) => {
      calls += 1;
      return replyTo(init, "0x1");
    },
  });
  const session = await rpc.openReadSession(READ_METHODS);
  await new Promise<void>((resolve) => setTimeout(resolve, 125));

  await assert.rejects(
    () => session.request("eth_blockNumber", []),
    (error: unknown) =>
      error instanceof RpcAdapterError && error.code === "timeout",
  );
  assert.equal(calls, 2);
});

test("applies a per-call deadline and then closes the read session", async () => {
  let calls = 0;
  const rpc = new RpcRouter({
    chainId: "eip155:1",
    endpoints: [endpointA],
    timeoutMs: 5,
    readSessionTimeoutMs: 100,
    transport: async (_url, init) => {
      calls += 1;
      if (calls <= 2) return replyTo(init, "0x1");
      return new Promise<Response>((_, reject) => {
        init.signal?.addEventListener("abort", () =>
          reject(new Error("abort")),
        );
      });
    },
  });
  const session = await rpc.openReadSession(READ_METHODS);

  await assert.rejects(
    () => session.request("eth_blockNumber", []),
    (error: unknown) =>
      error instanceof RpcAdapterError && error.code === "timeout",
  );
  await assert.rejects(
    () => session.request("eth_blockNumber", []),
    (error: unknown) =>
      error instanceof RpcAdapterError && error.code === "unavailable",
  );
});

test("closes a read session idempotently", async () => {
  const rpc = router(
    {
      fetch: async (_url, init) => replyTo(init, "0x1"),
    },
    [endpointA],
  );
  const session = await rpc.openReadSession(READ_METHODS);
  session.close();
  session.close();

  await assert.rejects(
    () => session.request("eth_blockNumber", []),
    (error: unknown) =>
      error instanceof RpcAdapterError && error.code === "unavailable",
  );
});

test("supports concurrent requests within one pinned read session", async () => {
  const seenIds: unknown[] = [];
  const rpc = router(
    {
      fetch: async (_url, init) => {
        const body = JSON.parse(String(init.body)) as {
          readonly id: unknown;
          readonly method: string;
        };
        if (typeof body.id === "string") seenIds.push(body.id);
        await Promise.resolve();
        return replyTo(
          init,
          body.method === "eth_chainId" ? "0x1" : body.method,
        );
      },
    },
    [endpointA],
  );
  const session = await rpc.openReadSession(READ_METHODS);

  assert.deepEqual(
    await Promise.all([
      session.request("eth_getBalance", []),
      session.request("eth_getTransactionCount", []),
    ]),
    ["eth_getBalance", "eth_getTransactionCount"],
  );
  assert.equal(new Set(seenIds).size, 3);
  session.close();
});

test("one read-session failure aborts concurrent work", async () => {
  let slowAborted = false;
  const rpc = router(
    {
      fetch: async (_url, init) => {
        const body = JSON.parse(String(init.body)) as {
          readonly id: string | number;
          readonly method: string;
        };
        if (body.method === "eth_chainId") return ok(body.id, "0x1");
        if (body.method === "eth_getBalance") {
          return new Promise<Response>((_, reject) => {
            init.signal?.addEventListener("abort", () => {
              slowAborted = true;
              reject(new Error("private abort"));
            });
          });
        }
        return response({ jsonrpc: "2.0", id: "wrong", result: "0x0" });
      },
    },
    [endpointA],
  );
  const session = await rpc.openReadSession(READ_METHODS);
  const slow = session.request("eth_getBalance", []);
  const failure = session.request("eth_getCode", []);

  await assert.rejects(failure, RpcAdapterError);
  await assert.rejects(slow, RpcAdapterError);
  assert.equal(slowAborted, true);
});

test("global cancellation closes and aborts pinned read sessions", async () => {
  let calls = 0;
  let aborted = false;
  const rpc = router(
    {
      fetch: async (_url, init) => {
        calls += 1;
        if (calls <= 2) return replyTo(init, "0x1");
        return new Promise<Response>((_, reject) => {
          init.signal?.addEventListener("abort", () => {
            aborted = true;
            reject(new Error("private abort"));
          });
        });
      },
    },
    [endpointA],
  );
  const session = await rpc.openReadSession(READ_METHODS);
  const pending = session.request("eth_blockNumber", []);
  await Promise.resolve();
  rpc.cancelPending();

  await assert.rejects(
    pending,
    (error: unknown) =>
      error instanceof RpcAdapterError && error.code === "unavailable",
  );
  assert.equal(aborted, true);
  await assert.rejects(() => session.request("eth_blockNumber", []));
});

test("rejects a late result when transport ignores session cancellation", async () => {
  let calls = 0;
  let resolveLate: ((value: Response) => void) | undefined;
  let lateInit: RequestInit | undefined;
  const rpc = router(
    {
      fetch: async (_url, init) => {
        calls += 1;
        if (calls <= 2) return replyTo(init, "0x1");
        lateInit = init;
        return new Promise<Response>((resolve) => {
          resolveLate = resolve;
        });
      },
    },
    [endpointA],
  );
  const session = await rpc.openReadSession(READ_METHODS);
  const pending = session.request("eth_blockNumber", []);
  await Promise.resolve();
  rpc.cancelPending();
  assert.ok(lateInit);
  assert.ok(resolveLate);
  resolveLate(replyTo(lateInit, "0x123"));

  await assert.rejects(
    pending,
    (error: unknown) =>
      error instanceof RpcAdapterError && error.code === "unavailable",
  );
});

test("rejects oversized request values before transport", async () => {
  const transport = new FakeTransport();
  const rpc = router(transport, [endpointA]);

  for (const [method, limit] of [
    ["eth_getBalance", 64 * 1024],
    ["eth_call", 128 * 1024],
  ] as const) {
    await assert.rejects(
      () => rpc.request(method, ["x".repeat(limit + 1)]),
      (error: unknown) => {
        assert.ok(error instanceof RpcAdapterError);
        assert.equal(error.code, "configuration");
        return true;
      },
    );
  }
  assert.equal(transport.calls.length, 0);
});

test("classifies only exact JSON-RPC -32601 as method unsupported", async () => {
  for (const [remoteCode, expected] of [
    [-32601, "method-unsupported"],
    [-32602, "remote-error"],
    [3, "remote-error"],
  ] as const) {
    const transport: RpcTransport = {
      async fetch(_url, init) {
        const request = JSON.parse(String(init.body)) as {
          readonly id: string | number;
          readonly method: string;
        };
        if (request.method === "eth_chainId") {
          return ok(request.id, "0x1");
        }
        return response({
          jsonrpc: "2.0",
          id: request.id,
          error: { code: remoteCode, message: "redacted by adapter" },
        });
      },
    };
    const rpc = router(transport, [endpointA]);
    await assert.rejects(
      () => rpc.request("eth_simulateV1", []),
      (error: unknown) =>
        error instanceof RpcAdapterError && error.code === expected,
    );
    const session = await rpc.openReadSession(["eth_simulateV1"]);
    await assert.rejects(
      () => session.request("eth_simulateV1", []),
      (error: unknown) =>
        error instanceof RpcAdapterError && error.code === expected,
    );
  }
});

test("an opted-in pinned session can fall back on the exact endpoint only after method-not-found", async () => {
  for (const [code, optIn, retained] of [
    [-32601, true, true],
    [-32601, false, false],
    [3, true, false],
  ] as const) {
    const methods: string[] = [];
    const rpc = router(
      {
        async fetch(url, init) {
          assert.equal(url, endpointA.url);
          const { id, method } = JSON.parse(String(init.body));
          methods.push(method);
          if (method === "eth_chainId") return ok(id, "0x1");
          if (method === "eth_call") return ok(id, "0x");
          return response({
            jsonrpc: "2.0",
            id,
            error: { code, message: "unavailable" },
          });
        },
      },
      [endpointA],
    );
    const session = await rpc.openReadSession(
      ["eth_simulateV1", "eth_call"],
      optIn ? { allowSimulationFallback: true } : undefined,
    );
    await assert.rejects(() => session.request("eth_simulateV1", []));
    if (retained) assert.equal(await session.request("eth_call", []), "0x");
    else await assert.rejects(() => session.request("eth_call", []));
    assert.equal(methods.includes("eth_call"), retained);
    session.close();
  }
});

test("rejects signing and broadcast methods before transport", async () => {
  const protectedMethods = [
    "eth_sendRawTransaction",
    "eth_sendTransaction",
    "eth_sign",
    "personal_sign",
    "eth_signTypedData_v4",
    "wallet_sendCalls",
  ];

  for (const method of protectedMethods) {
    const transport = new FakeTransport();
    const rpc = router(transport, [endpointA]);
    await assert.rejects(
      () => rpc.request(method, []),
      (error: unknown) =>
        error instanceof RpcAdapterError && error.code === "configuration",
      method,
    );
    assert.equal(transport.calls.length, 0, method);
  }

  const sessionTransport = new FakeTransport();
  await assert.rejects(
    () =>
      router(sessionTransport, [endpointA]).openReadSession([
        "eth_sendRawTransaction",
      ]),
    (error: unknown) =>
      error instanceof RpcAdapterError && error.code === "configuration",
  );
  assert.equal(sessionTransport.calls.length, 0);
});

test("enforces bounded endpoint configuration and a non-empty enabled set", () => {
  const valid = {
    id: "primary",
    url: "https://primary.example/rpc",
    enabled: true,
  };
  assert.throws(
    () =>
      router(
        new FakeTransport(),
        Array.from({ length: 6 }, (_, index) => ({
          ...valid,
          id: `rpc-${index}`,
        })),
      ),
    RpcAdapterError,
  );
  assert.throws(
    () => router(new FakeTransport(), [{ ...valid, enabled: false }]),
    RpcAdapterError,
  );
  assert.throws(
    () =>
      new RpcRouter({
        chainId: `eip155:${2n ** 256n}`,
        endpoints: [valid],
        transport: new FakeTransport(),
      }),
    RpcAdapterError,
  );
  assert.throws(
    () =>
      router(new FakeTransport(), [{ ...valid, url: `${valid.url}#fragment` }]),
    RpcAdapterError,
  );
  assert.throws(
    () => router(new FakeTransport(), [{ ...valid, id: "x".repeat(65) }]),
    RpcAdapterError,
  );
});

test("exposes a stable fingerprint for the exact canonical RPC configuration", () => {
  const options = {
    chainId: "eip155:1",
    endpoints: [endpointA, { ...endpointB, enabled: false }],
  } as const;
  const first = new RpcRouter({ ...options, transport: new FakeTransport() });
  const second = new RpcRouter({
    chainId: "eip155:1",
    endpoints: [
      { ...endpointA, enabled: true },
      { ...endpointB, enabled: false },
    ],
    transport: new FakeTransport(),
  });

  assert.match(first.getConfigFingerprint(), /^0x[0-9a-f]{64}$/);
  assert.equal(
    first.getConfigFingerprint(),
    "0x1a716518de70c43c8fc81e634633835257683e3ace3f476bc8709c4bfd0dc6cb",
  );
  assert.equal(first.getConfigFingerprint(), second.getConfigFingerprint());
  assert.equal(
    first.getConfigFingerprint(),
    computeRpcConfigFingerprint(options),
  );
  assert.notEqual(
    first.getConfigFingerprint(),
    computeRpcConfigFingerprint({
      ...options,
      endpoints: [endpointB, endpointA],
    }),
  );
  assert.notEqual(
    first.getConfigFingerprint(),
    computeRpcConfigFingerprint({
      ...options,
      endpoints: [endpointA, { ...endpointB, enabled: true }],
    }),
  );
  assert.notEqual(
    first.getConfigFingerprint(),
    computeRpcConfigFingerprint({
      ...options,
      endpoints: [
        endpointA,
        { id: endpointB.id, url: "https://other.example/rpc", enabled: false },
      ],
    }),
  );
});
