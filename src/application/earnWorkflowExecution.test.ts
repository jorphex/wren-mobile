import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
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
    () =>
      executeProductionEarnWorkflowStep(
        trap as never,
        trap as never,
        trap as never,
        trap as never,
      ),
    (error: unknown) =>
      error instanceof EarnWorkflowExecutionError &&
      error.code === "unavailable",
  );
  assert.equal(accesses, 0);
});

test("only the reviewed qualification runtime reaches the admitted Earn seam", () => {
  const root = new URL("..", import.meta.url).pathname;
  const files = readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.(?:ts|tsx)$/u.test(entry.name))
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((file) => !file.endsWith(".test.ts"));
  const consumers = files.filter((file) =>
    readFileSync(file, "utf8").includes("executeAdmittedEarnWorkflowStep"),
  );
  assert.deepEqual(consumers.map((file) => file.replace(root, "")).sort(), [
    "application/earnWorkflowExecution.ts",
    "application/earnWorkflowExecutionCoordinator.ts",
    "application/earnWorkflowRuntime.native.ts",
  ]);
});

test("Activity never offers generic signed submission or retry for an Earn step", () => {
  const source = readFileSync(
    new URL("../components/activity/ActivityTimelineList.tsx", import.meta.url),
    "utf8",
  );
  assert.match(source, /entry\.kind !== "earn-workflow-step"/u);
  assert.match(source, /showSignedAction/u);
  assert.match(source, /showUncertainActions/u);
});
