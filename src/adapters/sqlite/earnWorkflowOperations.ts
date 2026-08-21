import type { SQLiteDatabase } from "expo-sqlite";
import { Transaction as EthersTransaction } from "ethers";

import {
  EARN_WORKFLOW_POLICY_VERSION,
  deriveEarnWorkflowStep,
  isEarnWorkflowChainId,
  type EarnWorkflowChainId,
  type EarnWorkflowProfile,
  type EarnWorkflowRequest,
} from "../../domain/earnWorkflow";
import { MAX_EARN_WORKFLOW_STEPS } from "../../domain/earnWorkflowSigning";
import {
  EARN_WORKFLOW_TRANSACTION_PROFILE,
  beginTransactionReviewInTransaction,
  revalidateTransactionOperation,
  type BeginTransactionReviewInput,
  type TransactionOperation,
  type TransactionOperationRow,
} from "./transactionOperations";

const WORKFLOW_ID = /^earnwf:[0-9a-f]{32}$/;
const OPERATION_ID = /^txop:[0-9a-f]{32}$/;
const HASH = /^0x[0-9a-f]{64}$/;
const QUANTITY = /^0x(?:0|[1-9a-f][0-9a-f]*)$/;
const AMOUNT = /^(?:0|[1-9][0-9]{0,77})$/;
const MAX_WORKFLOWS = 128;
const MAX_STEPS = MAX_EARN_WORKFLOW_STEPS;

export type EarnWorkflowDurableState =
  "active" | "completed" | "failed" | "cancelled" | "uncertain";
export type EarnWorkflowStepState =
  | "reviewing"
  | "signed"
  | "submitting"
  | "submitted"
  | "confirmed"
  | "failed"
  | "interrupted"
  | "uncertain";

