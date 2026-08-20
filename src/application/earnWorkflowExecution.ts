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

/**
 * Rejects before reading any candidate. In particular, this entry point must
 * not parse a request, open RPC, read SQLite, create an outbox row, invoke a
 * native module, sign, or broadcast while the literal gate is false.
 */
export async function executeProductionEarnWorkflowStep(
  _database: unknown,
  _rpc: unknown,
  _native: unknown,
  _outbox: unknown,
  _request: unknown,
  _evidence: unknown,
): Promise<never> {
  if (EARN_WORKFLOW_EXECUTION_ENABLED !== true) {
    throw new EarnWorkflowExecutionError("unavailable");
  }
  throw new EarnWorkflowExecutionError("unavailable");
}
