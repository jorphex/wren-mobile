import type { SQLiteDatabase } from "expo-sqlite";

import { computeRpcConfigFingerprint } from "../adapters/rpc/router";
import {
  readAccountRegistry,
  readAccountRegistryInTransaction,
} from "../adapters/sqlite/accountRegistry";
import { readEvmChainRegistryInTransaction } from "../adapters/sqlite/chains";
import {
  createContractCallSigningRequest,
  type ContractCallSigningRequest,
} from "../domain/contractCallExecution";
import {
  deriveEarnWorkflowStep,
  earnWorkflowRpcChainId,
  type EarnWorkflowProfile,
  type EarnWorkflowRequest,
} from "../domain/earnWorkflow";
import {
  createEarnWorkflowSigningRequest,
  type EarnWorkflowSigningRequest,
} from "../domain/earnWorkflowSigning";
import type { RpcPort } from "../ports/rpc";
import type { EarnCatalogMetadataEvidence } from "../ports/earnCatalogMetadata";
import { buildFixedEarnContractCallPreflight } from "./contractCallPreflight";
import { buildAdmittedEarnWorkflowPreflight } from "./earnWorkflowCoordinator";
import type {
  EarnWorkflowExecutionCoordinatorDependencies,
  EarnWorkflowExecutionResult,
} from "./earnWorkflowExecutionCoordinator";

/**
 * This must remain a literal false independent of generic contract-call and
 * ERC-20 transfer gates. It is intentionally the only production entry point
 * for dormant Earn workflow execution.
 */
export const EARN_WORKFLOW_EXECUTION_ENABLED: boolean = false;

export class EarnWorkflowExecutionError extends Error {
  constructor(readonly code: "unavailable") {
    super(`Earn workflow execution failed: ${code}`);
    this.name = "EarnWorkflowExecutionError";
  }
}

export interface AdmittedEarnWorkflowSigningInput {
  readonly workflowId: string;
  readonly stepIndex: number;
  readonly operationId: string;
  readonly request: EarnWorkflowRequest;
  readonly profile: EarnWorkflowProfile;
  readonly metadata?: EarnCatalogMetadataEvidence;
  readonly lockedExitParentWorkflowId?: string;
}

export interface EarnWorkflowExecutionOptions {
  readonly signal?: AbortSignal;
  /** Bounded orchestration deadline; never extends a caller cancellation. */
  readonly timeoutMs?: number;
}

function assertActive(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new EarnWorkflowExecutionError("unavailable");
}

/**
 * Post-gate-only builder. It first obtains the complete generic contract-call
 * review, then rereads every Earn condition at that exact block hash. This is
 * intentionally two sessions, but never two uncorrelated `latest` anchors.
 */
export async function buildAdmittedEarnWorkflowSigningRequest(
  database: SQLiteDatabase,
  rpc: RpcPort,
  input: AdmittedEarnWorkflowSigningInput,
  nowMs: () => number = Date.now,
  options: EarnWorkflowExecutionOptions = {},
): Promise<
  Readonly<{
    readonly earnPreflight: Awaited<
      ReturnType<typeof buildAdmittedEarnWorkflowPreflight>
    >;
    readonly contractCall: ContractCallSigningRequest;
    readonly signingRequest: EarnWorkflowSigningRequest;
  }>