export interface EarnWorkflowRecord {
  readonly workflowId: `earnwf:${string}`;
  readonly accountId: string;
  readonly accountAddress: string;
  readonly chainId: EarnWorkflowChainId;
  readonly request: Readonly<EarnWorkflowRequest>;
  readonly configFingerprint: `0x${string}`;
  readonly state: EarnWorkflowDurableState;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface EarnWorkflowStepRecord {
  readonly workflowId: `earnwf:${string}`;
  readonly stepIndex: number;
  readonly profile: EarnWorkflowProfile;
  readonly preflightFingerprint: `0x${string}`;
  readonly anchor: Readonly<{
    readonly number: `0x${string}`;
    readonly hash: `0x${string}`;
  }>;
  readonly operationId: `txop:${string}`;
  readonly state: EarnWorkflowStepState;
  readonly receipt: Readonly<{
    readonly status: "0x0" | "0x1";
    readonly blockNumber: `0x${string}`;
    readonly blockHash: `0x${string}`;
  }> | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

/**
 * Receipt-only correlation for a locked yvUSD exit. The amount for its child
 * is deliberately absent: it must come from a new, anchored quote.
 */
export interface EarnLockedExitHandoff {
  readonly parentWorkflowId: `earnwf:${string}`;
  readonly parentOperationId: `txop:${string}`;
  readonly accountId: string;
  readonly accountAddress: string;
  readonly vaultId: "ethereum-yvusd";
  readonly receipt: Readonly<{
    readonly transactionHash: `0x${string}`;
    readonly blockNumber: `0x${string}`;
    readonly blockHash: `0x${string}`;
  }>;
  readonly childWorkflowId: `earnwf:${string}` | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

interface WorkflowRow {
  readonly workflow_id: unknown;
  readonly account_id: unknown;
  readonly account_address: unknown;
  readonly chain_id: unknown;
  readonly vault_id: unknown;
  readonly variant_id: unknown;
  readonly action: unknown;
  readonly stage: unknown;
  readonly amount_base_units: unknown;
  readonly config_fingerprint: unknown;
  readonly state: unknown;
  readonly created_at: unknown;
  readonly updated_at: unknown;
}

interface StepRow {
  readonly workflow_id: unknown;
  readonly step_index: unknown;
  readonly profile: unknown;
  readonly preflight_fingerprint: unknown;
  readonly anchor_number: unknown;
  readonly anchor_hash: unknown;
  readonly operation_id: unknown;
  readonly state: unknown;
  readonly receipt_status: unknown;
  readonly receipt_block_number: unknown;
  readonly receipt_block_hash: unknown;
  readonly created_at: unknown;
  readonly updated_at: unknown;
}

interface LockedExitHandoffRow {
  readonly parent_workflow_id: unknown;
  readonly parent_operation_id: unknown;
  readonly account_id: unknown;
  readonly account_address: unknown;
  readonly vault_id: unknown;
  readonly receipt_transaction_hash: unknown;
  readonly receipt_block_number: unknown;
  readonly receipt_block_hash: unknown;
  readonly child_workflow_id: unknown;
  readonly created_at: unknown;
  readonly updated_at: unknown;
}

function invalid(message: string): never {
  throw new Error(`Invalid Earn workflow operation: ${message}`);
}

function timestamp(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) <= 0) invalid("time");
  return value as number;
}

function fingerprint(value: unknown, label: string): `0x${string}` {
  if (typeof value !== "string" || !HASH.test(value)) invalid(label);
  return value as `0x${string}`;
}

function workflowId(value: unknown): `earnwf:${string}` {
  if (typeof value !== "string" || !WORKFLOW_ID.test(value))
    invalid("workflow id");
  return value as `earnwf:${string}`;
}

function operationId(value: unknown): `txop:${string}` {
  if (typeof value !== "string" || !OPERATION_ID.test(value))
    invalid("operation id");
  return value as `txop:${string}`;
}

function requestFrom(
  row: Pick<
    WorkflowRow,
    "vault_id" | "variant_id" | "action" | "stage" | "amount_base_units"
  >,
): EarnWorkflowRequest {
  if (
    typeof row.vault_id !== "string" ||
    typeof row.variant_id !== "string" ||
    typeof row.action !== "string" ||
    typeof row.stage !== "string" ||
    typeof row.amount_base_units !== "string" ||
    !AMOUNT.test(row.amount_base_units)
  )
    invalid("request");
  return Object.freeze({
    vaultId: row.vault_id,
    variantId: row.variant_id as EarnWorkflowRequest["variantId"],
    action: row.action as EarnWorkflowRequest["action"],
    stage: row.stage as EarnWorkflowRequest["stage"],
    amountBaseUnits: row.amount_base_units,
  });
}

function recordFrom(row: WorkflowRow): EarnWorkflowRecord {
  if (
    typeof row.account_id !== "string" ||
    row.account_id.length < 1 ||
    typeof row.account_address !== "string" ||
    !/^0x[0-9a-fA-F]{40}$/.test(row.account_address) ||
    !isEarnWorkflowChainId(row.chain_id) ||
    !["active", "completed", "failed", "cancelled", "uncertain"].includes(
      String(row.state),
    )
  )
    invalid("workflow row");
  const request = requestFrom(row);
  // Persisted input must still resolve through the fixed catalog; SQLite text
  // fields are not a second authority for a target/calldata.
  try {
    const step = deriveEarnWorkflowStep(request, row.account_address, "action");
    if (step.chainId !== row.chain_id) invalid("workflow chain");
  } catch {
    invalid("workflow policy");
  }
  const createdAt = timestamp(row.created_at);
  const updatedAt = timestamp(row.updated_at);
  if (updatedAt < createdAt) invalid("workflow time");
  return Object.freeze({
    workflowId: workflowId(row.workflow_id),
    accountId: row.account_id,
    accountAddress: row.account_address,
    chainId: row.chain_id,
    request,
    configFingerprint: fingerprint(row.config_fingerprint, "configuration"),
    state: row.state as EarnWorkflowDurableState,
    createdAt,
    updatedAt,
  });
}

function lockedExitHandoffFrom(
  row: LockedExitHandoffRow,
): EarnLockedExitHandoff {
  if (
    typeof row.account_id !== "string" ||
    row.account_id.length < 1 ||
    typeof row.account_address !== "string" ||
    !/^0x[0-9a-fA-F]{40}$/.test(row.account_address) ||
    row.vault_id !== "ethereum-yvusd" ||
    (row.child_workflow_id !== null &&
      (typeof row.child_workflow_id !== "string" ||
        !WORKFLOW_ID.test(row.child_workflow_id)))
  ) {
    invalid("locked exit handoff");
  }
  const createdAt = timestamp(row.created_at);
  const updatedAt = timestamp(row.updated_at);
  if (updatedAt < createdAt) invalid("locked exit handoff time");
  if (
    typeof row.receipt_block_number !== "string" ||
    !QUANTITY.test(row.receipt_block_number)
  ) {
    invalid("locked exit handoff receipt");
  }
  return Object.freeze({
    parentWorkflowId: workflowId(row.parent_workflow_id),
    parentOperationId: operationId(row.parent_operation_id),
    accountId: row.account_id,
    accountAddress: row.account_address,
    vaultId: "ethereum-yvusd",
    receipt: Object.freeze({
      transactionHash: fingerprint(
        row.receipt_transaction_hash,
        "locked exit receipt transaction",
      ),
      blockNumber: row.receipt_block_number as `0x${string}`,
      blockHash: fingerprint(
        row.receipt_block_hash,
        "locked exit receipt block",
      ),
    }),
    childWorkflowId:
      row.child_workflow_id === null ? null : workflowId(row.child_workflow_id),
    createdAt,
    updatedAt,
  });
}

function stepFrom(row: StepRow): EarnWorkflowStepRecord {
  if (
    !Number.isSafeInteger(row.step_index) ||
    (row.step_index as number) < 0 ||
    (row.step_index as number) >= MAX_STEPS ||
    (row.profile !== "approval-reset" &&
      row.profile !== "approval-exact" &&
      row.profile !== "action") ||
    ![
      "reviewing",
      "signed",
      "submitting",
      "submitted",
      "confirmed",
      "failed",
      "interrupted",
      "uncertain",
    ].includes(String(row.state)) ||
    typeof row.anchor_number !== "string" ||
    !QUANTITY.test(row.anchor_number)
  )
    invalid("step row");
  const createdAt = timestamp(row.created_at);
  const updatedAt = timestamp(row.updated_at);
  if (updatedAt < createdAt) invalid("step time");
  const terminal = row.state === "confirmed" || row.state === "failed";
  if (
    terminal !== (row.receipt_status !== null) ||
    (terminal &&
      (row.receipt_status !== (row.state === "confirmed" ? "0x1" : "0x0") ||
        typeof row.receipt_block_number !== "string" ||
        !QUANTITY.test(row.receipt_block_number) ||
        typeof row.receipt_block_hash !== "string" ||
        !HASH.test(row.receipt_block_hash)))
  )
    invalid("receipt");
  return Object.freeze({
    workflowId: workflowId(row.workflow_id),
    stepIndex: row.step_index as number,
    profile: row.profile,
    preflightFingerprint: fingerprint(row.preflight_fingerprint, "preflight"),
    anchor: Object.freeze({
      number: row.anchor_number as `0x${string}`,
      hash: fingerprint(row.anchor_hash, "anchor"),
    }),
    operationId: operationId(row.operation_id),
    state: row.state as EarnWorkflowStepState,
    receipt: terminal
      ? Object.freeze({
          status: row.receipt_status as "0x0" | "0x1",
          blockNumber: row.receipt_block_number as `0x${string}`,
          blockHash: row.receipt_block_hash as `0x${string}`,
        })
      : null,
    createdAt,
    updatedAt,
  });
}

async function workflows(database: SQLiteDatabase) {
  const rows = await database.getAllAsync<WorkflowRow>(
    `SELECT workflow_id, account_id, account_address, chain_id, vault_id, variant_id, action, stage,
            amount_base_units, config_fingerprint, state, created_at, updated_at
     FROM earn_workflows ORDER BY created_at ASC, workflow_id ASC LIMIT ${MAX_WORKFLOWS + 1}`,
  );
  if (rows.length > MAX_WORKFLOWS) invalid("workflow capacity");
  return Object.freeze(rows.map(recordFrom));
}

async function steps(database: SQLiteDatabase, id: `earnwf:${string}`) {
  const rows = await database.getAllAsync<StepRow>(
    `SELECT workflow_id, step_index, profile, preflight_fingerprint, anchor_number, anchor_hash,
            operation_id, state, receipt_status, receipt_block_number, receipt_block_hash,
            created_at, updated_at
     FROM earn_workflow_steps WHERE workflow_id = $workflowId ORDER BY step_index ASC`,
    { $workflowId: id },
  );
  if (rows.length > MAX_STEPS) invalid("step capacity");
  const result = rows.map(stepFrom);
  if (result.some((step, index) => step.stepIndex !== index))
    invalid("step order");
  return Object.freeze(result);
}

async function lockedExitHandoffs(database: SQLiteDatabase) {
  const rows = await database.getAllAsync<LockedExitHandoffRow>(
    `SELECT parent_workflow_id, parent_operation_id, account_id, account_address, vault_id,
            receipt_transaction_hash, receipt_block_number, receipt_block_hash, child_workflow_id,
            created_at, updated_at
       FROM earn_locked_exit_handoffs ORDER BY created_at ASC, parent_workflow_id ASC LIMIT ${MAX_WORKFLOWS + 1}`,
  );
  if (rows.length > MAX_WORKFLOWS) invalid("locked exit handoff capacity");
  return Object.freeze(rows.map(lockedExitHandoffFrom));
}

/** Lists only unclaimed receipt proofs for the selected public account. */
export async function listEarnLockedExitHandoffs(
  database: SQLiteDatabase,
  accountId: string,
): Promise<readonly EarnLockedExitHandoff[]> {
  if (typeof accountId !== "string" || accountId.length < 1)
    invalid("locked exit handoff account");
  return Object.freeze(
    (await lockedExitHandoffs(database)).filter(
      (handoff) =>
        handoff.accountId === accountId && handoff.childWorkflowId === null,
    ),
  );
}

export interface EarnWorkflowProgress {
  readonly workflow: EarnWorkflowRecord;
  readonly steps: readonly EarnWorkflowStepRecord[];
}

/** Durable, public-only recovery/progress projection; it never starts work. */
export async function listEarnWorkflowProgress(
  database: SQLiteDatabase,
  accountId: string,
): Promise<readonly EarnWorkflowProgress[]> {
  if (typeof accountId !== "string" || accountId.length < 1)
    invalid("workflow account");
  const result: EarnWorkflowProgress[] = [];
  for (const workflow of await workflows(database)) {
    if (workflow.accountId !== accountId) continue;
    result.push(
      Object.freeze({
        workflow,
        steps: await steps(database, workflow.workflowId),
      }),
    );
  }
  return Object.freeze(result);
}

/** Removes only fully terminal associations before the shared tx outbox prunes. */
async function pruneTerminalWorkflows(database: SQLiteDatabase, required = 1) {
  const all = await workflows(database);
  // A locked yvUSD first-exit receipt is a durable predecessor proof for its
  // independently admitted second exit. Keep both sides while that handoff is
  // still live; otherwise a routine outbox-capacity prune could erase the
  // exact receipt evidence between the two user-approved transactions.
  const workflowState = new Map(
    all.map((workflow) => [workflow.workflowId, workflow.state]),
  );
  const protectedWorkflowIds = new Set<`earnwf:${string}`>();
  for (const handoff of await lockedExitHandoffs(database)) {
    const childState =
      handoff.childWorkflowId === null
        ? undefined
        : workflowState.get(handoff.childWorkflowId);
    if (
      handoff.childWorkflowId === null ||
      (childState !== undefined &&
        !["completed", "failed", "cancelled"].includes(childState))
    ) {
      protectedWorkflowIds.add(handoff.parentWorkflowId);
      if (handoff.childWorkflowId !== null)
        protectedWorkflowIds.add(handoff.childWorkflowId);
    }
  }
  const candidates = all
    .filter(
      (workflow) =>
        ["completed", "failed", "cancelled"].includes(workflow.state) &&
        !protectedWorkflowIds.has(workflow.workflowId),
    )
    .sort(
      (left, right) =>
        left.updatedAt - right.updatedAt || left.createdAt - right.createdAt,
    )
    .slice(0, Math.max(0, all.length - MAX_WORKFLOWS + required));
  for (const workflow of candidates) {
    // association first: transaction_operations deliberately remains activity
    // history and can subsequently be pruned by its own retention policy.
    await database.runAsync(
      `DELETE FROM earn_locked_exit_handoffs
        WHERE parent_workflow_id = $workflowId OR child_workflow_id = $workflowId`,
      { $workflowId: workflow.workflowId },
    );
    await database.runAsync(
      "DELETE FROM earn_workflow_steps WHERE workflow_id = $workflowId",
      { $workflowId: workflow.workflowId },
    );
    const result = await database.runAsync(
      `DELETE FROM earn_workflows WHERE workflow_id = $workflowId AND state IN ('completed', 'failed', 'cancelled')`,
      { $workflowId: workflow.workflowId },
    );
    if (result.changes !== 1) invalid("terminal retention");
  }
}

export async function admitEarnWorkflowInTransaction(
  database: SQLiteDatabase,
  input: {
    readonly workflowId: string;
    readonly accountId: string;
    readonly accountAddress: string;
    readonly request: EarnWorkflowRequest;
    readonly configFingerprint: string;
    readonly createdAt: number;
  },
): Promise<EarnWorkflowRecord> {
  const id = workflowId(input.workflowId);
  const createdAt = timestamp(input.createdAt);
  if (typeof input.accountId !== "string" || input.accountId.length < 1)
    invalid("account");
  const configFingerprint = fingerprint(
    input.configFingerprint,
    "configuration",
  );
  let step;
  try {
    step = deriveEarnWorkflowStep(
      input.request,
      input.accountAddress,
      "action",
    );
  } catch {
    invalid("request");
  }
  const existing = (await workflows(database)).find(
    (item) => item.workflowId === id,
  );
  if (existing) {
    if (
      existing.accountId !== input.accountId ||
      existing.accountAddress !== input.accountAddress ||
      existing.configFingerprint !== configFingerprint ||
      JSON.stringify(existing.request) !==
        JSON.stringify({
          vaultId: step.vaultId,
          variantId: step.variantId,
          action: step.action,
          stage: step.stage,
          amountBaseUnits: step.amountBaseUnits.toString(),
        })
    )
      invalid("workflow identity");
    return existing;
  }
  await pruneTerminalWorkflows(database);
  if ((await workflows(database)).length >= MAX_WORKFLOWS)
    invalid("workflow capacity");
  await database.runAsync(
    `INSERT INTO earn_workflows (workflow_id, account_id, account_address, chain_id, vault_id, variant_id, action, stage, amount_base_units, policy_version, config_fingerprint, state, created_at, updated_at)
       VALUES ($workflowId, $accountId, $accountAddress, $chainId, $vaultId, $variantId, $action, $stage, $amount, ${EARN_WORKFLOW_POLICY_VERSION}, $configFingerprint, 'active', $createdAt, $createdAt)`,
    {
      $workflowId: id,
      $accountId: input.accountId,
      $accountAddress: input.accountAddress,
      $chainId: step.chainId,
      $vaultId: step.vaultId,
      $variantId: step.variantId,
      $action: step.action,
      $stage: step.stage,
      $amount: step.amountBaseUnits.toString(),
      $configFingerprint: configFingerprint,
      $createdAt: createdAt,
    },
  );
  const persisted = (await workflows(database)).find(
    (item) => item.workflowId === id,
  );
  if (!persisted) invalid("workflow persistence");
  return persisted;
}

export async function admitEarnWorkflow(
  database: SQLiteDatabase,
  input: {
    readonly workflowId: string;
    readonly accountId: string;
    readonly accountAddress: string;
    readonly request: EarnWorkflowRequest;
    readonly configFingerprint: string;
    readonly createdAt: number;
  },
): Promise<EarnWorkflowRecord> {
  let persisted: EarnWorkflowRecord | undefined;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    persisted = await admitEarnWorkflowInTransaction(transaction, input);
  });
  if (!persisted) invalid("workflow persistence");
  return persisted;
}

