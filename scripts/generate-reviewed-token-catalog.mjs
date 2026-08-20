#!/usr/bin/env node
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { format } from "prettier";

const source = Object.freeze({
  commit: "e63761b2f72f8964e6b9e075f3e3a52ef05b49db",
  license: "GPL-3.0-or-later",
  locator:
    "https://github.com/Uniswap/default-token-list/blob/e63761b2f72f8964e6b9e075f3e3a52ef05b49db/src/tokens/mainnet.json",
});

// This is an intentionally bounded reviewed subset, not a token-list ingestion API.
// It is copied from the exact source above after stripping logoURI/extensions.
const SOURCE_ARTIFACT_SHA256 =
  "9bb12049766577a7b39d426cb1afdc1886c6f7c6528245d2a15a08f0c741a4ec";
const REVIEWED_ADDRESSES = Object.freeze([
  "0x0bc529c00c6401aef6d220be8c6ea1667f6ad93e",
  "0x111111111117dc0aa78b770fa6a738034120c302",
  "0x1f9840a85d5af5bf1d1762f925bdaddc4201f984",
  "0x2260fac5e5542a773aa44fbcfedf7c193bc2c599",
  "0x3432b6a60d23ca0dfca7761b7ab56459d9c964d0",
  "0x514910771af9ca656af840dff83e8264ecf986ca",
  "0x5a98fcbea516cf06857215779fd812ca3bef1b32",
  "0x6982508145454ce325ddbe47a25d4ec3d2311933",
  "0x6b175474e89094c44da98b954eedeac495271d0f",
  "0x6c3ea9036406852006290770bedfcaba0e23a0e8",
  "0x7d1afa7b718fb893db30a3abc0cfc608aacfebb0",
  "0x7fc66500c84a76ad7e9c93437bfc5ac33e2ddae9",
  "0x853d955acef822db058eb8505911ed77f175b99e",
  "0x95ad61b0a150d79219dcf64e1e6cc01f0b64c4ce",
  "0x9f8f72aa9304c8b593d555f12ef6589cc3a579a2",
  "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",
  "0xba100000625a3754423978a60c9317c58a424e3d",
  "0xc00e94cb662c3520282e6f5717214004a7f26888",
  "0xc011a73ee8576fb46f5e1c5751ca3b9fe0af2a6f",
  "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2",
  "0xc18360217d8f7ab5e7c516566761ea12ce7f9d72",
  "0xc944e90c64b2c07662a292be6244bdf05cda44a7",
  "0xd33526068d116ce69f19a9ee46f0bd304f21a51f",
  "0xd533a949740bb3306d119cc777fa900ba034cd52",
  "0xdac17f958d2ee523a2206206994597c13d831ec7",
]);

