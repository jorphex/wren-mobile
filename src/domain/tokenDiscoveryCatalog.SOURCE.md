# Offline token search candidates

The generated JSON contains 7,620 name/symbol/address candidates for Ethereum, Optimism,
Polygon, Arbitrum and Base. It is used only for explicit Add token search. Selecting a
candidate reads fresh contract metadata through the configured RPC and requires the
existing explicit admission review. It supplies no decimals, signing metadata, scan jobs,
or native catalog trust. Duplicate symbols remain separate full-address results.

Source: Wren Desktop commit `2bc9212edc5692b3f779abbac717d61349cb3eca`,
`main/externalData/inventory/default-tokens.json`, SHA256
`f5bf4ff0b51d6b3b9d176a473f1611bcf7f704e10e95d51c0a1cddebe91839df`.
Desktop's original entries and exclusions are retained before selecting these five chains.
Unsafe labels, native/zero sentinels, decimals, artwork and extensions are omitted.

The Desktop snapshot combines its existing GPL-3.0 catalog, Uniswap default list22.34.0
(2026-11-06; GPL-3.0; original SHA256
`7353bb7a76a86f95a9f2ce874168e8c6557d5dc8e6da90157112747cbb4b4627`)
and SmolDapp Tokenlistooor at `7b90414375de48d6d02b6e427d49913ae17cec6d` (MIT).
The complete SmolDapp copyright/license notice is embedded in the generated JSON so it
travels with the app bundle. Wren's GPL license also applies.

Regenerate from a local Desktop checkout with
`node scripts/generate-token-discovery.mjs --source /path/to/wren`.
The generator reads the exact Git object without fetching or changing that repository.
`--check` verifies the pinned normalized digest, source identity and bundled MIT notice
without access to Desktop or a network. The check is part of serialized verification.
