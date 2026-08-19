import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { EARN_CATALOG, getEarnVariants } from "./earn";
import {
  createEarnVaultPositionSnapshot,
  parseEarnPositionCooldownStatusWords,
  parseEarnPositionUint256Word,
  type EarnPositionCooldownEvidenceInput,
  type EarnVaultPositionEvidenceInput,
} from "./earnPosition";

const ACCOUNT = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
const ANCHOR_HASH = `0x${"ab".repeat(32)}` as const;
const MAX_UINT256 = (1n << 256n) - 1n;

function word(value: bigint): string {
  return `0x${value.toString(16).padStart(64, "0")}`;
}

function statusWords(
  cooldownEnd: bigint,
  windowEnd: bigint,
  shares: bigint,
): string {
  return `0x${[cooldownEnd, windowEnd, shares]
    .map((value) => value.toString(16).padStart(64, "0"))
    .join("")}`;
}

function cooldown(
  cooldownEnd = 0n,
  windowEnd = 0n,
  shares = 0n,
): EarnPositionCooldownEvidenceInput {
  return {
    cooldownDurationWord: word(120n),
    withdrawalWindowWord: word(60n),
    statusWords: statusWords(cooldownEnd, windowEnd, shares),
  };
}

function evidence(
  vaultId = "ethereum-yvusds-1",
  retrievedAtMs = 1_700_000_000_000,
): EarnVaultPositionEvidenceInput {
  const vault = EARN_CATALOG.find((candidate) => candidate.id === vaultId);
  const variants = getEarnVariants(vaultId);
  assert.ok(vault);
  assert.ok(variants);
  return {
    vaultId,
    accountAddress: ACCOUNT,
    assetBalanceWord: word(0n),
    variants: variants.map((variant) => ({
      id: variant.id,
      sharesWord: word(0n),
      assetsWord: word(0n),
      cooldown:
        vault.kind === "yvUSD" && variant.id === "locked" ? cooldown() : null,
    })),
    anchor: { number: "0x10", hash: ANCHOR_HASH },
    retrievedAtMs,
  };
}

function withLockedCooldown(
  source: EarnVaultPositionEvidenceInput,
  next: EarnPositionCooldownEvidenceInput,
): EarnVaultPositionEvidenceInput {
  return {
    ...source,
    variants: source.variants.map((variant) =>
      variant.id === "locked" ? { ...variant, cooldown: next } : variant,
    ),
  };
}