/** Attaches a reviewing generic-call outbox before native review or broadcast. */
export async function attachEarnWorkflowStepInTransaction(
  database: SQLiteDatabase,
  input: {
    readonly workflowId: string;
    readonly stepIndex: number;
    readonly profile: EarnWorkflowProfile;
    readonly preflightFingerprint: string;
    readonly anchor: Readonly<{
      readonly number: string;
      readonly hash: string;
    }>;
    readonly operationId: string;
    readonly createdAt: number;
  },
): Promise<EarnWorkflowStepRecord> {
  const id = workflowId(input.workflowId);
  const operation = operationId(input.operationId);
  const createdAt = timestamp(input.createdAt);
  if (
    !Number.isSafeInteger(input.stepIndex) ||
    input.stepIndex < 0 ||
    input.stepIndex >= MAX_STEPS
  )
    invalid("step index");
  if (!["approval-reset", "approval-exact", "action"].includes(input.profile))
    invalid("profile");
  if (
    typeof input.anchor.number !== "string" ||
    !QUANTITY.test(input.anchor.number)
  )
    invalid("anchor");
  const preflight = fingerprint(input.preflightFingerprint, "preflight");
  const anchorHash = fingerprint(input.anchor.hash, "anchor");
  const workflow = (await workflows(database)).find(
    (item) => item.workflowId === id,
  );
  if (!workflow || workflow.state !== "active") invalid("workflow unavailable");
  const existing = await steps(database, id);
  const same = existing[input.stepIndex];
  if (same) {
    if (
      same.operationId !== operation ||
      same.profile !== input.profile ||
      same.preflightFingerprint !== preflight ||
      same.anchor.number !== input.anchor.number ||
      same.anchor.hash !== anchorHash
    )
      invalid("step identity");
    return same;
  }
  if (
    existing.length !== input.stepIndex ||
    existing.some((step) => step.state !== "confirmed")
  )
    invalid("sequential step");
  const operationRow = await database.getFirstAsync<TransactionOperationRow>(
    `SELECT operation_id, profile, chain_id, config_fingerprint, preflight_fingerprint, signer_id, signer_address, unsigned_transaction, state, raw_transaction, hash, created_at, updated_at
       FROM transaction_operations WHERE operation_id = $operationId`,
    { $operationId: operation },
  );
  if (!operationRow) invalid("outbox missing");
  const outbox: TransactionOperation =
    revalidateTransactionOperation(operationRow);
  if (
    outbox.profile !== EARN_WORKFLOW_TRANSACTION_PROFILE ||
    outbox.state !== "reviewing" ||
    outbox.chainId !== workflow.chainId ||
    outbox.signerAddress !== workflow.accountAddress ||
    outbox.configFingerprint !== workflow.configFingerprint ||
    outbox.preflightFingerprint !== preflight
  )
    invalid("outbox association");
  let parsedTransaction;
  let fixedStep;
  try {
    parsedTransaction = EthersTransaction.from(outbox.unsignedTransaction);
    fixedStep = deriveEarnWorkflowStep(
      workflow.request,
      workflow.accountAddress,
      input.profile,
    );
  } catch {
    invalid("fixed step");
  }
  if (
    fixedStep.chainId !== workflow.chainId ||
    parsedTransaction.to !== fixedStep.target ||
    parsedTransaction.value !== 0n ||
    parsedTransaction.data !== fixedStep.data
  ) {
    invalid("fixed step association");
  }
  await database.runAsync(
    `INSERT INTO earn_workflow_steps (workflow_id, step_index, profile, preflight_fingerprint, anchor_number, anchor_hash, operation_id, state, receipt_status, receipt_block_number, receipt_block_hash, created_at, updated_at)
       VALUES ($workflowId, $stepIndex, $profile, $preflight, $anchorNumber, $anchorHash, $operationId, 'reviewing', NULL, NULL, NULL, $createdAt, $createdAt)`,
    {
      $workflowId: id,
      $stepIndex: input.stepIndex,
      $profile: input.profile,
      $preflight: preflight,
      $anchorNumber: input.anchor.number,
      $anchorHash: anchorHash,
      $operationId: operation,
      $createdAt: createdAt,
    },
  );
  const persisted = (await steps(database, id))[input.stepIndex];
  if (!persisted) invalid("step persistence");
  return persisted;
}

