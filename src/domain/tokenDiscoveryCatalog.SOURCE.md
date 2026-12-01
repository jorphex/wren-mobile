# Offline token search candidates

The [generated JSON](tokenDiscoveryCatalog.generated.json) contains 7,620 token names,
symbols, and addresses for Ethereum, Optimism, Polygon, Arbitrum, and Base. **Add token**
uses it for explicit search, and **Find held tokens** uses it for user-initiated balance
checks. When you select a candidate for admission, Wren reads fresh contract metadata from
the configured RPC and requires a separate review. The list supplies no decimals, signing
metadata, background scan jobs, or native catalog trust. Tokens with the same symbol appear
as separate results with full addresses.

## Source and licenses

The input comes from Wren Desktop commit `2bc9212edc5692b3f779abbac717d61349cb3eca`,
at `main/externalData/inventory/default-tokens.json` with SHA-256
`f5bf4ff0b51d6b3b9d176a473f1611bcf7f704e10e95d51c0a1cddebe91839df`.
The generator keeps Desktop's original entries and exclusions before filtering by chain.
It omits unsafe labels, native and zero sentinels, decimals, artwork, and extensions.

The Desktop snapshot combines three sources.

- Desktop's existing catalog under GPL-3.0.
- Uniswap default list 22.34.0 from 2026-11-06 under GPL-3.0. Its original SHA-256 is
  `7353bb7a76a86f95a9f2ce874168e8c6557d5dc8e6da90157112747cbb4b4627`.
- SmolDapp Tokenlistooor at `7b90414375de48d6d02b6e427d49913ae17cec6d` under MIT.

The generated JSON carries the complete SmolDapp copyright and license notice into the
app bundle. [Wren's GPL license](../../LICENSE) also applies.

## Regenerate and verify

From the repository root, run `node scripts/generate-token-discovery.mjs --source /path/to/wren`
with a local Desktop checkout. The generator reads the exact Git object without fetching
or changing that checkout.

Run `node scripts/generate-token-discovery.mjs --check` to verify the pinned normalized
digest, source identity, and bundled MIT notice. This offline check is part of `npm run verify`.
To count the candidates, run
`node -p 'require("./src/domain/tokenDiscoveryCatalog.generated.json").tokens.length'`.
