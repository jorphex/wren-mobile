import assert from "node:assert/strict";
import test from "node:test";

import { addressQrRejectionCopy } from "./addressScanCopy";

test("recipient QR copy distinguishes address, payment, and unsupported failures", () => {
  assert.match(
    addressQrRejectionCopy("malformed-address"),
    /usable wallet address/u,
  );
  assert.match(addressQrRejectionCopy("payment-request"), /Payment URIs/u);
  assert.match(
    addressQrRejectionCopy("unsupported"),
    /not a recipient address/u,
  );
  assert.match(addressQrRejectionCopy("malformed-chain"), /network/u);
});
