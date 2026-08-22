import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setImmediate } from "node:timers/promises";
import { describe, test } from "node:test";

import { getAddress, toBeHex } from "ethers";

import { computeRpcConfigFingerprint } from "../adapters/rpc/router";
import type { StoredCustomErc20Definition } from "../adapters/sqlite/customErc20Definitions";
import { createUnverifiedErc20AssetDefinition } from "../domain/asset";
import { createAssetPortfolioPriceObservation } from "../domain/assetPortfolioPrice";
import { createCustomErc20MetadataObservation } from "../domain/customErc20Metadata";
import { createEvmChain, DEFAULT_EVM_CHAINS } from "../domain/chain";
import type { EvmChainConfig } from "../domain/chain";
import type { EnabledChainAssetPortfolio } from "./enabledAssetPortfolios";
import {
  createEnabledAssetPortfolioPricesReader,
  EnabledAssetPortfolioPricesError,
  enabledAssetPortfolioPriceIdentity,
} from "./enabledAssetPortfolioPrices";

const NOW = 1_787_116_000_000;
const HASH = `0x${"ab".repeat(32)}` as const;
const unavailable = Object.freeze({ phase: "unavailable" } as const);

function enabled(index: number): EvmChainConfig {
  return createEvmChain({ ...DEFAULT_EVM_CHAINS[index]!, enabled: true });
}

function record(
  chain: EvmChainConfig,
  index: number,
): StoredCustomErc20Definition {
  const definition = createUnverifiedErc20AssetDefinition({
    chainId: chain.id,
    contractAddress: getAddress(toBeHex(index, 20)),
    name: `Token ${index}`,
    symbol: `T${index}`,
    decimals: 18,
  });
  const observation = createCustomErc20MetadataObservation({
    definition,
    totalSupplyBaseUnits: 1n,
    configFingerprint: computeRpcConfigFingerprint({
      chainId: chain.id,
      endpoints: chain.rpcEndpoints,
    }),
    anchor: { number: 1n, hash: HASH },
    observedAtMs: NOW,
  });
  return Object.freeze({
    observation,
    userAcceptedAtMs: NOW,
    createdAtMs: NOW,
    updatedAtMs: NOW,
  });
}

function portfolio(
  chain: EvmChainConfig,
  count: number,
  offset: number,
): EnabledChainAssetPortfolio {
  return Object.freeze({
    chain,
    nativeBalance: unavailable,
    balanceCoverage: Object.freeze({
      native: false,
      scheduledAssetIds: Object.freeze([]),
      assetIds: Object.freeze([]),
    }),
    tokens: Object.freeze(
      Array.from({ length: count }, (_, index) =>
        Object.freeze({
          record: record(chain, offset + index),
          balance: Object.freeze({
            phase: "ready" as const,
            snapshot: Object.freeze({
              definition: record(chain, offset + index).observation.definition,
              accountAddress: getAddress(
                "0x1111111111111111111111111111111111111111",
              ),
              baseUnits: BigInt(index + 1),
              anchor: Object.freeze({ number: 1n, hash: HASH }),
              retrievedAtMs: NOW,
            }),
          }),
        }),
      ),
    ),
  });
}

function missingObservation(
  chain: EvmChainConfig,
  tokens: readonly ReturnType<typeof createUnverifiedErc20AssetDefinition>[],
) {
  return createAssetPortfolioPriceObservation({
    chainId: chain.id,
    observedAtMs: NOW,
    entries: [
      { assetId: `${chain.id}/native`, kind: "native", phase: "missing" },
      ...tokens.map((token) => ({
        assetId: token.assetId,
        kind: "erc20" as const,
        phase: "missing" as const,
      })),
    ],
  });
}

describe("enabled asset portfolio prices", () => {
  test("bounds chain concurrency and each exact account-free token set", async () => {
    const portfolios = [
      portfolio(enabled(0), 20, 1),
      portfolio(enabled(1), 2, 101),
      portfolio(enabled(4), 2, 201),
    ];
    let active = 0;
    let maximum = 0;
    const counts: number[] = [];
    const reader = createEnabledAssetPortfolioPricesReader(
      async (chain, tokens) => {
        counts.push(tokens.length);
        active += 1;
        maximum = Math.max(maximum, active);
        await setImmediate();
        active -= 1;
        return missingObservation(chain, tokens);
      },
    );

    const result = await reader(portfolios, { nowMs: () => NOW });

    assert.deepEqual(counts, [16, 2, 2, 4]);
    assert.equal(maximum, 2);
    assert.equal(result.coverage, "complete");
    assert.deepEqual(
      result.chains.map((chain) => chain.completedBatches),
      [2, 1, 1],
    );
  });

  test("isolates one chain failure and keeps identity account-free", async () => {
    const portfolios = [
      portfolio(enabled(0), 1, 1),
      portfolio(enabled(4), 1, 2),
    ];
    const identity = enabledAssetPortfolioPriceIdentity(portfolios);
    assert.ok(identity);
    assert.equal(
      identity.includes("0x1111111111111111111111111111111111111111"),
      false,
    );
    const result = await createEnabledAssetPortfolioPricesReader(
      async (chain, tokens) => {
        if (chain.id === portfolios[1]?.chain.id) throw new Error("offline");
        return missingObservation(chain, tokens);
      },
    )(portfolios, { nowMs: () => NOW });

    assert.equal(result.coverage, "partial");
    assert.deepEqual(
      result.chains.map((chain) => chain.assets.map((asset) => asset.phase)),
      [["observed"], ["unavailable"]],
    );
  });

  test("detects caller cancellation before provider work", async () => {
    const portfolios = [portfolio(enabled(0), 1, 1)];
    const controller = new AbortController();
    controller.abort();
    let reads = 0;
    await assert.rejects(
      () =>
        createEnabledAssetPortfolioPricesReader(async (chain, tokens) => {
          reads += 1;
          return missingObservation(chain, tokens);
        })(portfolios, { signal: controller.signal, nowMs: () => NOW }),
      (error: unknown) =>
        error instanceof EnabledAssetPortfolioPricesError &&
        error.code === "cancelled",
    );
    assert.equal(reads, 0);
  });

  test("aggregate hook remains activation, focus, foreground and timer owned while retaining exact shared evidence", () => {
    const source = readFileSync(
      new URL("./useEnabledAssetPortfolioPrices.ts", import.meta.url),
      "utf8",
    );
    assert.match(source, /active = true/u);
    assert.match(source, /5 \* 60 \* 1_000/u);
    assert.match(source, /onInactive: \(\) => cancel\(false\)/u);
    assert.match(source, /return \(\) => \{[\s\S]*cancel\(false\)/u);
    assert.match(source, /enabledPrices\.get\(requestIdentity\)/u);
    assert.doesNotMatch(source, /accountAddress|SQLite/u);
  });
});