> {
  const timeoutMs = options.timeoutMs ?? 30_000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 30_000)
    throw new EarnWorkflowExecutionError("unavailable");
  assertActive(options.signal);
  const deadline = new AbortController();
  const relayAbort = () => deadline.abort();
  options.signal?.addEventListener("abort", relayAbort, { once: true });
  const timeout = setTimeout(() => deadline.abort(), timeoutMs);
  try {
    const now = nowMs();
    if (!Number.isSafeInteger(now) || now <= 0)
      throw new EarnWorkflowExecutionError("unavailable");
    const accounts = await readAccountRegistry(database);
    const account = accounts.selected;
    if (!account || account.type === "watch")
      throw new EarnWorkflowExecutionError("unavailable");
    const step = deriveEarnWorkflowStep(
      input.request,
      account.address,
      input.profile,
    );
    // Generic contract preflight has a tightly parsed local intent shape. The
    // values below are derived only from the fixed Earn step and selected signer.
    const authority = Object.freeze({
      requestIdentity: `earn:${input.workflowId}:${input.stepIndex}`,
      approvedChainId: step.chainId,
      approvedAccount: account.address,
      expiresAt: Math.floor(now / 1_000) + 60,
    });
    const params = Object.freeze([
      Object.freeze({
        version: "2.0.0",
        chainId: earnWorkflowRpcChainId(step.chainId),
        atomicRequired: false,
        from: account.address,
        calls: Object.freeze([
          Object.freeze({ to: step.target, value: "0x0", data: step.data }),
        ]),
      }),
    ]);
    const contractPreflight = await buildFixedEarnContractCallPreflight(
      database,
      rpc,
      authority,
      params,
      { nowMs, signal: deadline.signal },
    );
    assertActive(deadline.signal);
    const requiredAnchor = Object.freeze({
      number:
        `0x${contractPreflight.evidence.block.number.toString(16)}` as `0x${string}`,
      hash: contractPreflight.evidence.block.hash as `0x${string}`,
    });
    const earnPreflight = await buildAdmittedEarnWorkflowPreflight(
      database,
      rpc,
      input.request,
      input.profile,
      nowMs,
      requiredAnchor,
      {
        signal: deadline.signal,
        ...(input.metadata ? { metadata: input.metadata } : {}),
      },
    );
    assertActive(deadline.signal);
    if (
      earnPreflight.anchor.hash !== requiredAnchor.hash ||
      earnPreflight.anchor.number !== requiredAnchor.number ||
      earnPreflight.step.target !== step.target ||
      earnPreflight.step.data !== step.data
    ) {
      throw new EarnWorkflowExecutionError("unavailable");
    }
    const finalSnapshot: {
      account: typeof accounts.selected;
      fingerprint?: string;
    } = { account: null };
    await database.withExclusiveTransactionAsync(async (transaction) => {
      assertActive(deadline.signal);
      finalSnapshot.account = (
        await readAccountRegistryInTransaction(transaction)
      ).selected;
      const chains = await readEvmChainRegistryInTransaction(transaction);
      if (chains.selected.id === step.chainId) {
        finalSnapshot.fingerprint = computeRpcConfigFingerprint({
          chainId: chains.selected.id,
          endpoints: chains.selected.rpcEndpoints,
        });
      }
    });
    const final = finalSnapshot.account;
    if (
      !final ||
      final.type === "watch" ||
      final.id !== account.id ||
      final.address !== account.address
    )
      throw new EarnWorkflowExecutionError("unavailable");
    const configFingerprint = rpc.getConfigFingerprint();
    if (
      !/^0x[0-9a-f]{64}$/.test(configFingerprint) ||
      finalSnapshot.fingerprint !== configFingerprint
    )
      throw new EarnWorkflowExecutionError("unavailable");
    const contractCall = createContractCallSigningRequest(
      contractPreflight,
      input.operationId,
      contractPreflight.evidence.evaluatedAtMs,
    );
    const signingRequest = createEarnWorkflowSigningRequest({
      workflowId: input.workflowId,
      stepIndex: input.stepIndex,
      request: input.request,
      profile: input.profile,
      authority: {
        accountId: final.id,
        accountAddress: final.address,
        chainId: step.chainId,
        rpcConfigFingerprint: configFingerprint as `0x${string}`,
      },
      anchor: {
        number: contractCall.reviewEvidence.anchor.number,
        hash: contractCall.reviewEvidence.anchor.hash,
      },
      contractCall,
    });
    return Object.freeze({ earnPreflight, contractCall, signingRequest });
  } finally {
    clearTimeout(timeout);
    options.signal?.removeEventListener("abort", relayAbort);
  }
}

/**
 * Rejects before reading any candidate. In particular, this entry point must
 * not parse a request, open RPC, read SQLite, create an outbox row, invoke a
 * native module, sign, or broadcast while the literal gate is false.
 */
export async function executeProductionEarnWorkflowStep(
  database: SQLiteDatabase,
  rpc: RpcPort,
  input: Readonly<{
    workflowId: string;
    stepIndex: number;
    request: EarnWorkflowRequest;
    profile: EarnWorkflowProfile;
    metadata?: EarnCatalogMetadataEvidence;
    lockedExitParentWorkflowId?: string;
  }>,
  dependencies: EarnWorkflowExecutionCoordinatorDependencies,
): Promise<EarnWorkflowExecutionResult> {
  if (EARN_WORKFLOW_EXECUTION_ENABLED !== true) {
    throw new EarnWorkflowExecutionError("unavailable");
  }
  // Dynamic import avoids a runtime cycle with the post-gate builder while
  // retaining one production composition boundary. There is deliberately no
  // caller-provided enable switch.
  const { executeAdmittedEarnWorkflowStep } =
    await import("./earnWorkflowExecutionCoordinator");
  return executeAdmittedEarnWorkflowStep(database, rpc, input, dependencies);
}