const artifactPath = fileURLToPath(
  new URL(
    "./reviewed-token-source/mainnet.e63761b2.normalized.json",
    import.meta.url,
  ),
);
const artifactRaw = await readFile(artifactPath);
if (
  createHash("sha256").update(artifactRaw).digest("hex") !==
  SOURCE_ARTIFACT_SHA256
) {
  throw new Error("Reviewed token source artifact digest mismatch");
}
const artifact = JSON.parse(artifactRaw.toString("utf8"));
if (
  !artifact ||
  typeof artifact !== "object" ||
  Array.isArray(artifact) ||
  Object.keys(artifact).sort().join(",") !== "source,tokens" ||
  !artifact.source ||
  typeof artifact.source !== "object" ||
  Array.isArray(artifact.source) ||
  artifact.source.commit !== source.commit ||
  artifact.source.license !== source.license ||
  artifact.source.locator !== source.locator ||
  artifact.source.normalization !==
    "selected source fields only; logoURI/extensions omitted" ||
  !Array.isArray(artifact.tokens) ||
  artifact.tokens.length !== REVIEWED_ADDRESSES.length
) {
  throw new Error("Reviewed token source artifact provenance is invalid");
}
const tokensByAddress = new Map();
for (const token of artifact.tokens) {
  if (
    !token ||
    typeof token !== "object" ||
    Array.isArray(token) ||
    Object.keys(token).sort().join(",") !==
      "chainId,contractAddress,decimals,name,symbol" ||
    token.chainId !== "eip155:1" ||
    typeof token.contractAddress !== "string" ||
    !/^0x[0-9A-Fa-f]{40}$/u.test(token.contractAddress) ||
    typeof token.name !== "string" ||
    token.name.length === 0 ||
    typeof token.symbol !== "string" ||
    token.symbol.length === 0 ||
    !Number.isInteger(token.decimals) ||
    token.decimals < 0 ||
    token.decimals > 255
  ) {
    throw new Error("Reviewed token source artifact token is invalid");
  }
  const key = token.contractAddress.toLowerCase();
  if (tokensByAddress.has(key)) throw new Error("Duplicate source token");
  tokensByAddress.set(key, token);
}
const selected = REVIEWED_ADDRESSES.map((address) => {
  const token = tokensByAddress.get(address);
  if (!token)
    throw new Error("Reviewed address is absent from source artifact");
  return token;
}).sort(
  (left, right) =>
    left.chainId.localeCompare(right.chainId) ||
    left.contractAddress
      .toLowerCase()
      .localeCompare(right.contractAddress.toLowerCase()),
);
if (tokensByAddress.size !== selected.length) {
  throw new Error("Source artifact contains an unreviewed token");
}

if (
  selected.length > 120 ||
  new Set(selected.map(({ chainId }) => chainId)).size > 6 ||
  [...new Set(selected.map(({ chainId }) => chainId))].some(
    (chainId) =>
      selected.filter((candidate) => candidate.chainId === chainId).length > 25,
  ) ||
  selected.some(
    ({ chainId, contractAddress, name, symbol, decimals }) =>
      !/^eip155:[1-9][0-9]*$/u.test(chainId) ||
      !/^0x[0-9A-Fa-f]{40}$/u.test(contractAddress) ||
      typeof name !== "string" ||
      typeof symbol !== "string" ||
      !Number.isInteger(decimals) ||
      decimals < 0 ||
      decimals > 255,
  )
) {
  throw new Error("Reviewed token source is outside the mobile policy");
}

const normalized = JSON.stringify(selected);
const normalizedSha256 = createHash("sha256").update(normalized).digest("hex");
const output = await format(
  `/**\n * Generated by scripts/generate-reviewed-token-catalog.mjs; do not hand-edit.\n *\n * Source: Uniswap/default-token-list at ${source.commit},\n * ${source.locator}\n * License: ${source.license}. This checked-in subset deliberately omits logoURI,\n * extensions, and every runtime/network locator.\n */\n\nexport const REVIEWED_TOKEN_CATALOG_GENERATED_SOURCE = Object.freeze(${JSON.stringify({ ...source, normalizedSha256, sourceArtifactSha256: SOURCE_ARTIFACT_SHA256 }, null, 2)} as const);\n\nexport const REVIEWED_TOKEN_CATALOG_GENERATED_ENTRIES = Object.freeze([\n${selected.map((entry) => `  Object.freeze(${JSON.stringify(entry)}),`).join("\n")}\n] as const);\n`,
  { parser: "typescript" },
);
const defaultTarget = fileURLToPath(
  new URL("../src/domain/reviewedTokenCatalog.generated.ts", import.meta.url),
);
const targetIndex = process.argv.indexOf("--target");
if (targetIndex >= 0 && !process.argv[targetIndex + 1]) {
  throw new Error("Reviewed token generator target is missing");
}
const target =
  targetIndex >= 0
    ? resolve(process.cwd(), process.argv[targetIndex + 1])
    : defaultTarget;

if (process.argv.includes("--check")) {
  const checked = await readFile(target, "utf8");
  if (checked !== output) {
    throw new Error("reviewed token catalog generated source is stale");
  }
} else {
  await writeFile(target, output);
}
