import assert from "node:assert/strict";
import test from "node:test";

import { createQrMatrix, QR_QUIET_ZONE_MODULES } from "./qrCode";

test("builds a square QR matrix with the desktop quiet-zone policy", () => {
  const matrix = createQrMatrix("0x000000000000000000000000000000000000dEaD");
  assert.ok(matrix.size > QR_QUIET_ZONE_MODULES * 2);
  assert.equal(matrix.data.length, matrix.size);
  assert.ok(matrix.data.every((row) => row.length === matrix.size));
  for (let edge = 0; edge < QR_QUIET_ZONE_MODULES; edge += 1) {
    assert.ok(matrix.data[edge]?.every((value) => value === false));
    assert.ok(
      matrix.data[matrix.size - edge - 1]?.every((value) => value === false),
    );
  }
});
