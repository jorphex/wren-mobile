import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";

test("expired native Max cannot be promoted through an old review request", async () => {
  const source = await readFile(
    fileURLToPath(new URL("../../../app/send/index.tsx", import.meta.url)),
    "utf8",
  );
  const expiryEffect = source.slice(
    source.indexOf("if (!maxQuote) return;"),
    source.indexOf(
      "useEffect(() => {",
      source.indexOf("if (!maxQuote) return;") + 1,
    ),
  );
  for (const required of [
    "cancelRequests();",
    'setStage("new");',
    "setReviewRequest(undefined);",
    "setReview(undefined);",
    "setPreflight(undefined);",
    'text: "Max quote expired. Calculate Max again."',
  ]) {
    assert.match(
      expiryEffect,
      new RegExp(required.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
    );
  }
});
