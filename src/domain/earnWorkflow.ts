import { Interface, getAddress } from "ethers";

import {
  EARN_CATALOG,
  EARN_SUPPORTED_CHAIN_IDS,
  getEarnVariant,
  getEarnVault,
  type EarnCatalogDefinition,
  type EarnAction,
  type EarnChainId,
  type EarnVariantId,
} from "./earn";

/**
 * Execution covers exactly the locally pinned Desktop catalog.  This is an
 * allowlist, not a discovered-chain capability: a vault always selects the
 * chain, target, calldata, and allowance spender itself.
 */
export const EARN_WORKFLOW_CHAIN_IDS = Object.freeze([
  ...EARN_SUPPORTED_CHAIN_IDS,
] as const);
export type EarnWorkflowChainId = EarnChainId;
export const EARN_WORKFLOW_POLICY_VERSION = 1 as const;

/** Immutable catalog; no remote metadata can add an executable route. */
export const EARN_WORKFLOW_CATALOG: readonly EarnCatalogDefinition[] =
  Object.freeze([...EARN_CATALOG]);
const EARN_WORKFLOW_VAULTS = new Map(
  EARN_WORKFLOW_CATALOG.map((vault) => [vault.id, vault]),
);
const EARN_WORKFLOW_CHAIN_ID_SET: ReadonlySet<string> = new Set(
  EARN_WORKFLOW_CHAIN_IDS,
);
const EARN_WORKFLOW_RPC_CHAIN_IDS: Readonly<
  Record<EarnWorkflowChainId, `0x${string}`>
> = Object.freeze({
  "eip155:1": "0x1",
  "eip155:8453": "0x2105",
  "eip155:747474": "0xb67f2",
});

const UINT256_MAX = (1n << 256n) - 1n;
const AMOUNT = /^(?:[1-9][0-9]{0,77}|0)$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

const erc20 = new Interface([
  "function approve(address spender,uint256 amount) returns (bool)",
]);
const erc4626 = new Interface([
  "function deposit(uint256 assets,address receiver) returns (uint256)",
  "function withdraw(uint256 assets,address receiver,address owner) returns (uint256)",
  "function redeem(uint256 shares,address receiver,address owner) returns (uint256)",
]);
const yvUsdZap = new Interface([
  "function zapIn(uint256 assets,address receiver) returns (uint256)",
  "function zapOut(uint256 shares,address receiver) returns (uint256)",
]);
const yvUsdLocked = new Interface([
  "function startCooldown(uint256 shares)",
  "function cancelCooldown()",
]);
const yBoldZap = new Interface([
  "function zapIn(uint256 assets,address receiver) returns (uint256)",
  "function zapOut(uint256 shares,address receiver,uint256 maxLoss) returns (uint256)",
]);

export type EarnWorkflowProfile =
  "approval-reset" | "approval-exact" | "action";
/**
 * The yvUSD locked asset exit is deliberately absent. It needs a verified
 * predecessor receipt and a separately refreshed secondary quote before it
 * can become an admitted workflow route.
 */
/**
 * ERC-4626 redeem stages use `amountBaseUnits` as shares. All other stages
 * use the existing action unit: assets for ERC-4626 withdraw/deposit, with
 * the locked yvUSD unlock keeping its separately proven predecessor-handoff
 * semantics.
 */
export type EarnWorkflowStage =
  "single" | "redeem" | "locked-unlock" | "locked-unlock-redeem";

export interface EarnWorkflowRequest {
  readonly vaultId: string;
  readonly variantId: EarnVariantId;
  readonly action: EarnAction;
  readonly stage: EarnWorkflowStage;
  /** Canonical base units.  Cancellation is the sole zero-amount action. */
  readonly amountBaseUnits: string;
}

