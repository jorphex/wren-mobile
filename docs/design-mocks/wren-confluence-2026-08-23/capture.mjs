import { chromium } from "playwright";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const root = path.dirname(fileURLToPath(import.meta.url));
const source = pathToFileURL(path.join(root, "mock.html")).href;
const output = path.join(root, "screenshots");
const screens = ["wallet", "earn", "control"];

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({
  viewport: { width: 430, height: 932 },
  deviceScaleFactor: 1,
});

for (const screen of screens) {
  await page.goto(`${source}?screen=${screen}`, { waitUntil: "networkidle" });
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(
      [...document.images].map((image) =>
        image.complete
          ? Promise.resolve()
          : image.decode().catch(() => undefined),
      ),
    );
  });
  await page.screenshot({
    path: path.join(output, `confluence-${screen}.png`),
  });
}

await page.setViewportSize({ width: 430 * screens.length, height: 932 });
await page.setContent(
  `<style>html,body{margin:0;background:#080b09}body{display:flex}img{display:block;width:430px;height:932px}</style>${screens
    .map(
      (screen) =>
        `<img src="${pathToFileURL(path.join(output, `confluence-${screen}.png`)).href}" alt="">`,
    )
    .join("")}`,
  { waitUntil: "load" },
);
await page.screenshot({ path: path.join(output, "confluence-overview.png") });

await browser.close();