export async function attachEarnWorkflowStep(
  database: SQLiteDatabase,
  input: {
    readonly workflowId: string;
    readonly stepIndex: number;
    readonly profile: EarnWorkflowProfile;
    readonly preflightFingerprint: string;
    readonly anchor: Readonly<{
      readonly number: string;
      readonly hash: string;
    }>;
    readonly operationId: string;
    readonly createdAt: number;
  },
): Promise<EarnWorkflowStepRecord> {
  let persisted: EarnWorkflowStepRecord | undefined;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    persisted = await attachEarnWorkflowStepInTransaction(transaction, input);
  });
  if (!persisted) invalid("step persistence");
  return persisted;
}

/**
 * The irreversible native boundary is preceded by one SQLite commit: workflow
 * identity, reviewing outbox row, and immutable fixed-step association.  A
 * process death can therefore leave a recoverable reviewing row, never an
 * active workflow without its exact outbox operation (or vice versa).
 */
export async function admitEarnWorkflowReviewAndStep(
  database: SQLiteDatabase,
  input: {
    readonly workflow: {
      readonly workflowId: string;
      readonly accountId: string;
      readonly accountAddress: string;
      readonly request: EarnWorkflowRequest;
      readonly configFingerprint: string;
      readonly createdAt: number;
    };
    readonly review: BeginTransactionReviewInput;
    readonly step: {
      readonly workflowId: string;
      readonly stepIndex: number;
      readonly profile: EarnWorkflowProfile;
      readonly preflightFingerprint: string;
      readonly anchor: Readonly<{
        readonly number: string;
        readonly hash: string;
      }>;
      readonly operationId: string;
      readonly createdAt: number;
    };
    /** A confirmed locked-exit receipt proof; never a quote or amount source. */
    readonly lockedExitParentWorkflowId?: string;
  },
): Promise<
  Readonly<{
    readonly workflow: EarnWorkflowRecord;
    readonly review: TransactionOperation;
    readonly step: EarnWorkflowStepRecord;
  }>