export interface EarnWorkflowStep {
  readonly kind: "earn-workflow-step";
  readonly policyVersion: typeof EARN_WORKFLOW_POLICY_VERSION;
  readonly chainId: EarnWorkflowChainId;
  readonly profile: EarnWorkflowProfile;
  readonly vaultId: string;
  readonly variantId: EarnVariantId;
  readonly action: EarnAction;
  readonly stage: EarnWorkflowStage;
  readonly amountBaseUnits: bigint;
  readonly target: `0x${string}`;
  readonly data: `0x${string}`;
  readonly approval: Readonly<{
    readonly token: `0x${string}`;
    readonly spender: `0x${string}`;
    readonly amountBaseUnits: bigint;
  }> | null;
}

/**
 * The exact ERC-20 whose code, decimals, and balance must be re-observed at
 * the pinned block.  It is derived from the fixed step, never from a caller
 * supplied token selection.
 */
export interface EarnWorkflowObservedAsset {
  readonly address: `0x${string}`;
  readonly decimals: number;
}

export class EarnWorkflowPolicyError extends Error {
  constructor(readonly code: "invalid-request" | "unsupported-route") {
    super(`Earn workflow policy failed: ${code}`);
    this.name = "EarnWorkflowPolicyError";
  }
}

function fail(code: EarnWorkflowPolicyError["code"]): never {
  throw new EarnWorkflowPolicyError(code);
}

function canonicalAddress(value: unknown): `0x${string}` {
  if (typeof value !== "string" || !ADDRESS.test(value))
    fail("invalid-request");
  try {
    const address = getAddress(value);
    if (address !== value) fail("invalid-request");
    return address as `0x${string}`;
  } catch (error) {
    if (error instanceof EarnWorkflowPolicyError) throw error;
    fail("invalid-request");
  }
}

function canonicalAmount(value: unknown, allowZero: boolean): bigint {
  if (typeof value !== "string" || !AMOUNT.test(value)) fail("invalid-request");
  const amount = BigInt(value);
  if (amount > UINT256_MAX || (!allowZero && amount === 0n)) {
    fail("invalid-request");
  }
  return amount;
}

export function isEarnWorkflowChainId(
  candidate: unknown,
): candidate is EarnWorkflowChainId {
  return (
    typeof candidate === "string" && EARN_WORKFLOW_CHAIN_ID_SET.has(candidate)
  );
}

/** Exact RPC identity for one of the pinned workflow chains. */
export function earnWorkflowRpcChainId(
  chainId: EarnWorkflowChainId,
): `0x${string}` {
  return EARN_WORKFLOW_RPC_CHAIN_IDS[chainId];
}

export function earnWorkflowObservedAsset(
  step: Pick<EarnWorkflowStep, "vaultId" | "variantId" | "approval">,
): EarnWorkflowObservedAsset {
  const vault = getEarnVault(step.vaultId);
  const variant = getEarnVariant(step.vaultId, step.variantId);
  if (!vault || !variant) fail("unsupported-route");
  const address = step.approval?.token ?? variant.asset.address;
  if (address === vault.address) {
    return Object.freeze({ address, decimals: vault.decimals });
  }
  if (address === vault.asset.address || address === variant.asset.address) {
    return Object.freeze({ address, decimals: variant.asset.decimals });
  }
  const companion = vault.companions?.find((item) => item.address === address);
  if (companion) {
    return Object.freeze({ address, decimals: companion.decimals });
  }
  fail("unsupported-route");
}

function exactRequest(input: unknown): EarnWorkflowRequest {
  try {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      fail("invalid-request");
    }
    const keys = Reflect.ownKeys(input);
    const expected = [
      "vaultId",
      "variantId",
      "action",
      "stage",
      "amountBaseUnits",
    ];
    if (
      (Object.getPrototypeOf(input) !== Object.prototype &&
        Object.getPrototypeOf(input) !== null) ||
      keys.length !== expected.length ||
      keys.some((key) => typeof key !== "string" || !expected.includes(key))
    ) {
      fail("invalid-request");
    }
    const output = Object.create(null) as Record<string, unknown>;
    for (const key of expected) {
      const descriptor = Object.getOwnPropertyDescriptor(input, key);
      if (!descriptor?.enumerable || !("value" in descriptor)) {
        fail("invalid-request");
      }
      output[key] = descriptor.value;
    }
    if (
      typeof output.vaultId !== "string" ||
      typeof output.variantId !== "string" ||
      typeof output.action !== "string" ||
      typeof output.stage !== "string" ||
      typeof output.amountBaseUnits !== "string"
    ) {
      fail("invalid-request");
    }
    return Object.freeze({
      vaultId: output.vaultId,
      variantId: output.variantId as EarnVariantId,
      action: output.action as EarnAction,
      stage: output.stage as EarnWorkflowStage,
      amountBaseUnits: output.amountBaseUnits,
    });
  } catch (error) {
    if (error instanceof EarnWorkflowPolicyError) throw error;
    fail("invalid-request");
  }
}

