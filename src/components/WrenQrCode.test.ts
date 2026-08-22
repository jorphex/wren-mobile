import assert from "node:assert/strict";
import test from "node:test";

import {
  createQrMatrix,
  qrDisplaySizeForPixelRatio,
  QR_QUIET_ZONE_MODULES,
} from "./qrCode";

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

test("renders an integer physical-pixel module pitch across Android densities", () => {
  const values = [
    "0x000000000000000000000000000000000000dEaD",
    "ethereum:0x000000000000000000000000000000000000dEaD@8453?value=1500000000000000000",
  ];
  for (const value of values) {
    const moduleCount = createQrMatrix(value).size;
    for (const density of [1, 2, 2.625, 3, 3.5]) {
      const sizeDp = qrDisplaySizeForPixelRatio(moduleCount, 192, density);
      const sizePx = sizeDp * density;
      const roundedSizePx = Math.round(sizePx);
      assert.ok(Math.abs(sizePx - roundedSizePx) < 1e-9);
      assert.equal(roundedSizePx % moduleCount, 0);
      assert.ok(roundedSizePx <= Math.floor(192 * density));
    }
  }
});