> {
  let persisted:
    | Readonly<{
        readonly workflow: EarnWorkflowRecord;
        readonly review: TransactionOperation;
        readonly step: EarnWorkflowStepRecord;
      }>
    | undefined;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const workflow = await admitEarnWorkflowInTransaction(
      transaction,
      input.workflow,
    );
    // The shared outbox can prune during this insertion. Delete only terminal
    // Earn associations first, so their RESTRICT FK never strands old outbox
    // rows; active and uncertain workflows remain durable.
    await pruneTerminalWorkflows(transaction, MAX_WORKFLOWS);
    if (input.lockedExitParentWorkflowId !== undefined) {
      const parentWorkflowId = workflowId(input.lockedExitParentWorkflowId);
      const request = workflow.request;
      if (
        request.vaultId !== "ethereum-yvusd" ||
        request.variantId !== "unlocked" ||
        request.action !== "withdraw" ||
        request.stage !== "single"
      ) {
        invalid("locked exit child request");
      }
      const handoff = (await lockedExitHandoffs(transaction)).find(
        (candidate) => candidate.parentWorkflowId === parentWorkflowId,
      );
      if (
        !handoff ||
        handoff.childWorkflowId !== null ||
        handoff.accountId !== workflow.accountId ||
        handoff.accountAddress !== workflow.accountAddress
      ) {
        invalid("locked exit handoff unavailable");
      }
      const parent = (await workflows(transaction)).find(
        (candidate) => candidate.workflowId === parentWorkflowId,
      );
      const parentSteps = await steps(transaction, parentWorkflowId);
      if (
        !parent ||
        parent.state !== "completed" ||
        parent.request.vaultId !== "ethereum-yvusd" ||
        parent.request.variantId !== "locked" ||
        parent.request.action !== "withdraw" ||
        parent.request.stage !== "locked-unlock" ||
        parentSteps.length !== 1 ||
        parentSteps[0]?.state !== "confirmed" ||
        parentSteps[0].operationId !== handoff.parentOperationId ||
        parentSteps[0].receipt?.status !== "0x1" ||
        parentSteps[0].receipt?.blockNumber !== handoff.receipt.blockNumber ||
        parentSteps[0].receipt?.blockHash !== handoff.receipt.blockHash
      ) {
        invalid("locked exit predecessor");
      }
      const boundAt = Math.max(input.workflow.createdAt, handoff.updatedAt + 1);
      const bound = await transaction.runAsync(
        `UPDATE earn_locked_exit_handoffs
            SET child_workflow_id = $childWorkflowId, updated_at = $updatedAt
          WHERE parent_workflow_id = $parentWorkflowId AND child_workflow_id IS NULL AND updated_at = $expectedUpdatedAt`,
        {
          $childWorkflowId: workflow.workflowId,
          $updatedAt: boundAt,
          $parentWorkflowId: parentWorkflowId,
          $expectedUpdatedAt: handoff.updatedAt,
        },
      );
      if (bound.changes !== 1) invalid("locked exit handoff changed");
    }
    const review = await beginTransactionReviewInTransaction(
      transaction,
      input.review,
    );
    const step = await attachEarnWorkflowStepInTransaction(
      transaction,
      input.step,
    );
    persisted = Object.freeze({ workflow, review, step });
  });
  if (!persisted) invalid("atomic admission");
  return persisted;
}

