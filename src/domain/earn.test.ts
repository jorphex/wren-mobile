import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  deriveEarnPolicyEvidence,
  EARN_CATALOG,
  EARN_CATALOG_GOLDEN_DIGEST,
  EARN_CATALOG_VERSION,
  EARN_POLICY_VERSION,
  EARN_SUPPORTED_CHAIN_IDS,
  EARN_SYSTEM_TOKENS,
  EARN_YBOLD_STAKED_ADDRESS,
  EARN_YBOLD_ZAP_ADDRESS,
  EARN_YVUSD_LOCKED_ADDRESS,
  EARN_YVUSD_ZAP_ADDRESS,
  findEarnVaultByAddress,
  getEarnVariant,
  getEarnVariants,
  getEarnVault,
  isEarnActionAllowed,
  isEarnAllowedTarget,
  isEarnSystemToken,
  validateEarnCatalogPolicy,
  type EarnCatalogDefinition,
} from "./earn";

function mutableCatalog(): EarnCatalogDefinition[] {
  return EARN_CATALOG.map((vault) => ({
    ...vault,
    asset: { ...vault.asset },
    ...(vault.companions === undefined
      ? {}
      : { companions: vault.companions.map((entry) => ({ ...entry })) }),
    ...(vault.periphery === undefined
      ? {}
      : { periphery: [...vault.periphery] }),
  }));
}