function actionStep(
  request: EarnWorkflowRequest,
  owner: `0x${string}`,
): Omit<EarnWorkflowStep, "profile"> {
  const vault = EARN_WORKFLOW_VAULTS.get(request.vaultId);
  const variant = getEarnVariant(request.vaultId, request.variantId);
  if (
    !vault ||
    !variant ||
    (variant.address !== vault.address &&
      !vault.companions?.some(({ address }) => address === variant.address))
  ) {
    fail("unsupported-route");
  }
  const amount = canonicalAmount(
    request.amountBaseUnits,
    request.action === "cancel-cooldown",
  );
  if (request.action === "cancel-cooldown" && amount !== 0n) {
    fail("invalid-request");
  }
  const root = canonicalAddress(vault.address);
  const targetVariant = canonicalAddress(variant.address);
  const asset = canonicalAddress(variant.asset.address);
  const companions = vault.companions ?? [];
  const locked = companions.find(({ id }) => id === "locked");
  const staked = companions.find(({ id }) => id === "staked");
  const periphery = vault.periphery ?? [];
  const zap = periphery[0] ? canonicalAddress(periphery[0]) : undefined;
  let target: `0x${string}`;
  let data: `0x${string}`;
  let approval: EarnWorkflowStep["approval"] = null;

  if (vault.kind === "direct") {
    if (
      request.variantId !== "direct" ||
      (request.stage !== "single" && request.stage !== "redeem")
    ) {
      fail("unsupported-route");
    }
    target = targetVariant;
    if (request.action === "deposit" && request.stage === "single") {
      data = erc4626.encodeFunctionData("deposit", [
        amount,
        owner,
      ]) as `0x${string}`;
      approval = Object.freeze({
        token: asset,
        spender: target,
        amountBaseUnits: amount,
      });
    } else if (request.action === "withdraw") {
      data =
        request.stage === "redeem"
          ? (erc4626.encodeFunctionData("redeem", [
              amount,
              owner,
              owner,
            ]) as `0x${string}`)
          : (erc4626.encodeFunctionData("withdraw", [
              amount,
              owner,
              owner,
            ]) as `0x${string}`);
    } else {
      fail("unsupported-route");
    }
  } else if (vault.kind === "yvUSD") {
    if (
      request.variantId === "unlocked" &&
      (request.stage === "single" || request.stage === "redeem")
    ) {
      target = root;
      if (request.action === "deposit" && request.stage === "single") {
        data = erc4626.encodeFunctionData("deposit", [
          amount,
          owner,
        ]) as `0x${string}`;
        approval = Object.freeze({
          token: asset,
          spender: target,
          amountBaseUnits: amount,
        });
      } else if (request.action === "withdraw") {
        data =
          request.stage === "redeem"
            ? (erc4626.encodeFunctionData("redeem", [
                amount,
                owner,
                owner,
              ]) as `0x${string}`)
            : (erc4626.encodeFunctionData("withdraw", [
                amount,
                owner,
                owner,
              ]) as `0x${string}`);
      } else {
        fail("unsupported-route");
      }
    } else if (request.variantId === "locked" && locked && zap) {
      const lockedAddress = canonicalAddress(locked.address);
      if (request.action === "deposit" && request.stage === "single") {
        target = zap;
        data = yvUsdZap.encodeFunctionData("zapIn", [
          amount,
          owner,
        ]) as `0x${string}`;
        approval = Object.freeze({
          token: asset,
          spender: target,
          amountBaseUnits: amount,
        });
      } else if (
        request.action === "start-cooldown" &&
        request.stage === "single"
      ) {
        target = lockedAddress;
        data = yvUsdLocked.encodeFunctionData("startCooldown", [
          amount,
        ]) as `0x${string}`;
      } else if (
        request.action === "cancel-cooldown" &&
        request.stage === "single"
      ) {
        target = lockedAddress;
        data = yvUsdLocked.encodeFunctionData(
          "cancelCooldown",
        ) as `0x${string}`;
      } else if (
        request.action === "withdraw" &&
        (request.stage === "locked-unlock" ||
          request.stage === "locked-unlock-redeem")
      ) {
        target = lockedAddress;
        data =
          request.stage === "locked-unlock-redeem"
            ? (erc4626.encodeFunctionData("redeem", [
                amount,
                owner,
                owner,
              ]) as `0x${string}`)
            : (erc4626.encodeFunctionData("withdraw", [
                amount,
                owner,
                owner,
              ]) as `0x${string}`);
      } else {
        fail("unsupported-route");
      }
    } else {
      fail("unsupported-route");
    }
  } else if (vault.kind === "yBOLD" && staked && zap) {
    const stakedAddress = canonicalAddress(staked.address);
    if (
      request.variantId === "direct" &&
      request.action === "stake" &&
      request.stage === "single"
    ) {
      target = stakedAddress;
      data = erc4626.encodeFunctionData("deposit", [
        amount,
        owner,
      ]) as `0x${string}`;
      approval = Object.freeze({
        token: root,
        spender: target,
        amountBaseUnits: amount,
      });
    } else if (
      request.variantId === "staked" &&
      request.action === "deposit" &&
      request.stage === "single"
    ) {
      target = zap;
      data = yBoldZap.encodeFunctionData("zapIn", [
        amount,
        owner,
      ]) as `0x${string}`;
      approval = Object.freeze({
        token: asset,
        spender: target,
        amountBaseUnits: amount,
      });
    } else if (
      request.variantId === "staked" &&
      request.action === "withdraw" &&
      request.stage === "single"
    ) {
      target = zap;
      // maxLoss is pinned to zero; no caller can supply a tolerance.
      data = yBoldZap.encodeFunctionData("zapOut", [
        amount,
        owner,
        0,
      ]) as `0x${string}`;
      approval = Object.freeze({
        token: stakedAddress,
        spender: target,
        amountBaseUnits: amount,
      });
    } else {
      fail("unsupported-route");
    }
  } else {
    fail("unsupported-route");
  }

  return Object.freeze({
    kind: "earn-workflow-step" as const,
    policyVersion: EARN_WORKFLOW_POLICY_VERSION,
    chainId: vault.chainId,
    vaultId: vault.id,
    variantId: request.variantId,
    action: request.action,
    stage: request.stage,
    amountBaseUnits: amount,
    target,
    data,
    approval,
  });
}

/**
 * Builds exactly one call.  A caller must run this again after every receipt;
 * this function accepts no stored calldata or workflow-step object.
 */
export function deriveEarnWorkflowStep(
  requestCandidate: unknown,
  ownerCandidate: unknown,
  profile: EarnWorkflowProfile,
): EarnWorkflowStep {
  const request = exactRequest(requestCandidate);
  const owner = canonicalAddress(ownerCandidate);
  const base = actionStep(request, owner);
  if (profile === "action") return Object.freeze({ ...base, profile });
  if (!base.approval) fail("unsupported-route");
  if (profile !== "approval-reset" && profile !== "approval-exact") {
    fail("invalid-request");
  }
  const amount =
    profile === "approval-reset" ? 0n : base.approval.amountBaseUnits;
  return Object.freeze({
    ...base,
    profile,
    target: base.approval.token,
    data: erc20.encodeFunctionData("approve", [
      base.approval.spender,
      amount,
    ]) as `0x${string}`,
  });
}
