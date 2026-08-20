import assert from "node:assert/strict";
import test from "node:test";

import {
  EARN_WORKFLOW_EXECUTION_ENABLED,
  EarnWorkflowExecutionError,
  executeProductionEarnWorkflowStep,
} from "./earnWorkflowExecution";

test("Earn production gate rejects before parsing or touching any dependency", async () => {
  assert.equal(EARN_WORKFLOW_EXECUTION_ENABLED, false);
  let accesses = 0;
  const trap = new Proxy(
    {},
    {
      get() {
        accesses += 1;
        throw new Error("dependency was accessed");
      },
      ownKeys() {
        accesses += 1;
        throw new Error("dependency was enumerated");
      },
    },
  );
  await assert.rejects(
    () => executeProductionEarnWorkflowStep(trap, trap, trap, trap, trap, trap),
    (error: unknown) =>
      error instanceof EarnWorkflowExecutionError &&
      error.code === "unavailable",
  );
  assert.equal(accesses, 0);
});