describe("dormant Earn catalog policy", () => {
  test("pins desktop catalog v2 in stable chain and vault order", () => {
    assert.equal(EARN_CATALOG_VERSION, 2);
    assert.equal(EARN_POLICY_VERSION, 1);
    assert.equal(
      EARN_CATALOG_GOLDEN_DIGEST,
      "0xb9405e911655afe46f4a998a946aaa5269292b7b3b0b0ba029ade9b689ff6649",
    );
    assert.deepEqual(EARN_SUPPORTED_CHAIN_IDS, [
      "eip155:1",
      "eip155:8453",
      "eip155:747474",
    ]);
    assert.deepEqual(
      EARN_CATALOG.map((vault) => [
        vault.id,
        vault.chainId,
        vault.address,
        vault.asset.address,
        vault.asset.decimals,
        vault.decimals,
      ]),
      [
        [
          "ethereum-yvusd",
          "eip155:1",
          "0x696d02Db93291651ED510704c9b286841d506987",
          "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
          6,
          6,
        ],
        [
          "ethereum-yvusds-1",
          "eip155:1",
          "0x182863131F9a4630fF9E27830d945B1413e347E8",
          "0xdC035D45d973E3EC169d2276DDab16f1e407384F",
          18,
          18,
        ],
        [
          "ethereum-yvweth-1",
          "eip155:1",
          "0xc56413869c6CDf96496f2b1eF801fEDBdFA7dDB0",
          "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2",
          18,
          18,
        ],
        [
          "ethereum-ybold",
          "eip155:1",
          "0x9F4330700a36B29952869fac9b33f45EEdd8A3d8",
          "0x6440f144b7e50D6a8439336510312d2F54beB01D",
          18,
          18,
        ],
        [
          "base-yvusdc-h",
          "eip155:8453",
          "0xc3BD0A2193c8F027B82ddE3611D18589ef3f62a9",
          "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
          6,
          6,
        ],
        [
          "katana-yvvbusdc",
          "eip155:747474",
          "0x80c34BD3A3569E126e7055831036aa7b212cB159",
          "0x203A662b0BD271A6ed5a60EdFbd04bFce608FD36",
          6,
          6,
        ],
        [
          "katana-yvvbeth",
          "eip155:747474",
          "0xE007CA01894c863d7898045ed5A3B4Abf0b18f37",
          "0xEE7D8BCFb72bC1880D0Cf19822eB0A2e6577aB62",
          18,
          18,
        ],
        [
          "katana-yvvbusdt",
          "eip155:747474",
          "0x9A6bd7B6Fd5C4F87eb66356441502fc7dCdd185B",
          "0x2DCa96907fde857dd3D816880A0df407eeB2D2F2",
          6,
          6,
        ],
      ],
    );
  });

  test("pins companion, zap, and derived variant identities", () => {
    assert.deepEqual(
      EARN_CATALOG.filter((vault) => vault.companions !== undefined).map(
        (vault) => ({
          id: vault.id,
          companions: vault.companions,
          periphery: vault.periphery,
        }),
      ),
      [
        {
          id: "ethereum-yvusd",
          companions: [
            {
              id: "locked",
              address: EARN_YVUSD_LOCKED_ADDRESS,
              name: "Locked yvUSD",
              symbol: "Locked yvUSD",
              decimals: 6,
            },
          ],
          periphery: [EARN_YVUSD_ZAP_ADDRESS],
        },
        {
          id: "ethereum-ybold",
          companions: [
            {
              id: "staked",
              address: EARN_YBOLD_STAKED_ADDRESS,
              name: "Staked yBOLD",
              symbol: "ysyBOLD",
              decimals: 18,
            },
          ],
          periphery: [EARN_YBOLD_ZAP_ADDRESS],
        },
      ],
    );
    assert.deepEqual(
      getEarnVariants("ethereum-yvusd")?.map((variant) => [
        variant.id,
        variant.address,
        variant.asset.address,
        variant.decimals,
      ]),
      [
        [
          "unlocked",
          "0x696d02Db93291651ED510704c9b286841d506987",
          "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
          6,
        ],
        [
          "locked",
          EARN_YVUSD_LOCKED_ADDRESS,
          "0x696d02Db93291651ED510704c9b286841d506987",
          6,
        ],
      ],
    );
    assert.deepEqual(
      getEarnVariants("ethereum-ybold")?.map((variant) => [
        variant.id,
        variant.address,
        variant.asset.address,
        variant.decimals,
      ]),
      [
        [
          "direct",
          "0x9F4330700a36B29952869fac9b33f45EEdd8A3d8",
          "0x6440f144b7e50D6a8439336510312d2F54beB01D",
          18,
        ],
        [
          "staked",
          EARN_YBOLD_STAKED_ADDRESS,
          "0x9F4330700a36B29952869fac9b33f45EEdd8A3d8",
          18,
        ],
      ],
    );
  });

  test("deep-freezes catalog, variants, tokens, and derived evidence", () => {
    assert.equal(Object.isFrozen(EARN_CATALOG), true);
    assert.equal(Object.isFrozen(EARN_CATALOG[0]), true);
    assert.equal(Object.isFrozen(EARN_CATALOG[0]?.asset), true);
    assert.equal(Object.isFrozen(EARN_CATALOG[0]?.companions), true);
    assert.equal(Object.isFrozen(EARN_CATALOG[0]?.companions?.[0]), true);
    assert.equal(Object.isFrozen(EARN_CATALOG[0]?.periphery), true);
    assert.equal(Object.isFrozen(EARN_SYSTEM_TOKENS), true);
    assert.equal(Object.isFrozen(EARN_SYSTEM_TOKENS[0]), true);

    const variant = getEarnVariant("ethereum-yvusd", "locked");
    assert.equal(Object.isFrozen(variant), true);
    assert.equal(Object.isFrozen(variant?.asset), true);
    assert.equal(Object.isFrozen(variant?.allowedActions), true);

    const evidence = deriveEarnPolicyEvidence("ethereum-yvusd", "locked");
    assert.equal(Object.isFrozen(evidence), true);
    assert.equal(Object.isFrozen(evidence?.allowedTargets), true);
    assert.equal(evidence?.catalogVersion, EARN_CATALOG_VERSION);
    assert.equal(evidence?.policyVersion, EARN_POLICY_VERSION);
    assert.equal(evidence?.confirmable, false);
  });

  test("provides stable case-insensitive lookups and distinct allowlists", () => {
    const yvUsd = getEarnVault("ethereum-yvusd");
    assert.equal(yvUsd?.kind, "yvUSD");
    assert.equal(getEarnVault("missing"), undefined);
    assert.equal(
      findEarnVaultByAddress(
        "eip155:1",
        "0x696d02db93291651ed510704c9b286841d506987",
      ),
      yvUsd,
    );
    assert.equal(
      findEarnVaultByAddress("eip155:10", yvUsd?.address ?? ""),
      undefined,
    );

    for (const token of EARN_SYSTEM_TOKENS) {
      assert.equal(isEarnSystemToken(token.chainId, token.address), true);
    }
    assert.equal(isEarnAllowedTarget("eip155:1", EARN_YVUSD_ZAP_ADDRESS), true);
    assert.equal(
      isEarnAllowedTarget(
        "eip155:1",
        "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48",
      ),
      false,
    );
    assert.equal(
      isEarnAllowedTarget(
        "eip155:1",
        "0x0000000000000000000000000000000000000001",
      ),
      false,
    );
  });

  test("enforces the desktop variant action matrix and rejects unsupported actions", () => {
    assert.equal(
      isEarnActionAllowed("ethereum-yvusds-1", "direct", "deposit"),
      true,
    );
    assert.equal(
      isEarnActionAllowed("ethereum-yvusds-1", "direct", "stake"),
      false,
    );
    assert.equal(
      isEarnActionAllowed("ethereum-yvusd", "locked", "start-cooldown"),
      true,
    );
    assert.equal(
      isEarnActionAllowed("ethereum-yvusd", "unlocked", "start-cooldown"),
      false,
    );
    assert.equal(
      isEarnActionAllowed("ethereum-ybold", "direct", "stake"),
      true,
    );
    assert.equal(
      isEarnActionAllowed("ethereum-ybold", "direct", "deposit"),
      false,
    );
    assert.equal(
      isEarnActionAllowed("ethereum-ybold", "staked", "withdraw"),
      true,
    );
    assert.equal(
      isEarnActionAllowed("ethereum-ybold", "staked", "borrow"),
      false,
    );
    assert.equal(isEarnActionAllowed("missing", "direct", "deposit"), false);
  });

  test("fails closed on duplicate ids, addresses, and targets", () => {
    const duplicateId = mutableCatalog();
    duplicateId[1] = { ...duplicateId[1]!, id: duplicateId[0]!.id };
    assert.throws(() => validateEarnCatalogPolicy(duplicateId), /vault id/);

    const duplicateVault = mutableCatalog();
    duplicateVault[1] = {
      ...duplicateVault[1]!,
      address: duplicateVault[0]!.address,
    };
    assert.throws(
      () => validateEarnCatalogPolicy(duplicateVault),
      /vault address/,
    );

    const duplicateAsset = mutableCatalog();
    duplicateAsset[1] = {
      ...duplicateAsset[1]!,
      asset: {
        ...duplicateAsset[1]!.asset,
        address: duplicateAsset[0]!.asset.address,
      },
    };
    assert.throws(
      () => validateEarnCatalogPolicy(duplicateAsset),
      /system token address/,
    );

    const duplicateTarget = mutableCatalog();
    duplicateTarget[3] = {
      ...duplicateTarget[3]!,
      periphery: [EARN_YVUSD_ZAP_ADDRESS],
    };
    assert.throws(
      () => validateEarnCatalogPolicy(duplicateTarget),
      /transaction target/,
    );
  });

  test("fails closed on unsupported chains and mismatched chain, asset, or decimals policy", () => {
    const unsupportedChain = mutableCatalog();
    unsupportedChain[0] = {
      ...unsupportedChain[0]!,
      chainId: "eip155:10" as never,
    };
    assert.throws(
      () => validateEarnCatalogPolicy(unsupportedChain),
      /unsupported chain/,
    );

    const mismatchedName = mutableCatalog();
    mismatchedName[4] = { ...mismatchedName[4]!, chainName: "Ethereum" };
    assert.throws(
      () => validateEarnCatalogPolicy(mismatchedName),
      /chain name mismatch/,
    );

    const mismatchedAssetDecimals = mutableCatalog();
    mismatchedAssetDecimals[0] = {
      ...mismatchedAssetDecimals[0]!,
      asset: { ...mismatchedAssetDecimals[0]!.asset, decimals: 18 },
    };
    assert.throws(
      () => validateEarnCatalogPolicy(mismatchedAssetDecimals),
      /asset decimals mismatch/,
    );

    const mismatchedAsset = mutableCatalog();
    mismatchedAsset[0] = {
      ...mismatchedAsset[0]!,
      asset: {
        ...mismatchedAsset[0]!.asset,
        address: "0x0000000000000000000000000000000000000001",
      },
    };
    assert.throws(
      () => validateEarnCatalogPolicy(mismatchedAsset),
      /golden digest mismatch/,
    );

    const mismatchedCompanionDecimals = mutableCatalog();
    mismatchedCompanionDecimals[0] = {
      ...mismatchedCompanionDecimals[0]!,
      companions: [
        { ...mismatchedCompanionDecimals[0]!.companions![0]!, decimals: 18 },
      ],
    };
    assert.throws(
      () => validateEarnCatalogPolicy(mismatchedCompanionDecimals),
      /companion decimals mismatch/,
    );

    const noncanonicalAddress = mutableCatalog();
    noncanonicalAddress[0] = {
      ...noncanonicalAddress[0]!,
      address:
        "0x696d02db93291651ed510704c9b286841d506987" as EarnCatalogDefinition["address"],
    };
    assert.throws(
      () => validateEarnCatalogPolicy(noncanonicalAddress),
      /not checksummed/,
    );
  });

  test("captures every descriptor once without consulting Proxy getters", () => {
    const source = mutableCatalog();
    const first = source[0]!;
    const descriptorReads = new Map<PropertyKey, number>();
    let ordinaryReads = 0;
    const proxy = new Proxy(first, {
      get() {
        ordinaryReads += 1;
        throw new Error("ordinary property read");
      },
      getOwnPropertyDescriptor(target, key) {
        descriptorReads.set(key, (descriptorReads.get(key) ?? 0) + 1);
        return Reflect.getOwnPropertyDescriptor(target, key);
      },
    });
    source[0] = proxy;

    const validated = validateEarnCatalogPolicy(source);
    assert.equal(ordinaryReads, 0);
    assert.equal(
      [...descriptorReads.values()].every((count) => count === 1),
      true,
    );
    assert.notEqual(validated, source);
    assert.notEqual(validated[0], first);
    assert.notEqual(validated[0]?.asset, first.asset);

    const changingAsset = { ...first.asset };
    let addressDescriptors = 0;
    const changingProxy = new Proxy(changingAsset, {
      getOwnPropertyDescriptor(target, key) {
        const descriptor = Reflect.getOwnPropertyDescriptor(target, key);
        if (key !== "address" || descriptor === undefined) return descriptor;
        addressDescriptors += 1;
        return {
          ...descriptor,
          value:
            addressDescriptors === 1
              ? first.asset.address
              : "0x0000000000000000000000000000000000000001",
        };
      },
    });
    const changingSource = mutableCatalog();
    changingSource[0] = {
      ...changingSource[0]!,
      asset: changingProxy,
    };
    assert.doesNotThrow(() => validateEarnCatalogPolicy(changingSource));
    assert.equal(addressDescriptors, 1);
  });

  test("rejects getters, extra or missing keys, symbols, and nonplain records", () => {
    const getterSource = mutableCatalog();
    let getterReads = 0;
    const getterAsset = { ...getterSource[0]!.asset };
    Object.defineProperty(getterAsset, "address", {
      configurable: true,
      enumerable: true,
      get() {
        getterReads += 1;
        return getterSource[0]!.asset.address;
      },
    });
    getterSource[0] = { ...getterSource[0]!, asset: getterAsset };
    assert.throws(() => validateEarnCatalogPolicy(getterSource), /fields/);
    assert.equal(getterReads, 0);

    const extraSource = mutableCatalog() as (EarnCatalogDefinition & {
      extra?: boolean;
    })[];
    extraSource[0] = { ...extraSource[0]!, extra: true };
    assert.throws(() => validateEarnCatalogPolicy(extraSource), /fields/);

    const missingSource =
      mutableCatalog() as unknown as Partial<EarnCatalogDefinition>[];
    delete (missingSource[0] as { description?: string }).description;
    assert.throws(() => validateEarnCatalogPolicy(missingSource), /fields/);

    const symbolSource =
      mutableCatalog() as unknown as (EarnCatalogDefinition & {
        [key: symbol]: boolean;
      })[];
    symbolSource[0]![Symbol("hidden")] = true;
    assert.throws(() => validateEarnCatalogPolicy(symbolSource), /fields/);

    const prototypeSource = mutableCatalog();
    prototypeSource[0] = Object.assign(
      Object.create({ inherited: true }) as EarnCatalogDefinition,
      prototypeSource[0],
    );
    assert.throws(
      () => validateEarnCatalogPolicy(prototypeSource),
      /prototype/,
    );
  });

  test("rejects sparse, oversized, and embellished catalog arrays before semantics", () => {
    const sparse = new Array(8) as unknown[];
    sparse[0] = mutableCatalog()[0];
    assert.throws(() => validateEarnCatalogPolicy(sparse), /catalog entries/);

    const oversized = new Array(9).fill(mutableCatalog()[0]);
    assert.throws(() => validateEarnCatalogPolicy(oversized), /catalog length/);

    const sparseCompanion = mutableCatalog();
    sparseCompanion[0] = {
      ...sparseCompanion[0]!,
      companions: new Array(1),
    };
    assert.throws(
      () => validateEarnCatalogPolicy(sparseCompanion),
      /companion.*entries/,
    );

    const embellished = mutableCatalog() as EarnCatalogDefinition[] & {
      note?: string;
    };
    embellished.note = "not policy";
    assert.throws(() => validateEarnCatalogPolicy(embellished), /entries/);
  });

  test("golden digest rejects valid-looking field, address, and action-policy drift", () => {
    const presentationDrift = mutableCatalog();
    presentationDrift[1] = {
      ...presentationDrift[1]!,
      description: "A Yearn multi-strategy vault for USDS.",
    };
    assert.throws(
      () => validateEarnCatalogPolicy(presentationDrift),
      /golden digest mismatch/,
    );

    const addressDrift = mutableCatalog();
    addressDrift[1] = {
      ...addressDrift[1]!,
      address: "0x0000000000000000000000000000000000000001",
    };
    assert.throws(
      () => validateEarnCatalogPolicy(addressDrift),
      /golden digest mismatch/,
    );

    const actionDrift = mutableCatalog();
    actionDrift[3] = {
      ...actionDrift[3]!,
      kind: "yvUSD",
      companions: [
        {
          ...actionDrift[3]!.companions![0]!,
          id: "locked",
        },
      ],
    };
    assert.throws(
      () => validateEarnCatalogPolicy(actionDrift),
      /golden digest mismatch/,
    );
  });
});
