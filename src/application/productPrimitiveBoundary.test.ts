import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

function sources(root: string): readonly string[] {
  return readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    const path = join(root, entry.name);
    return entry.isDirectory()
      ? sources(path)
      : entry.isFile() && path.endsWith(".tsx")
        ? [path]
        : [];
  });
}

test("app routes use one sheet and input implementation", () => {
  for (const path of [...sources("app"), ...sources("src/components")]) {
    const source = readFileSync(path, "utf8");
    if (
      path !== "src/components/WrenSheet.tsx" &&
      path !== "src/components/WrenReviewOverlay.tsx"
    ) {
      assert.doesNotMatch(source, /^\s*<Modal\b/mu, path);
    }
    if (path !== "src/components/WrenInput.tsx") {
      assert.doesNotMatch(source, /^\s*<TextInput\b/mu, path);
    }
  }
});

test("loading states and sheets expose the shared native idioms", () => {
  assert.match(
    readFileSync("src/components/WrenStateView.tsx", "utf8"),
    /kind === "loading"[\s\S]*<ActivityIndicator/u,
  );
  const sheet = readFileSync("src/components/WrenSheet.tsx", "utf8");
  assert.match(sheet, /Platform\.OS === "ios" \? "padding" : "height"/u);
  assert.match(sheet, /accessibilityViewIsModal/u);
  assert.match(sheet, /useWrenReducedMotion/u);
  const review = readFileSync("src/components/WrenReviewOverlay.tsx", "utf8");
  assert.match(review, /presentationStyle="overFullScreen"/u);
  assert.match(review, /accessibilityViewIsModal/u);
  assert.match(review, /useWrenReducedMotion/u);
});