/** Mirrors only durable outbox state; it never signs, retries, or broadcasts. */
export async function reconcileEarnWorkflowOutboxState(
  database: SQLiteDatabase,
  workflowCandidate: string,
  stepIndex: number,
  updatedAt: number,
): Promise<EarnWorkflowStepRecord> {
  const id = workflowId(workflowCandidate);
  const nextTime = timestamp(updatedAt);
  let persisted: EarnWorkflowStepRecord | undefined;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const current = (await steps(transaction, id))[stepIndex];
    if (!current) invalid("unknown step");
    const operation = await transaction.getFirstAsync<TransactionOperationRow>(
      `SELECT operation_id, profile, chain_id, config_fingerprint, preflight_fingerprint, signer_id, signer_address, unsigned_transaction, state, raw_transaction, hash, created_at, updated_at FROM transaction_operations WHERE operation_id = $operationId`,
      { $operationId: current.operationId },
    );
    if (!operation) invalid("outbox missing");
    const outbox = revalidateTransactionOperation(operation);
    const mapped: EarnWorkflowStepState | undefined =
      outbox.state === "reviewing"
        ? "reviewing"
        : outbox.state === "signed"
          ? "signed"
          : outbox.state === "submitting"
            ? "submitting"
            : outbox.state === "submitted"
              ? "submitted"
              : outbox.state === "interrupted"
                ? "interrupted"
                : outbox.state === "submission-uncertain"
                  ? "uncertain"
                  : undefined;
    if (
      !mapped ||
      ["confirmed", "failed", "interrupted"].includes(current.state)
    ) {
      persisted = current;
      return;
    }
    if (mapped !== current.state)
      await transaction.runAsync(
        `UPDATE earn_workflow_steps SET state = $state, updated_at = $updatedAt WHERE workflow_id = $workflowId AND step_index = $stepIndex AND updated_at = $expectedUpdatedAt`,
        {
          $state: mapped,
          $updatedAt: Math.max(nextTime, current.updatedAt + 1),
          $workflowId: id,
          $stepIndex: stepIndex,
          $expectedUpdatedAt: current.updatedAt,
        },
      );
    if (mapped === "interrupted")
      await transaction.runAsync(
        `UPDATE earn_workflows SET state = 'cancelled', updated_at = $updatedAt WHERE workflow_id = $workflowId AND state = 'active'`,
        {
          $updatedAt: Math.max(nextTime, current.updatedAt + 1),
          $workflowId: id,
        },
      );
    persisted = (await steps(transaction, id))[stepIndex];
  });
  if (!persisted) invalid("step persistence");
  return persisted;
}

/**
 * A signed Earn row has never entered submission. On restart it cannot be
 * safely resumed by the generic Activity sender: remove the exact immutable
 * association and its still-signed outbox bytes in one transaction, then
 * terminalize the workflow. Submitted/uncertain rows are intentionally not
 * eligible here and remain receipt-recoverable.
 */
