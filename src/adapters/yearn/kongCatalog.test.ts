import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  ACTIVE_EARN_CATALOG,
  EARN_CATALOG,
  EARN_YBOLD_ZAP_ADDRESS,
  EARN_YVUSD_ZAP_ADDRESS,
} from "../../domain/earn";
import type { EarnCatalogMetadataTransport } from "../../ports/earnCatalogMetadata";
import {
  createKongEarnCatalogMetadataAdapter,
  KongCatalogAdapterError,
  YEARN_KONG_MAX_RESPONSE_BYTES,
  YEARN_KONG_VAULT_LIST_URL,
} from "./kongCatalog";

interface TransportCall {
  readonly url: string;
  readonly init: RequestInit;
}

class RecordingTransport implements EarnCatalogMetadataTransport {
  readonly calls: TransportCall[] = [];

  constructor(
    private readonly handler: (
      url: string,
      init: RequestInit,
    ) => Promise<Response>,
  ) {}

  fetch(url: string, init: RequestInit): Promise<Response> {
    this.calls.push({ url, init });
    return this.handler(url, init);
  }
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

async function settleWithin<T>(
  promise: Promise<T>,
  milliseconds = 250,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error("adapter did not settle within its bound")),
          milliseconds,
        );
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function openBodyResponse(
  options: {
    readonly status?: number;
    readonly contentType?: string;
    readonly contentLength?: string;
    readonly redirected?: boolean;
  } = {},
): { response: Response; cancelled: () => number } {
  let cancellations = 0;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode("["));
    },
    cancel() {
      cancellations += 1;
    },
  });
  const headers: Record<string, string> = {
    "content-type": options.contentType ?? "application/json",
  };
  if (options.contentLength !== undefined) {
    headers["content-length"] = options.contentLength;
  }
  const response = new Response(stream, {
    status: options.status ?? 200,
    headers,
  });
  if (options.redirected === true) {
    Object.defineProperty(response, "redirected", { value: true });
  }
  return { response, cancelled: () => cancellations };
}

function numericChainId(chainId: string): number {
  return Number(chainId.slice("eip155:".length));
}

function kongRows(): Record<string, unknown>[] {
  return EARN_CATALOG.flatMap((vault) => {
    const root = {
      chainId: numericChainId(vault.chainId),
      address: vault.address.toLowerCase(),
      name: `Remote ${vault.name}`,
      symbol: `R-${vault.symbol}`,
      kind: "Multi Strategy",
      origin: "yearn",
      inclusion: { isYearn: true },
      isHidden: false,
      isRetired: false,
      isHighlighted: true,
      asset: {
        address: vault.asset.address.toLowerCase(),
        name: `Remote ${vault.asset.symbol}`,
        symbol: vault.asset.symbol,
        decimals: vault.asset.decimals,
      },
      decimals: vault.decimals,
      tvl: 1_000_000,
      riskLevel: 2,
      fees: { managementFee: 100, performanceFee: 1_000 },
      performance: {
        estimated: {
          apy: 0.05,
          type: "estimated",
          components: {
            katanaNativeYield: 0.02,
            katanaAppRewardsAPR: 0.01,
          },
        },
      },
      inceptTime: 1_700_000_000,
    };
    return [
      root,
      ...(vault.companions ?? []).map((companion) => ({
        ...root,
        address: companion.address.toLowerCase(),
        name: `Remote ${companion.name}`,
        symbol: `R-${companion.symbol}`,
        asset: {
          address: vault.address.toLowerCase(),
          name: `Remote ${vault.name}`,
          symbol: vault.symbol,
          decimals: vault.decimals,
        },
        decimals: companion.decimals,
        isHighlighted: false,
      })),
    ];
  });
}

function adapterFor(
  payload: unknown,
  now = 1_800_000_000_000,
): {
  adapter: ReturnType<typeof createKongEarnCatalogMetadataAdapter>;
  transport: RecordingTransport;
} {
  const transport = new RecordingTransport(async () => jsonResponse(payload));
  return {
    adapter: createKongEarnCatalogMetadataAdapter({
      transport,
      now: () => now,
    }),
    transport,
  };
}

async function expectFailure(
  promise: Promise<unknown>,
  code: KongCatalogAdapterError["code"],
): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    assert.equal(error instanceof KongCatalogAdapterError, true);
    assert.equal((error as KongCatalogAdapterError).code, code);
    assert.equal(
      (error as KongCatalogAdapterError).message,
      "Yearn catalog metadata is unavailable",
    );
    return true;
  });
}

