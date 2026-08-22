import assert from "node:assert/strict";
import test from "node:test";

import {
  createWalletConnectReviewQueue,
  projectWalletConnectAuthorityPresentation,
  type WalletConnectAuthorityPresentation,
} from "./walletConnectReviewQueue";

test("WalletConnect review presentation is FIFO and promotes only after the exact close", () => {
  const queue = createWalletConnectReviewQueue<{
    readonly reviewId: string;
  }>(3);
  const first = { reviewId: "first" };
  const second = { reviewId: "second" };
  const third = { reviewId: "third" };

  assert.equal(queue.enqueue(first), first);
  assert.equal(queue.enqueue(second), first);
  assert.equal(queue.enqueue(third), first);
  assert.equal(queue.close("not-present"), first);
  assert.equal(queue.close("second"), first);
  assert.equal(queue.close("first"), third);
  assert.equal(queue.size(), 1);
});

test("WalletConnect review presentation never overwrites a bounded pending decision", () => {
  const queue = createWalletConnectReviewQueue<{
    readonly reviewId: string;
  }>(2);
  const first = { reviewId: "first" };
  const second = { reviewId: "second" };
  const third = { reviewId: "third" };

  queue.enqueue(first);
  queue.enqueue(second);
  assert.equal(queue.enqueue(third), undefined);
  assert.equal(queue.current(), first);
  assert.deepEqual(queue.clear(), [first, second]);
  assert.equal(queue.current(), undefined);
});

test("safe and warning authority reviews share one FIFO and never expose two heads", () => {
  type Presentation = WalletConnectAuthorityPresentation<
    Readonly<{ readonly value: "safe-one" | "safe-two" }>,
    Readonly<{ readonly value: "warning" }>
  >;
  const queue = createWalletConnectReviewQueue<Presentation>(3);
  const safeOne: Presentation = {
    reviewId: "safe-one",
    presentationKind: "safe",
    presentation: { value: "safe-one" },
  };
  const warning: Presentation = {
    reviewId: "warning",
    presentationKind: "warning",
    presentation: { value: "warning" },
  };
  const safeTwo: Presentation = {
    reviewId: "safe-two",
    presentationKind: "safe",
    presentation: { value: "safe-two" },
  };

  queue.enqueue(safeOne);
  queue.enqueue(warning);
  queue.enqueue(safeTwo);
  assert.deepEqual(
    projectWalletConnectAuthorityPresentation<
      Readonly<{ readonly value: "safe-one" | "safe-two" }>,
      Readonly<{ readonly value: "warning" }>
    >(queue.current()),
    { safe: safeOne.presentation, warning: undefined },
  );
  queue.close("safe-one");
  assert.deepEqual(
    projectWalletConnectAuthorityPresentation<
      Readonly<{ readonly value: "safe-one" | "safe-two" }>,
      Readonly<{ readonly value: "warning" }>
    >(queue.current()),
    { safe: undefined, warning: warning.presentation },
  );
  queue.close("warning");
  assert.deepEqual(
    projectWalletConnectAuthorityPresentation<
      Readonly<{ readonly value: "safe-one" | "safe-two" }>,
      Readonly<{ readonly value: "warning" }>
    >(queue.current()),
    { safe: safeTwo.presentation, warning: undefined },
  );
});