export async function cancelSignedEarnWorkflowStepOnRestart(
  database: SQLiteDatabase,
  workflowCandidate: string,
  stepIndex: number,
  updatedCandidate: number,
): Promise<boolean> {
  const id = workflowId(workflowCandidate);
  const updatedAt = timestamp(updatedCandidate);
  let cancelled = false;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const current = (await steps(transaction, id))[stepIndex];
    if (!current || current.state !== "signed") return;
    const workflow = (await workflows(transaction)).find(
      (item) => item.workflowId === id,
    );
    if (!workflow || workflow.state !== "active") return;
    const operation = await transaction.getFirstAsync<TransactionOperationRow>(
      `SELECT operation_id, profile, chain_id, config_fingerprint, preflight_fingerprint, signer_id, signer_address, unsigned_transaction, state, raw_transaction, hash, created_at, updated_at FROM transaction_operations WHERE operation_id = $operationId`,
      { $operationId: current.operationId },
    );
    if (!operation) invalid("outbox missing");
    const outbox = revalidateTransactionOperation(operation);
    if (
      outbox.profile !== EARN_WORKFLOW_TRANSACTION_PROFILE ||
      outbox.state !== "signed" ||
      outbox.rawTransaction === null ||
      outbox.hash === null
    )
      invalid("signed outbox association");
    const removedStep = await transaction.runAsync(
      `DELETE FROM earn_workflow_steps WHERE workflow_id = $workflowId AND step_index = $stepIndex AND operation_id = $operationId AND state = 'signed' AND updated_at = $expectedUpdatedAt`,
      {
        $workflowId: id,
        $stepIndex: stepIndex,
        $operationId: current.operationId,
        $expectedUpdatedAt: current.updatedAt,
      },
    );
    if (removedStep.changes !== 1) invalid("signed step changed");
    const removedOperation = await transaction.runAsync(
      `DELETE FROM transaction_operations WHERE operation_id = $operationId AND profile = $profile AND state = 'signed' AND raw_transaction = $raw AND hash = $hash AND updated_at = $updatedAt`,
      {
        $operationId: current.operationId,
        $profile: EARN_WORKFLOW_TRANSACTION_PROFILE,
        $raw: outbox.rawTransaction,
        $hash: outbox.hash,
        $updatedAt: outbox.updatedAt,
      },
    );
    if (removedOperation.changes !== 1) invalid("signed outbox changed");
    const workflowResult = await transaction.runAsync(
      `UPDATE earn_workflows SET state = 'cancelled', updated_at = $updatedAt WHERE workflow_id = $workflowId AND state = 'active'`,
      {
        $workflowId: id,
        $updatedAt: Math.max(updatedAt, workflow.updatedAt + 1),
      },
    );
    if (workflowResult.changes !== 1) invalid("signed workflow changed");
    cancelled = true;
  });
  return cancelled;
}

/** Receipt settlement is only for the already-associated signed hash. */
export async function settleEarnWorkflowStep(
  database: SQLiteDatabase,
  input: {
    readonly workflowId: string;
    readonly stepIndex: number;
    readonly status: "0x0" | "0x1";
    readonly blockNumber: string;
    readonly blockHash: string;
    readonly transactionHash: string;
    readonly updatedAt: number;
  },
): Promise<EarnWorkflowStepRecord> {
  const id = workflowId(input.workflowId);
  if (!Number.isSafeInteger(input.stepIndex) || input.stepIndex < 0)
    invalid("step index");
  if (input.status !== "0x0" && input.status !== "0x1")
    invalid("receipt status");
  if (
    typeof input.blockNumber !== "string" ||
    !QUANTITY.test(input.blockNumber)
  )
    invalid("receipt block");
  const blockHash = fingerprint(input.blockHash, "receipt block");
  const hash = fingerprint(input.transactionHash, "receipt transaction");
  const updatedAt = timestamp(input.updatedAt);
  let persisted: EarnWorkflowStepRecord | undefined;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const current = (await steps(transaction, id))[input.stepIndex];
    if (!current || !["submitted", "uncertain"].includes(current.state))
      invalid("step not settleable");
    const operation = await transaction.getFirstAsync<TransactionOperationRow>(
      `SELECT operation_id, profile, chain_id, config_fingerprint, preflight_fingerprint, signer_id, signer_address, unsigned_transaction, state, raw_transaction, hash, created_at, updated_at FROM transaction_operations WHERE operation_id = $operationId`,
      { $operationId: current.operationId },
    );
    const outbox = operation ? revalidateTransactionOperation(operation) : null;
    if (!outbox || outbox.hash !== hash) invalid("receipt association");
    const state = input.status === "0x1" ? "confirmed" : "failed";
    const next = Math.max(updatedAt, current.updatedAt + 1);
    await transaction.runAsync(
      `UPDATE earn_workflow_steps SET state = $state, receipt_status = $status, receipt_block_number = $number, receipt_block_hash = $hash, updated_at = $updatedAt WHERE workflow_id = $workflowId AND step_index = $stepIndex AND updated_at = $expectedUpdatedAt`,
      {
        $state: state,
        $status: input.status,
        $number: input.blockNumber,
        $hash: blockHash,
        $updatedAt: next,
        $workflowId: id,
        $stepIndex: input.stepIndex,
        $expectedUpdatedAt: current.updatedAt,
      },
    );
    if (state === "failed")
      await transaction.runAsync(
        `UPDATE earn_workflows SET state = 'failed', updated_at = $updatedAt WHERE workflow_id = $workflowId AND state = 'active'`,
        { $updatedAt: next, $workflowId: id },
      );
    else if (current.profile === "action")
      await transaction.runAsync(
        `UPDATE earn_workflows SET state = 'completed', updated_at = $updatedAt WHERE workflow_id = $workflowId AND state = 'active'`,
        { $updatedAt: next, $workflowId: id },
      );
    const workflow = (await workflows(transaction)).find(
      (candidate) => candidate.workflowId === id,
    );
    if (
      state === "confirmed" &&
      current.profile === "action" &&
      workflow?.request.vaultId === "ethereum-yvusd" &&
      workflow.request.variantId === "locked" &&
      workflow.request.action === "withdraw" &&
      workflow.request.stage === "locked-unlock" &&
      outbox.hash === hash
    ) {
      const handoffs = await lockedExitHandoffs(transaction);
      const existing = handoffs.find(
        (candidate) => candidate.parentWorkflowId === id,
      );
      if (existing) invalid("locked exit handoff already exists");
      if (handoffs.length >= MAX_WORKFLOWS)
        invalid("locked exit handoff capacity");
      await transaction.runAsync(
        `INSERT INTO earn_locked_exit_handoffs (
           parent_workflow_id, parent_operation_id, account_id, account_address, vault_id,
           receipt_transaction_hash, receipt_block_number, receipt_block_hash, child_workflow_id,
           created_at, updated_at
         ) VALUES (
           $parentWorkflowId, $parentOperationId, $accountId, $accountAddress, 'ethereum-yvusd',
           $transactionHash, $blockNumber, $blockHash, NULL, $createdAt, $updatedAt
         )`,
        {
          $parentWorkflowId: id,
          $parentOperationId: current.operationId,
          $accountId: workflow.accountId,
          $accountAddress: workflow.accountAddress,
          $transactionHash: hash,
          $blockNumber: input.blockNumber,
          $blockHash: blockHash,
          $createdAt: next,
          $updatedAt: next,
        },
      );
    }
    persisted = (await steps(transaction, id))[input.stepIndex];
  });
  if (!persisted) invalid("receipt settlement");
  return persisted;
}

