import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { installAssetPortfolioLifecycle } from "./assetPortfolioLifecycle";

describe("asset portfolio lifecycle", () => {
  test("installs observation before sampling and withholds a raced background load", () => {
    const events: string[] = [];
    let listener: ((state: string) => void) | undefined;
    const lifecycle = installAssetPortfolioLifecycle(
      {
        readCurrentState: () => "active",
        subscribe: (nextListener) => {
          events.push("subscribed");
          listener = nextListener;
          nextListener("background");
          return () => events.push("removed");
        },
      },
      {
        onActive: () => events.push("load"),
        onInactive: () => events.push("cancel"),
      },
    );

    events.push("before-sample");
    lifecycle.sample();
    listener?.("active");
    lifecycle.remove();
    listener?.("background");

    assert.deepEqual(events, [
      "subscribed",
      "before-sample",
      "cancel",
      "load",
      "removed",
    ]);
  });

  test("coalesces install-time transitions to the latest state", () => {
    let active = 0;
    let inactive = 0;
    const lifecycle = installAssetPortfolioLifecycle(
      {
        readCurrentState: () => "background",
        subscribe: (listener) => {
          listener("background");
          listener("active");
          return () => undefined;
        },
      },
      {
        onActive: () => {
          active += 1;
        },
        onInactive: () => {
          inactive += 1;
        },
      },
    );

    lifecycle.sample();
    lifecycle.sample();

    assert.equal(active, 1);
    assert.equal(inactive, 0);
  });
});
