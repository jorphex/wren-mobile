import assert from "node:assert/strict";
import test from "node:test";

import { nativeSecretFlowFailureMessage } from "./nativeSecretFlowPresentation";

test("secure wallet failures have coarse actionable copy", () => {
  assert.match(
    nativeSecretFlowFailureMessage({
      code: "E_SECRET_FLOW_DEVICE_LOCK_REQUIRED",
    }),
    /secure screen lock/u,
  );
  assert.match(
    nativeSecretFlowFailureMessage({ code: "E_SECRET_FLOW_BUSY" }),
    /Another protected wallet action/u,
  );
  assert.match(
    nativeSecretFlowFailureMessage({ code: "E_SECRET_FLOW_INTERRUPTED" }),
    /cancelled/u,
  );
  assert.match(
    nativeSecretFlowFailureMessage(new Error("secret detail")),
    /couldn’t complete/u,
  );
});
