import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { format } from "prettier";

const COMMIT = "2bc9212edc5692b3f779abbac717d61349cb3eca";
const SOURCE_SHA256 =
  "f5bf4ff0b51d6b3b9d176a473f1611bcf7f704e10e95d51c0a1cddebe91839df";
const NORMALIZED_SHA256 =
  "9e2a29f7d8bb07db3977aa41cfe41eafe75a44794848e727392085ab69206e3b";
const NOTICE_SHA256 =
  "5f171473e3cc545648b95dd5058b27a2386a125527738c4114657e006e4f15b1";
const CHAINS = new Set([1, 10, 137, 42161, 8453]);
const OUTPUT = new URL(
  "../src/domain/tokenDiscoveryCatalog.generated.json",
  import.meta.url,
);
const hash = (value) => createHash("sha256").update(value).digest("hex");
const safeLabel = (value, max) =>
  typeof value === "string" &&
  value.trim().length > 0 &&
  value.length <= max &&
  !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value);
const args = process.argv.slice(2);
if (args.length === 1 && args[0] === "--check") {
  const data = JSON.parse(await readFile(OUTPUT, "utf8"));
  if (
    data.sourceCommit !== COMMIT ||
    data.sourceSha256 !== SOURCE_SHA256 ||
    hash(JSON.stringify(data.tokens)) !== NORMALIZED_SHA256 ||
    typeof data.licenseNotice !== "string" ||
    hash(data.licenseNotice) !== NOTICE_SHA256
  )
    throw new Error(
      "Token discovery snapshot or provenance changed. Regenerate from the pinned source.",
    );
} else if (args.length === 2 && args[0] === "--source") {
  // Read an exact Git object. Never fetch or modify the source repository.
  const raw = execFileSync(
    "git",
    [
      "-C",
      args[1],
      "show",
      `${COMMIT}:main/externalData/inventory/default-tokens.json`,
    ],
    { maxBuffer: 8 * 1024 * 1024 },
  );
  if (hash(raw) !== SOURCE_SHA256)
    throw new Error("Desktop token source digest mismatch");
  const source = JSON.parse(raw.toString("utf8"));
  const licenseNotice = execFileSync(
    "git",
    [
      "-C",
      args[1],
      "show",
      `${COMMIT}:main/externalData/inventory/token-list.LICENSE.txt`,
    ],
    { encoding: "utf8" },
  );
  const excluded = new Set(
    source.tokens
      .filter((t) => t.extensions?.omit)
      .map((t) => `${t.chainId}/${t.address.toLowerCase()}`),
  );
  const identities = new Set();
  const tokens = source.tokens
    .flatMap((t) => {
      const address =
        typeof t.address === "string" ? t.address.toLowerCase() : "";
      const id = `${t.chainId}/${address}`;
      if (
        !CHAINS.has(t.chainId) ||
        excluded.has(id) ||
        !/^0x[0-9a-f]{40}$/u.test(address) ||
        /^0x(?:0{40}|e{40})$/u.test(address) ||
        !safeLabel(t.name, 128) ||
        !safeLabel(t.symbol, 32)
      )
        return [];
      if (identities.has(id)) throw new Error("Duplicate discovery identity");
      identities.add(id);
      // Deliberately omit decimals, artwork and extensions. These are candidates,
      // never token definitions, native review metadata, or scan instructions.
      return [
        [
          t.chainId,
          address,
          t.name.normalize("NFC").trim(),
          t.symbol.normalize("NFC").trim(),
        ],
      ];
    })
    .sort((a, b) => a[0] - b[0] || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
  const text = JSON.stringify({
    sourceCommit: COMMIT,
    sourceSha256: SOURCE_SHA256,
    attribution:
      "Wren Desktop and Uniswap: GPL-3.0. SmolDapp Tokenlistooor: MIT.",
    licenseNotice,
    tokens,
  });
  await writeFile(
    OUTPUT,
    await format(text, { parser: "json", filepath: fileURLToPath(OUTPUT) }),
  );
  process.stdout.write(
    `${tokens.length} candidates; normalized SHA256 ${hash(JSON.stringify(tokens))}\n`,
  );
} else
  throw new Error(
    "Usage: node scripts/generate-token-discovery.mjs --check | --source /path/to/wren",
  );