describe("Earn position domain", () => {
  test("resolves every identity and variant shape from the local catalog", () => {
    for (const vault of EARN_CATALOG) {
      const input = evidence(vault.id);
      const snapshot = createEarnVaultPositionSnapshot(input);
      const variants = getEarnVariants(vault.id);
      assert.ok(variants);

      assert.equal(snapshot.kind, "yearn-vault-position");
      assert.equal(snapshot.catalogVersion, 2);
      assert.equal(snapshot.vaultId, vault.id);
      assert.equal(snapshot.chainId, vault.chainId);
      assert.equal(snapshot.vaultAddress, vault.address);
      assert.equal(snapshot.assetAddress, vault.asset.address);
      assert.deepEqual(
        snapshot.variants.map(({ id, address, assetAddress }) => ({
          id,
          address,
          assetAddress,
        })),
        variants.map((variant) => ({
          id: variant.id,
          address: variant.address,
          assetAddress: variant.asset.address,
        })),
      );
      assert.equal(Object.isFrozen(snapshot), true);
      assert.equal(Object.isFrozen(snapshot.anchor), true);
      assert.equal(Object.isFrozen(snapshot.variants), true);
      assert.equal(
        snapshot.variants.every(
          (variant) =>
            Object.isFrozen(variant) &&
            (variant.cooldown === null || Object.isFrozen(variant.cooldown)),
        ),
        true,
      );
      assert.notEqual(snapshot.variants, input.variants);
    }
  });

  test("keeps the loose deposit asset separate from position ownership", () => {
    const looseOnly = createEarnVaultPositionSnapshot({
      ...evidence(),
      assetBalanceWord: word(50n),
    });
    assert.equal(looseOnly.assetBalanceBaseUnits, 50n);
    assert.equal(looseOnly.hasPosition, false);

    const source = evidence();
    const held = createEarnVaultPositionSnapshot({
      ...source,
      variants: [
        { ...source.variants[0]!, sharesWord: word(7n), assetsWord: word(9n) },
      ],
    });
    assert.equal(held.variants[0]?.sharesBaseUnits, 7n);
    assert.equal(held.variants[0]?.assetsBaseUnits, 9n);
    assert.equal(held.hasPosition, true);
  });

  test("preserves exact uint256 zero and maximum values", () => {
    assert.equal(parseEarnPositionUint256Word(word(0n)), 0n);
    assert.equal(parseEarnPositionUint256Word(word(MAX_UINT256)), MAX_UINT256);

    const source = evidence();
    const snapshot = createEarnVaultPositionSnapshot({
      ...source,
      assetBalanceWord: word(MAX_UINT256),
      variants: [
        {
          ...source.variants[0]!,
          sharesWord: word(MAX_UINT256),
          assetsWord: word(MAX_UINT256),
        },
      ],
    });
    assert.equal(snapshot.assetBalanceBaseUnits, MAX_UINT256);
    assert.equal(snapshot.variants[0]?.sharesBaseUnits, MAX_UINT256);
  });

  test("recognizes a cooldown-only yvUSD position and derives exact time boundaries", () => {
    const at = (seconds: number, end: bigint, windowEnd: bigint, shares = 3n) =>
      createEarnVaultPositionSnapshot(
        withLockedCooldown(
          evidence("ethereum-yvusd", seconds * 1_000),
          cooldown(end, windowEnd, shares),
        ),
      );

    assert.equal(
      at(99, 100n, 160n).variants[1]?.cooldown?.status,
      "cooling-down",
    );
    assert.equal(
      at(100, 100n, 160n).variants[1]?.cooldown?.status,
      "withdrawal-window",
    );
    assert.equal(
      at(160, 100n, 160n).variants[1]?.cooldown?.status,
      "withdrawal-window",
    );
    assert.equal(at(161, 100n, 160n).variants[1]?.cooldown?.status, "expired");
    assert.equal(at(99, 100n, 160n, 0n).variants[1]?.cooldown?.status, "none");
    assert.equal(at(99, 100n, 160n).hasPosition, true);
  });

  test("bounds cooldown times to exact safe integers without bounding shares", () => {
    const source = evidence("ethereum-yvusd");
    const maximum = BigInt(Number.MAX_SAFE_INTEGER);
    const accepted = createEarnVaultPositionSnapshot(
      withLockedCooldown(source, {
        cooldownDurationWord: word(maximum),
        withdrawalWindowWord: word(maximum),
        statusWords: statusWords(maximum, maximum, MAX_UINT256),
      }),
    );
    assert.equal(accepted.variants[1]?.cooldown?.cooldownEnd, maximum);
    assert.equal(accepted.variants[1]?.cooldown?.sharesBaseUnits, MAX_UINT256);

    const tooLarge = maximum + 1n;
    for (const invalid of [
      {
        cooldownDurationWord: word(tooLarge),
        withdrawalWindowWord: word(0n),
        statusWords: statusWords(0n, 0n, 1n),
      },
      {
        cooldownDurationWord: word(0n),
        withdrawalWindowWord: word(tooLarge),
        statusWords: statusWords(0n, 0n, 1n),
      },
      {
        cooldownDurationWord: word(0n),
        withdrawalWindowWord: word(0n),
        statusWords: statusWords(tooLarge, tooLarge, 1n),
      },
      {
        cooldownDurationWord: word(0n),
        withdrawalWindowWord: word(0n),
        statusWords: statusWords(0n, tooLarge, 1n),
      },
    ]) {
      assert.throws(() =>
        createEarnVaultPositionSnapshot(withLockedCooldown(source, invalid)),
      );
    }
  });

  test("requires exact lowercase bounded ABI encodings", () => {
    assert.deepEqual(
      parseEarnPositionCooldownStatusWords(statusWords(1n, 2n, 3n)),
      [1n, 2n, 3n],
    );
    assert.equal(
      Object.isFrozen(
        parseEarnPositionCooldownStatusWords(statusWords(1n, 2n, 3n)),
      ),
      true,
    );
    for (const malformed of [
      null,
      "0x0",
      `0x${"00".repeat(31)}`,
      `0x${"00".repeat(33)}`,
      `0x${"AA".repeat(32)}`,
      `0x${"0".repeat(1_000_000)}`,
    ]) {
      assert.throws(() => parseEarnPositionUint256Word(malformed));
    }

    const source = evidence("ethereum-yvusd");
    const locked = source.variants[1];
    assert.ok(locked?.cooldown);
    for (const malformed of [
      "0x0",
      `0x${"00".repeat(95)}`,
      `0x${"AA".repeat(96)}`,
      `0x${"0".repeat(1_000_000)}`,
    ]) {
      assert.throws(() =>
        createEarnVaultPositionSnapshot(
          withLockedCooldown(source, {
            ...locked.cooldown!,
            statusWords: malformed,
          }),
        ),
      );
    }
  });

  test("rejects evidence that does not exactly match catalog variants and cooldown shape", () => {
    const direct = evidence();
    assert.throws(() =>
      createEarnVaultPositionSnapshot({ ...direct, variants: [] }),
    );
    assert.throws(() =>
      createEarnVaultPositionSnapshot({
        ...direct,
        variants: [{ ...direct.variants[0]!, id: "locked" }],
      }),
    );
    assert.throws(() =>
      createEarnVaultPositionSnapshot({
        ...direct,
        variants: [
          {
            ...direct.variants[0]!,
            sharesWord: word(0n),
            assetsWord: word(1n),
          },
        ],
      }),
    );
    assert.throws(() =>
      createEarnVaultPositionSnapshot({
        ...direct,
        variants: [{ ...direct.variants[0]!, cooldown: cooldown() }],
      }),
    );

    const yvUsd = evidence("ethereum-yvusd");
    assert.throws(() =>
      createEarnVaultPositionSnapshot({
        ...yvUsd,
        variants: yvUsd.variants.map((variant) => ({
          ...variant,
          cooldown: null,
        })),
      }),
    );
    assert.throws(() =>
      createEarnVaultPositionSnapshot(
        withLockedCooldown(yvUsd, cooldown(20n, 19n, 1n)),
      ),
    );
  });

  test("rejects unknown identities, noncanonical anchors, accounts, and times", () => {
    const source = evidence();
    for (const invalid of [
      { ...source, vaultId: "ethereum-unknown" },
      { ...source, vaultId: "x".repeat(1_000_000) },
      { ...source, accountAddress: ACCOUNT.toLowerCase() },
      {
        ...source,
        accountAddress: "0x0000000000000000000000000000000000000000",
      },
      { ...source, anchor: { ...source.anchor, number: "0x00" } },
      {
        ...source,
        anchor: { ...source.anchor, number: `0x1${"0".repeat(64)}` },
      },
      {
        ...source,
        anchor: { ...source.anchor, hash: ANCHOR_HASH.toUpperCase() },
      },
      { ...source, retrievedAtMs: -1 },
      { ...source, retrievedAtMs: 1.5 },
      { ...source, retrievedAtMs: Number.MAX_VALUE },
    ]) {
      assert.throws(() => createEarnVaultPositionSnapshot(invalid));
    }
  });

  test("captures records and arrays without ordinary property reads", () => {
    const source = evidence("ethereum-yvusd");
    const variants = new Proxy([...source.variants], {
      get() {
        throw new Error("ordinary array reads are forbidden");
      },
    });
    const input = new Proxy(
      { ...source, variants },
      {
        get() {
          throw new Error("ordinary record reads are forbidden");
        },
      },
    );
    assert.equal(
      createEarnVaultPositionSnapshot(input).vaultId,
      source.vaultId,
    );

    let getterInvoked = false;
    const accessor = { ...source };
    Object.defineProperty(accessor, "vaultId", {
      enumerable: true,
      get() {
        getterInvoked = true;
        return source.vaultId;
      },
    });
    assert.throws(() => createEarnVaultPositionSnapshot(accessor));
    assert.equal(getterInvoked, false);
  });

  test("rejects embellished, sparse, accessor-backed, and oversized shapes", () => {
    const source = evidence();
    assert.throws(() =>
      createEarnVaultPositionSnapshot({
        ...source,
        extra: true,
      } as unknown as EarnVaultPositionEvidenceInput),
    );
    const sparse = new Array(1) as EarnVaultPositionEvidenceInput["variants"];
    assert.throws(() =>
      createEarnVaultPositionSnapshot({ ...source, variants: sparse }),
    );
    const oversized = Array.from(
      { length: 100_000 },
      () => source.variants[0]!,
    );
    assert.throws(() =>
      createEarnVaultPositionSnapshot({ ...source, variants: oversized }),
    );
    let enumeratedOversized = false;
    const guardedOversized = new Proxy(oversized, {
      ownKeys() {
        enumeratedOversized = true;
        throw new Error("oversized array keys must not be enumerated");
      },
    });
    assert.throws(() =>
      createEarnVaultPositionSnapshot({
        ...source,
        variants: guardedOversized,
      }),
    );
    assert.equal(enumeratedOversized, false);

    const firstVariant = source.variants[0];
    assert.ok(firstVariant);
    const variantAccessor = { ...firstVariant };
    Object.defineProperty(variantAccessor, "sharesWord", {
      enumerable: true,
      get: () => word(0n),
    });
    assert.throws(() =>
      createEarnVaultPositionSnapshot({
        ...source,
        variants: [variantAccessor],
      }),
    );
  });

  test("requires the exact array prototype without reading element accessors", () => {
    const source = evidence();
    class VariantArray extends Array<
      EarnVaultPositionEvidenceInput["variants"][number]
    > {}
    const subclass = new VariantArray(...source.variants);
    const customPrototype = [...source.variants];
    Object.setPrototypeOf(customPrototype, Object.create(Array.prototype));
    const nullPrototype = [...source.variants];
    Object.setPrototypeOf(nullPrototype, null);

    for (const variants of [subclass, customPrototype, nullPrototype]) {
      assert.throws(() =>
        createEarnVaultPositionSnapshot({ ...source, variants }),
      );
    }

    let accessorInvoked = false;
    const accessorWithInvalidPrototype = [...source.variants];
    Object.defineProperty(accessorWithInvalidPrototype, "0", {
      enumerable: true,
      get() {
        accessorInvoked = true;
        return source.variants[0];
      },
    });
    Object.setPrototypeOf(accessorWithInvalidPrototype, null);
    assert.throws(() =>
      createEarnVaultPositionSnapshot({
        ...source,
        variants: accessorWithInvalidPrototype,
      }),
    );
    assert.equal(accessorInvoked, false);

    const trappedPrototype = new Proxy([...source.variants], {
      getPrototypeOf() {
        throw new Error("prototype trap failure");
      },
      get() {
        throw new Error("ordinary reads are forbidden");
      },
    });
    assert.throws(() =>
      createEarnVaultPositionSnapshot({
        ...source,
        variants: trappedPrototype,
      }),
    );
  });
});
