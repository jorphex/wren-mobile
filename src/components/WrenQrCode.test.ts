import assert from "node:assert/strict";
import test from "node:test";

import { createQrMatrix, qrDisplaySizeForPixelRatio } from "./qrCode";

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
