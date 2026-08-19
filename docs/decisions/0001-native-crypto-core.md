# ADR 0001: Narrow source-built Rust cryptographic core

## Decision

Wren Mobile will use a small Rust library for BIP-39 recovery material, BIP-32 Ethereum derivation,
Keccak-256 addressing, and recoverable secp256k1 ECDSA. The initial direct dependencies are
exact-pinned RustCrypto/rust-bitcoin crates. Cargo's lockfile is committed, unsafe code is forbidden
in Wren's core, and native artifacts must be built from source in the release pipeline.

Swift and Kotlin remain responsible for native-owned secret input/recovery views, lifecycle policy,
and device-bound storage. React Native receives public addresses, status, and signatures only.

## Why

- Wren is EVM-only; a core supporting more than 130 unrelated chains creates unnecessary signing
  surface and binary weight.
- One Rust implementation gives iOS and Android identical derivation and signature behavior.
- `bip39` supports zeroization, `bip32` derives through pure-Rust `k256`, and RustCrypto `k256`
  provides Ethereum-compatible recoverable ECDSA.
- Source builds and a lockfile avoid authenticated binary registries and make provenance checks
  possible in CI.

## Rejected alternative

Trust Wallet Core is mature, audited, Apache-2.0, mobile-focused, and remains the fallback if the
narrow core cannot meet device qualification. It was not selected initially because its supported
surface is much broader than Wren's and its Android release artifacts are distributed through
authenticated GitHub Packages.

## Admission gates

- Known-answer tests must cover mnemonic parsing, derivation, address generation, low-S recoverable
  signatures, invalid material, and both supported mobile architectures.
- Secret-bearing types must zeroize on drop; native wrappers must clear transient platform buffers.
- No FFI function may accept or return a mnemonic/private key through JavaScript.
- Dependency licenses, advisories, checksums, and the final iOS/Android artifacts must be recorded
  and reproducible before signing is enabled.

Cargo's lockfile also records `bip32`'s inactive optional C-backed `secp256k1-ffi` dependency.
`cargo tree --workspace --target all` confirms that it is absent from every active build graph; the
selected `secp256k1` feature is `bip32`'s pure-Rust `k256` backend.

Sources: [RustCrypto k256](https://github.com/RustCrypto/elliptic-curves/tree/master/k256),
[rust-bitcoin bip39](https://github.com/rust-bitcoin/rust-bip39),
[RustCrypto bip32](https://github.com/iqlusioninc/crates/tree/main/bip32), and
[Trust Wallet Core integration](https://developer.trustwallet.com/developer/wallet-core/integration-guide).