export async function listEarnWorkflowReconciliationCandidates(
  database: SQLiteDatabase,
) {
  const result: readonly (EarnWorkflowStepRecord &
    Readonly<{
      readonly transactionHash: `0x${string}`;
      readonly configFingerprint: `0x${string}`;
      readonly chainId: EarnWorkflowChainId;
    }>)[] = await (async () => {
    const rows = await database.getAllAsync<
      StepRow & {
        readonly hash: unknown;
        readonly config_fingerprint: unknown;
        readonly chain_id: unknown;
      }
    >(
      `SELECT step.workflow_id, step.step_index, step.profile, step.preflight_fingerprint, step.anchor_number, step.anchor_hash, step.operation_id, step.state, step.receipt_status, step.receipt_block_number, step.receipt_block_hash, step.created_at, step.updated_at, operation.hash, workflow.config_fingerprint, workflow.chain_id
       FROM earn_workflow_steps AS step JOIN transaction_operations AS operation ON operation.operation_id = step.operation_id
       JOIN earn_workflows AS workflow ON workflow.workflow_id = step.workflow_id
       WHERE step.state IN ('submitted', 'uncertain') AND operation.hash IS NOT NULL ORDER BY step.workflow_id ASC, step.step_index ASC LIMIT ${MAX_WORKFLOWS}`,
    );
    return Object.freeze(
      rows.map((row) =>
        Object.freeze({
          ...stepFrom(row),
          transactionHash: fingerprint(row.hash, "recovery hash"),
          configFingerprint: fingerprint(
            row.config_fingerprint,
            "recovery configuration",
          ),
          chainId: (() => {
            if (!isEarnWorkflowChainId(row.chain_id)) invalid("recovery chain");
            return row.chain_id;
          })(),
        }),
      ),
    );
  })();
  return result;
}

/** Every nonreceipt-terminal association is reconciled after process restart. */
export async function listEarnWorkflowPendingSteps(
  database: SQLiteDatabase,
): Promise<
  readonly Pick<EarnWorkflowStepRecord, "workflowId" | "stepIndex" | "state">[]
> {
  const rows = await database.getAllAsync<{
    readonly workflow_id: unknown;
    readonly step_index: unknown;
    readonly state: unknown;
  }>(
    `SELECT workflow_id, step_index, state FROM earn_workflow_steps
     WHERE state NOT IN ('confirmed', 'failed', 'interrupted')
     ORDER BY workflow_id ASC, step_index ASC LIMIT ${MAX_WORKFLOWS * MAX_STEPS}`,
  );
  return Object.freeze(
    rows.map((row) =>
      Object.freeze({
        workflowId: workflowId(row.workflow_id),
        stepIndex: (() => {
          if (
            !Number.isSafeInteger(row.step_index) ||
            (row.step_index as number) < 0 ||
            (row.step_index as number) >= MAX_STEPS
          )
            invalid("pending step");
          return row.step_index as number;
        })(),
        state: (() => {
          if (
            ![
              "reviewing",
              "signed",
              "submitting",
              "submitted",
              "uncertain",
            ].includes(String(row.state))
          )
            invalid("pending state");
          return row.state as EarnWorkflowStepState;
        })(),
      }),
    ),
  );
}
