import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { OnboardingSettlement } from "./onboardingSettlement";

describe("onboarding settlement", () => {
  test("does not complete onboarding when admission is cancelled", async () => {
    let completions = 0;
    const settlement = new OnboardingSettlement(async () => {
      completions += 1;
    });

    assert.equal(await settlement.begin(async () => false), "cancelled");
    assert.equal(completions, 0);
    assert.equal(settlement.pendingCompletion, false);
  });

  test("retries completion without repeating an admitted native flow", async () => {
    let admissions = 0;
    let completions = 0;
    const settlement = new OnboardingSettlement(async () => {
      completions += 1;
      if (completions === 1) throw new Error("temporary SQLite failure");
    });

    assert.equal(
      await settlement.begin(async () => {
        admissions += 1;
        return true;
      }),
      "pending-completion",
    );
    assert.equal(settlement.pendingCompletion, true);
    assert.equal(
      await settlement.begin(async () => {
        admissions += 1;
        return true;
      }),
      "completed",
    );
    assert.equal(admissions, 1);
    assert.equal(completions, 2);
    assert.equal(settlement.pendingCompletion, false);
  });

  test("does not complete when Watch admission fails", async () => {
    let completions = 0;
    const settlement = new OnboardingSettlement(async () => {
      completions += 1;
    });

    await assert.rejects(() =>
      settlement.begin(async () => {
        throw new Error("watch address could not be saved");
      }),
    );
    assert.equal(completions, 0);
    assert.equal(settlement.pendingCompletion, false);
  });

  test("resumes durable admission after process restart without another create", async () => {
    let admissions = 0;
    let completions = 0;
    const settlement = new OnboardingSettlement(async () => {
      completions += 1;
    });
    settlement.resumePendingAdmission();

    assert.equal(
      await settlement.begin(async () => {
        admissions += 1;
        return true;
      }),
      "completed",
    );
    assert.equal(admissions, 0);
    assert.equal(completions, 1);
  });

  test("runs recovery before completing an already pending public admission", async () => {
    let recoveries = 0;
    let completions = 0;
    const settlement = new OnboardingSettlement(async () => {
      completions += 1;
    });
    settlement.resumePendingAdmission();

    assert.equal(
      await settlement.recoverBeforeCompletion(async () => {
        recoveries += 1;
        return true;
      }),
      "completed",
    );
    assert.equal(recoveries, 1);
    assert.equal(completions, 1);
  });

  test("does not complete or erase a pending admission when recovery is cancelled", async () => {
    let completions = 0;
    const settlement = new OnboardingSettlement(async () => {
      completions += 1;
    });
    settlement.resumePendingAdmission();

    assert.equal(
      await settlement.recoverBeforeCompletion(async () => false),
      "cancelled",
    );
    assert.equal(completions, 0);
    assert.equal(settlement.pendingCompletion, true);
  });
});
