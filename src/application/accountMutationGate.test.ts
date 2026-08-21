import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { withAccountMutationGate } from "./accountMutationGate";

function deferred() {
  let resolve: (() => void) | undefined;
  const promise = new Promise<void>((complete) => {
    resolve = complete;
  });
  return Object.freeze({
    promise,
    resolve: () => resolve?.(),
  });
}

describe("account mutation gate", () => {
  test("serializes independent mutations while allowing a nested lease", async () => {
    const firstEntered = deferred();
    const releaseFirst = deferred();
    const events: string[] = [];

    const first = withAccountMutationGate(async (lease) => {
      events.push("first");
      firstEntered.resolve();
      await withAccountMutationGate(async (nestedLease) => {
        assert.equal(nestedLease, lease);
        events.push("nested");
      }, lease);
      await releaseFirst.promise;
      events.push("first-complete");
    });
    await firstEntered.promise;
    const second = withAccountMutationGate(async () => {
      events.push("second");
    });

    await Promise.resolve();
    assert.deepEqual(events, ["first", "nested"]);
    releaseFirst.resolve();
    await Promise.all([first, second]);
    assert.deepEqual(events, ["first", "nested", "first-complete", "second"]);
  });

  test("releases the queue after cancellation or failure", async () => {
    await assert.rejects(
      withAccountMutationGate(async () => {
        throw new Error("cancelled");
      }),
      /cancelled/u,
    );

    let ran = false;
    await withAccountMutationGate(async () => {
      ran = true;
    });
    assert.equal(ran, true);
  });

  test("rejects a lease after its outer mutation settles", async () => {
    let lease: Parameters<typeof withAccountMutationGate>[1];
    await withAccountMutationGate(async (activeLease) => {
      lease = activeLease;
    });

    await assert.rejects(
      withAccountMutationGate(async () => undefined, lease),
      /no longer active/u,
    );
  });
});