describe("fixed-purpose Yearn Kong catalog metadata adapter", () => {
  test("sends fixed account-free requests for the active chains and releases local identities only", async () => {
    const { adapter, transport } = adapterFor([
      ...kongRows(),
      {
        chainId: 1,
        address: "0x0000000000000000000000000000000000000001",
        walletAddress: "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045",
      },
    ]);

    const evidence = await adapter.fetch();
    assert.deepEqual(
      transport.calls.map(({ url }) => url),
      [
        `${YEARN_KONG_VAULT_LIST_URL}/1?origin=yearn`,
        `${YEARN_KONG_VAULT_LIST_URL}/8453?origin=yearn`,
      ],
    );
    for (const { init } of transport.calls) {
      assert.equal(init.method, "GET");
      assert.deepEqual(init.headers, { accept: "application/json" });
      assert.equal(init.credentials, "omit");
      assert.equal(init.redirect, "error");
      assert.equal(init.referrerPolicy, "no-referrer");
      assert.equal(init.body, undefined);
    }
    assert.equal(
      JSON.stringify(transport.calls).includes(
        "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045",
      ),
      false,
    );

    assert.equal(evidence.phase, "untrusted-earn-catalog-metadata");
    assert.equal(evidence.trust, "third-party-unverified");
    assert.equal(evidence.source, "yearn-kong");
    assert.equal(evidence.catalogVersion, 2);
    assert.equal(evidence.fetchedAtMs, 1_800_000_000_000);
    assert.deepEqual(
      evidence.products.map(({ vaultId, chainId, address }) => ({
        vaultId,
        chainId,
        address,
      })),
      ACTIVE_EARN_CATALOG.map(({ id: vaultId, chainId, address }) => ({
        vaultId,
        chainId,
        address,
      })),
    );
    assert.equal(
      evidence.products.every(
        ({ eligibility, reason }) =>
          eligibility === "eligible" && reason === "eligible",
      ),
      true,
    );
    assert.equal(evidence.products[0]?.observation?.name, "Remote yvUSD");
    assert.deepEqual(evidence.products[0]?.observation?.apy, {
      value: 0.05,
      label: "Est. APY",
      source: "estimated",
      baseValue: 0.02,
      appRewardsValue: 0.01,
    });
    assert.equal(Object.isFrozen(evidence), true);
    assert.equal(Object.isFrozen(evidence.products), true);
    assert.equal(Object.isFrozen(evidence.products[0]), true);
    assert.equal(Object.isFrozen(evidence.products[0]?.observation), true);
    assert.equal(Object.isFrozen(evidence.products[0]?.variants), true);
  });

  test("uses Yearn's staked yBOLD estimate without applying it to direct yBOLD", async () => {
    const rows = kongRows();
    const yBold = EARN_CATALOG.find(({ id }) => id === "ethereum-ybold")!;
    const direct = rows.find(
      ({ address }) => address === yBold.address.toLowerCase(),
    )!;
    const staked = rows.find(
      ({ address }) => address === yBold.companions?.[0]?.address.toLowerCase(),
    )!;
    direct.performance = { oracle: { netAPY: 0.071 } };
    for (const weeklyNet of [0.92367, 0.04, null]) {
      staked.performance = {
        estimated: { apy: 0.05 },
        historical: { weeklyNet },
        oracle: { netAPY: 0.0637 },
      };
      const evidence = await adapterFor(rows).adapter.fetch();
      const product = evidence.products.find(
        ({ vaultId }) => vaultId === yBold.id,
      )!;
      assert.equal(product.variants[0]?.observation?.apy.value, 0.071);
      assert.deepEqual(product.variants[1]?.observation?.apy, {
        label: "Est. APY",
        source: "yearn-ybold-estimate",
        value: Math.max(weeklyNet ?? 0, 0.0637),
      });
    }
  });

  test("fails each selected product closed on missing, duplicate, invalid, or ineligible rows", async () => {
    const rows = kongRows();
    const yvUsd = EARN_CATALOG[0]!;
    const usds = EARN_CATALOG[1]!;
    const weth = EARN_CATALOG[2]!;
    const yBold = EARN_CATALOG[3]!;
    const withoutLocked = rows.filter(
      ({ address }) => address !== yvUsd.companions?.[0]?.address.toLowerCase(),
    );
    const usdsRow = withoutLocked.find(
      ({ address }) => address === usds.address.toLowerCase(),
    )!;
    const wethRow = withoutLocked.find(
      ({ address }) => address === weth.address.toLowerCase(),
    )!;
    const yBoldRow = withoutLocked.find(
      ({ address }) => address === yBold.address.toLowerCase(),
    )!;
    usdsRow.asset = {
      ...(usdsRow.asset as Record<string, unknown>),
      decimals: 6,
    };
    wethRow.tvl = "not-a-number";
    yBoldRow.isRetired = true;
    withoutLocked.push({ ...yBoldRow });

    const { adapter } = adapterFor(withoutLocked);
    const evidence = await adapter.fetch();
    const byId = new Map(
      evidence.products.map((product) => [product.vaultId, product]),
    );
    assert.deepEqual(
      [byId.get(yvUsd.id)?.eligibility, byId.get(yvUsd.id)?.reason],
      ["unavailable", "incomplete-product"],
    );
    assert.deepEqual(
      [byId.get(usds.id)?.eligibility, byId.get(usds.id)?.reason],
      ["ineligible", "policy-mismatch"],
    );
    assert.deepEqual(
      [byId.get(weth.id)?.eligibility, byId.get(weth.id)?.reason],
      ["unavailable", "invalid-metadata"],
    );
    assert.deepEqual(
      [byId.get(yBold.id)?.eligibility, byId.get(yBold.id)?.reason],
      ["unavailable", "duplicate-metadata"],
    );
    assert.equal(byId.get(usds.id)?.observation, null);
  });

  test("keeps root and companion variant observations bound to local policy", async () => {
    const { adapter } = adapterFor(kongRows());
    const evidence = await adapter.fetch();
    const yvUsd = evidence.products[0]!;
    const yBold = evidence.products[3]!;
    assert.deepEqual(
      yvUsd.variants.map(({ id, address }) => [id, address]),
      [
        ["unlocked", EARN_CATALOG[0]!.address],
        ["locked", EARN_CATALOG[0]!.companions![0]!.address],
      ],
    );
    assert.deepEqual(
      yBold.variants.map(({ id, address }) => [id, address]),
      [
        ["direct", EARN_CATALOG[3]!.address],
        ["staked", EARN_CATALOG[3]!.companions![0]!.address],
      ],
    );
    assert.equal(yvUsd.variants[1]?.observation?.name, "Remote Locked yvUSD");
    assert.equal(yBold.variants[1]?.observation?.symbol, "R-ysyBOLD");
    assert.equal(
      evidence.products.some(({ address }) =>
        [EARN_YVUSD_ZAP_ADDRESS, EARN_YBOLD_ZAP_ADDRESS].includes(
          address as never,
        ),
      ),
      false,
    );
  });

  test("rejects malformed top-level, count, media type, body size, redirects, and HTTP failure", async () => {
    await expectFailure(adapterFor({}).adapter.fetch(), "malformed");
    await expectFailure(
      adapterFor(new Array(20_001).fill(null)).adapter.fetch(),
      "malformed",
    );

    const wrongMedia = new RecordingTransport(
      async () =>
        new Response("[]", { headers: { "content-type": "text/plain" } }),
    );
    await expectFailure(
      createKongEarnCatalogMetadataAdapter({ transport: wrongMedia }).fetch(),
      "malformed",
    );

    const oversized = new RecordingTransport(
      async () =>
        new Response("[]", {
          headers: {
            "content-type": "application/json",
            "content-length": String(YEARN_KONG_MAX_RESPONSE_BYTES + 1),
          },
        }),
    );
    await expectFailure(
      createKongEarnCatalogMetadataAdapter({ transport: oversized }).fetch(),
      "body-too-large",
    );

    const streamedOversized = new RecordingTransport(
      async () =>
        new Response("x".repeat(YEARN_KONG_MAX_RESPONSE_BYTES + 1), {
          headers: { "content-type": "application/json" },
        }),
    );
    await expectFailure(
      createKongEarnCatalogMetadataAdapter({
        transport: streamedOversized,
      }).fetch(),
      "body-too-large",
    );

    const redirected = new RecordingTransport(async () => {
      const response = jsonResponse([]);
      Object.defineProperty(response, "redirected", { value: true });
      return response;
    });
    await expectFailure(
      createKongEarnCatalogMetadataAdapter({ transport: redirected }).fetch(),
      "http",
    );

    const http = new RecordingTransport(async () => jsonResponse([], 503));
    await expectFailure(
      createKongEarnCatalogMetadataAdapter({ transport: http }).fetch(),
      "http",
    );
  });

  test("bounds nested JSON depth and rejects unsafe clocks or deadline configuration", async () => {
    let nested: unknown = null;
    for (let index = 0; index < 34; index += 1) nested = [nested];
    await expectFailure(adapterFor(nested).adapter.fetch(), "malformed");
    await expectFailure(
      adapterFor(kongRows(), Number.MAX_SAFE_INTEGER).adapter.fetch(),
      "configuration",
    );
    assert.throws(
      () => createKongEarnCatalogMetadataAdapter({ timeoutMs: 15_001 }),
      (error: unknown) =>
        error instanceof KongCatalogAdapterError &&
        error.code === "configuration",
    );
  });

  test("times out, cancels, and rejects late transport without leaking details", async () => {
    const pendingTransport = () =>
      new RecordingTransport(
        async (_url, init) =>
          await new Promise<Response>((_resolve, reject) => {
            init.signal?.addEventListener("abort", () =>
              reject(new Error("sensitive remote failure")),
            );
          }),
      );

    const timeoutTransport = pendingTransport();
    await expectFailure(
      createKongEarnCatalogMetadataAdapter({
        transport: timeoutTransport,
        timeoutMs: 5,
      }).fetch(),
      "timeout",
    );

    const cancelTransport = pendingTransport();
    const adapter = createKongEarnCatalogMetadataAdapter({
      transport: cancelTransport,
    });
    const pending = adapter.fetch();
    adapter.cancelPending();
    await expectFailure(pending, "cancelled");
    adapter.cancelPending();

    let releaseLate: ((response: Response) => void) | undefined;
    const ignoringTransport = new RecordingTransport(
      async () =>
        await new Promise<Response>((resolve) => {
          releaseLate = resolve;
        }),
    );
    const ignoringAdapter = createKongEarnCatalogMetadataAdapter({
      transport: ignoringTransport,
    });
    const late = ignoringAdapter.fetch();
    ignoringAdapter.cancelPending();
    assert.notEqual(releaseLate, undefined);
    releaseLate!(jsonResponse(kongRows()));
    await expectFailure(late, "cancelled");
  });

  test("bounds stalled body reads by timeout and explicit cancellation", async () => {
    const stalledResponse = () => {
      let markReadStarted: (() => void) | undefined;
      const readStarted = new Promise<void>((resolve) => {
        markReadStarted = resolve;
      });
      let cancellations = 0;
      const stream = new ReadableStream<Uint8Array>({
        pull() {
          markReadStarted?.();
          return new Promise<void>(() => undefined);
        },
        cancel() {
          cancellations += 1;
          return new Promise<void>(() => undefined);
        },
      });
      return {
        response: new Response(stream, {
          headers: { "content-type": "application/json" },
        }),
        readStarted,
        cancellations: () => cancellations,
      };
    };

    const timed = stalledResponse();
    const timedTransport = new RecordingTransport(async () => timed.response);
    await settleWithin(
      expectFailure(
        createKongEarnCatalogMetadataAdapter({
          transport: timedTransport,
          timeoutMs: 5,
        }).fetch(),
        "timeout",
      ),
    );
    assert.equal(timed.cancellations(), 1);

    const cancelled = stalledResponse();
    const cancelTransport = new RecordingTransport(
      async () => cancelled.response,
    );
    const adapter = createKongEarnCatalogMetadataAdapter({
      transport: cancelTransport,
    });
    const pending = adapter.fetch();
    await cancelled.readStarted;
    adapter.cancelPending();
    await settleWithin(expectFailure(pending, "cancelled"));
    assert.equal(cancelled.cancellations(), 1);
  });

  test("actively cancels unread bodies on every early response failure", async () => {
    const cases = [
      { response: openBodyResponse({ status: 503 }), code: "http" as const },
      {
        response: openBodyResponse({ redirected: true }),
        code: "http" as const,
      },
      {
        response: openBodyResponse({ contentType: "text/plain" }),
        code: "malformed" as const,
      },
      {
        response: openBodyResponse({ contentLength: "not-a-length" }),
        code: "malformed" as const,
      },
    ];
    for (const candidate of cases) {
      const transport = new RecordingTransport(
        async () => candidate.response.response,
      );
      await expectFailure(
        createKongEarnCatalogMetadataAdapter({ transport }).fetch(),
        candidate.code,
      );
      await Promise.resolve();
      assert.equal(candidate.response.cancelled(), 1);
    }
  });

  test("classifies response stream failures as coarse transport errors", async () => {
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.error(new Error("sensitive stream failure"));
      },
    });
    const transport = new RecordingTransport(
      async () =>
        new Response(stream, {
          headers: { "content-type": "application/json" },
        }),
    );
    await expectFailure(
      createKongEarnCatalogMetadataAdapter({ transport }).fetch(),
      "transport",
    );
  });
});
