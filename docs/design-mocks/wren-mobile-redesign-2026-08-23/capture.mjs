import { chromium } from "playwright";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const root = path.dirname(fileURLToPath(import.meta.url));
const pageUrl = pathToFileURL(path.join(root, "mock.html")).href;
const output = path.join(root, "screenshots");
const directions = [
  [1, "quiet-ledger"],
  [2, "garden-window"],
  [3, "joined-workbench"],
];
const screens = ["wallet", "control", "earn"];

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({
  viewport: { width: 430, height: 932 },
  deviceScaleFactor: 2,
});

for (const [variant, direction] of directions) {
  for (const screen of screens) {
    await page.goto(`${pageUrl}?variant=${variant}&screen=${screen}`, {
      waitUntil: "networkidle",
    });
    await page.screenshot({
      path: path.join(output, `${direction}-${screen}.png`),
    });
  }
}

await browser.close();
