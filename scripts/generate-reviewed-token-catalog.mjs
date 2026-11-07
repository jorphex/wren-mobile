#!/usr/bin/env node
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { format } from "prettier";

const SOURCE_COMMIT = "e63761b2f72f8964e6b9e075f3e3a52ef05b49db";
const SOURCE_LICENSE = "GPL-3.0-or-later";
const NORMALIZATION = "selected source fields only; logoURI/extensions omitted";

// This is an intentionally bounded reviewed subset, not a token-list ingestion API.
// Every checked-in artifact is copied from its exact source after stripping
// logoURI/extensions and every source is pinned below before generation.
const MAINNET_ADDRESSES = Object.freeze([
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
const REVIEWED_SOURCE_ARTIFACTS = Object.freeze([
  Object.freeze({
    id: "mainnet",
    chainId: "eip155:1",
    addresses: MAINNET_ADDRESSES,
    filename: "mainnet.e63761b2.normalized.json",
    sha256: "9bb12049766577a7b39d426cb1afdc1886c6f7c6528245d2a15a08f0c741a4ec",
  }),
  Object.freeze({
    id: "optimism",
    chainId: "eip155:10",
    addresses: Object.freeze([
      "0x4200000000000000000000000000000000000042",
      "0x0b2c639c533813f4aa9d7837caf62653d097ff85",
      "0x7f5c764cbc14f9669b88837ca1490cca17c31607",
      "0x9560e827af36c94d2ac33a39bce1fe78631088db",
      "0x6985884c4392d348587b19cb9eaaf157f13271cd",
      "0xdc6ff44d5d932cbd77b52e5612ba0529dc6226f1",
      "0xef4461891dfb3ac8572ccf7c794664a8dd927945",
      "0x01bff41798a0bcf287b996046ca68b395dbc1071",
    ]),
    filename: "optimism.e63761b2.normalized.json",
    sha256: "8f83c6126c707eecd8b9c676721d896d1b63382a252a4d448028bee57008140a",
  }),
  Object.freeze({
    id: "arbitrum",
    chainId: "eip155:42161",
    addresses: Object.freeze([
      "0xff970a61a04b1ca14834a43f5de4533ebddb5cc8",
      "0xfc5a1a6eb076a2c7ad06ed22c90d7e710e35ad0a",
      "0x539bde0d7dbd336b79148aa742883198bbf60342",
      "0x6985884c4392d348587b19cb9eaaf157f13271cd",
      "0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf",
      "0xca5ca9083702c56b481d1eec86f1776fdbd2e594",
      "0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9",
      "0x00000000efe302beaa2b3e6e1b18d08d69a9012a",
    ]),
    filename: "arbitrum.e63761b2.normalized.json",
    sha256: "60474e1aa2d5e8dc8995f3ab9a0f05e59302f07867ba41d52a1e618c22faad5b",
  }),
  Object.freeze({
    id: "base",
    chainId: "eip155:8453",
    addresses: Object.freeze([
      "0x2ae3f1ec7f1f5012cfeab0185bfc7aa3cf0dec22",
      "0x50c5725949a6f0c72e6c4a641f24049a917db0cb",
      "0x4200000000000000000000000000000000000006",
      "0x9e1028f5f1d5ede59748ffcee5532509976840e0",
      "0x3bb4445d30ac020a84c1b5a8a2c6248ebc9779d0",
      "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
      "0x1c7a460413dd4e964f96d8dfc56e7223ce88cd85",
      "0x940181a94a35a4569e4529a3cdfb74e38fd98631",
      "0x60a3e35cc302bfa44cb288bc5a4f316fdb1adb42",
      "0xcbb7c0000ab88b473b1f5afd9ef808440eed33bf",
      "0xa88594d404727625a9437c3f886c7643872296ae",
      "0x4ed4e862860bed51a9570b96d89af5e1b0efefed",
      "0xac1bd2486aaf3b5c0fc3fd868558b082a531b2b4",
      "0xef4461891dfb3ac8572ccf7c794664a8dd927945",
      "0xc3de830ea07524a0761646a6a4e4be0e114a3c83",
      "0x0b3e328455c4059eeb9e3f84b5543f74e24e7e1b",
    ]),
    filename: "base.e63761b2.normalized.json",
    sha256: "ee11b252d8bdc662a12ceb1ab6b278e69fdfef72c9828cf342469f5229957a96",
  }),
  Object.freeze({
    id: "polygon",
    chainId: "eip155:137",
    addresses: Object.freeze([
      "0x7ceb23fd6bc0add59e62ac25578270cff1b9f619",
      "0x8f3cf7ad23cd3cadbd9735aff958023239c6a063",
      "0xc2132d05d31c914a87c6611c10748aeb04b58e8f",
      "0x2791bca1f2de4661ed88a30c99a7a9449aa84174",
      "0x53e0bca35ec356bd5dddfebbd1fc0fd03fabad39",
      "0x1bfd67037b42cf73acf2047067bd4f2c47d9bfd6",
      "0xd6df932a45c0f255f85145f286ea0b292b21c90b",
      "0x0d500b1d8e8ef31e21c99d1db9a6444d3adf1270",
      "0x3c499c542cef5e3811e1192ce70d8cc03d5c3359",
      "0x6985884c4392d348587b19cb9eaaf157f13271cd",
    ]),
    filename: "polygon.e63761b2.normalized.json",
    sha256: "433608619f8c1d85ec584b033d8a5aa7cd791379acdc760be3842f5343763f42",
  }),
]);

const sources = REVIEWED_SOURCE_ARTIFACTS.map((descriptor) =>
  Object.freeze({
    id: descriptor.id,
    commit: SOURCE_COMMIT,
    license: SOURCE_LICENSE,
    locator: `https://github.com/Uniswap/default-token-list/blob/${SOURCE_COMMIT}/src/tokens/${descriptor.id}.json`,
    sourceArtifactSha256: descriptor.sha256,
  }),
);
const selected = [];
for (const descriptor of REVIEWED_SOURCE_ARTIFACTS) {
  const artifactPath = fileURLToPath(
    new URL(`./reviewed-token-source/${descriptor.filename}`, import.meta.url),
  );
  const artifactRaw = await readFile(artifactPath);
  if (
    createHash("sha256").update(artifactRaw).digest("hex") !== descriptor.sha256
  ) {
    throw new Error("Reviewed token source artifact digest mismatch");
  }
  const artifact = JSON.parse(artifactRaw.toString("utf8"));
  const source = sources.find(({ id }) => id === descriptor.id);
  if (
    !source ||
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
    artifact.source.normalization !== NORMALIZATION ||
    !Array.isArray(artifact.tokens) ||
    artifact.tokens.length !== descriptor.addresses.length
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
      token.chainId !== descriptor.chainId ||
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
  selected.push(
    ...descriptor.addresses.map((address) => {
      const token = tokensByAddress.get(address);
      if (!token)
        throw new Error(
          `Reviewed address is absent from source artifact: ${descriptor.id}/${address}`,
        );
      return { ...token, sourceId: descriptor.id };
    }),
  );
  if (tokensByAddress.size !== descriptor.addresses.length) {
    throw new Error("Source artifact contains an unreviewed token");
  }
}
selected.sort(
  (left, right) =>
    left.chainId.localeCompare(right.chainId) ||
    left.contractAddress
      .toLowerCase()
      .localeCompare(right.contractAddress.toLowerCase()),
);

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
const typescriptOutput = await format(
  `/**\n * Generated by scripts/generate-reviewed-token-catalog.mjs; do not hand-edit.\n *\n * Source: Uniswap/default-token-list at ${SOURCE_COMMIT}. Each checked-in\n * reviewed subset deliberately omits logoURI, extensions, and every\n * runtime/network locator.\n */\n\nexport const REVIEWED_TOKEN_CATALOG_GENERATED_SOURCES = Object.freeze(${JSON.stringify(sources, null, 2)} as const);\n\nexport const REVIEWED_TOKEN_CATALOG_GENERATED_NORMALIZED_SHA256 = "${normalizedSha256}" as const;\n\nexport const REVIEWED_TOKEN_CATALOG_GENERATED_ENTRIES = Object.freeze([\n${selected.map((entry) => `  Object.freeze(${JSON.stringify(entry)}),`).join("\n")}\n] as const);\n`,
  { parser: "typescript" },
);
const kotlinString = (value) =>
  value.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("$", "\\$");
const swiftString = (value) =>
  value.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
const androidOutput = `// Generated by scripts/generate-reviewed-token-catalog.mjs; do not hand-edit.
// Catalog SHA-256: ${normalizedSha256}
package io.github.jorphex.wren.vault

import java.util.Locale

/** Native presentation labels for identities already admitted by the pinned catalog. */
internal object AndroidReviewedTokenPresentationCatalog {
  private data class Entry(val symbol: String, val decimals: Int)

  private val entries = mapOf(
${selected
  .map(
    ({ chainId, contractAddress, symbol, decimals }) =>
      `    "${chainId}/${contractAddress.toLowerCase()}" to Entry("${kotlinString(symbol)}", ${decimals}),`,
  )
  .join("\n")}
  )

  fun symbol(chainId: String, contractAddress: String, decimals: Int): String? {
    val entry = entries["$chainId/\${contractAddress.lowercase(Locale.ROOT)}"] ?: return null
    return entry.symbol.takeIf { entry.decimals == decimals }
  }

  fun amount(chainId: String, contractAddress: String, baseUnits: String): String? {
    val entry = entries["$chainId/\${contractAddress.lowercase(Locale.ROOT)}"] ?: return null
    if (!Regex("0|[1-9][0-9]{0,77}").matches(baseUnits)) return null
    val digits = baseUnits.padStart(entry.decimals + 1, '0')
    if (entry.decimals == 0) return "$digits \${entry.symbol}"
    val whole = digits.dropLast(entry.decimals)
    val fraction = digits.takeLast(entry.decimals).trimEnd('0')
    return (if (fraction.isEmpty()) whole else "$whole.$fraction") + " \${entry.symbol}"
  }
}
`;
const iosOutput = `// Generated by scripts/generate-reviewed-token-catalog.mjs; do not hand-edit.
// Catalog SHA-256: ${normalizedSha256}
import Foundation

/** Native presentation labels for identities already admitted by the pinned catalog. */
enum IOSReviewedTokenPresentationCatalog {
  private struct Entry {
    let symbol: String
    let decimals: Int
  }

  private static let entries: [String: Entry] = [
${selected
  .map(
    ({ chainId, contractAddress, symbol, decimals }) =>
      `    "${chainId}/${contractAddress.toLowerCase()}": Entry(symbol: "${swiftString(symbol)}", decimals: ${decimals}),`,
  )
  .join("\n")}
  ]

  static func symbol(chainId: String, contractAddress: String, decimals: Int) -> String? {
    guard let entry = entries["\\(chainId)/\\(contractAddress.lowercased())"], entry.decimals == decimals else {
      return nil
    }
    return entry.symbol
  }

  static func amount(chainId: String, contractAddress: String, baseUnits: String) -> String? {
    guard let entry = entries["\\(chainId)/\\(contractAddress.lowercased())"],
      baseUnits.range(of: "^(0|[1-9][0-9]{0,77})$", options: .regularExpression) != nil else { return nil }
    let digits = String(repeating: "0", count: max(0, entry.decimals + 1 - baseUnits.count)) + baseUnits
    if entry.decimals == 0 { return "\\(digits) \\(entry.symbol)" }
    let whole = String(digits.dropLast(entry.decimals))
    var fraction = String(digits.suffix(entry.decimals))
    while fraction.last == "0" { fraction.removeLast() }
    return (fraction.isEmpty ? whole : "\\(whole).\\(fraction)") + " \\(entry.symbol)"
  }
}
`;
const defaultTarget = fileURLToPath(
  new URL("../src/domain/reviewedTokenCatalog.generated.ts", import.meta.url),
);
const defaultAndroidTarget = fileURLToPath(
  new URL(
    "../modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/AndroidReviewedTokenPresentationCatalog.generated.kt",
    import.meta.url,
  ),
);
const defaultIosTarget = fileURLToPath(
  new URL(
    "../modules/wren-vault/ios/IOSReviewedTokenPresentationCatalog.generated.swift",
    import.meta.url,
  ),
);
const targetIndex = process.argv.indexOf("--target");
if (targetIndex >= 0 && !process.argv[targetIndex + 1]) {
  throw new Error("Reviewed token generator target is missing");
}
const androidTargetIndex = process.argv.indexOf("--android-target");
if (androidTargetIndex >= 0 && !process.argv[androidTargetIndex + 1]) {
  throw new Error("Reviewed token Android generator target is missing");
}
const iosTargetIndex = process.argv.indexOf("--ios-target");
if (iosTargetIndex >= 0 && !process.argv[iosTargetIndex + 1]) {
  throw new Error("Reviewed token iOS generator target is missing");
}
const target =
  targetIndex >= 0
    ? resolve(process.cwd(), process.argv[targetIndex + 1])
    : defaultTarget;
const androidTarget =
  androidTargetIndex >= 0
    ? resolve(process.cwd(), process.argv[androidTargetIndex + 1])
    : defaultAndroidTarget;
const iosTarget =
  iosTargetIndex >= 0
    ? resolve(process.cwd(), process.argv[iosTargetIndex + 1])
    : defaultIosTarget;
const typescriptOnly =
  targetIndex >= 0 && androidTargetIndex < 0 && iosTargetIndex < 0;

if (process.argv.includes("--check")) {
  const checked = await readFile(target, "utf8");
  if (checked !== typescriptOutput) {
    throw new Error("reviewed token catalog generated source is stale");
  }
  if (!typescriptOnly) {
    const [checkedAndroid, checkedIos] = await Promise.all([
      readFile(androidTarget, "utf8"),
      readFile(iosTarget, "utf8"),
    ]);
    if (checkedAndroid !== androidOutput || checkedIos !== iosOutput) {
      throw new Error("reviewed token native presentation catalog is stale");
    }
  }
} else {
  await writeFile(target, typescriptOutput);
  if (!typescriptOnly) {
    await Promise.all([
      writeFile(androidTarget, androidOutput),
      writeFile(iosTarget, iosOutput),
    ]);
  }
}
