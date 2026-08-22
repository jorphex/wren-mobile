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
  for (const code of ["E_SECRET_FLOW_DUPLICATE", "E_KEYSTORE_DUPLICATE"]) {
    assert.match(nativeSecretFlowFailureMessage({ code }), /already in Wren/u);
  }
  for (const code of ["E_SECRET_FLOW_RECOVERY_REQUIRED", "recovery-required"]) {
    assert.equal(
      nativeSecretFlowFailureMessage({ code }),
      "Finish the wallet already saved on this device before adding another.",
    );
  }
  assert.equal(
    nativeSecretFlowFailureMessage({
      code: "E_SECRET_FLOW_RECONCILIATION_REQUIRED",
    }),
    "Wallet status is not ready yet. Try again.",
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
