# ADR 0001: Narrow source-built Rust cryptographic core

## Status

Accepted.

Release signing remains subject to the gates below.

See [build gates](../QUALIFICATION.md#physical-device-qualification).

## Decision

Use a small Rust core for BIP-39 recovery material, BIP-32 Ethereum derivation, Keccak-256
addressing, and recoverable secp256k1 ECDSA. Pin the initial direct RustCrypto and rust-bitcoin dependencies to exact versions.
Commit Cargo's lockfile. Forbid `unsafe` code in Wren's core. Build release artifacts
from source.

Swift and Kotlin own secret screens, lifecycle policy, and device-bound storage. React Native
receives only public addresses, status, and signatures.

## Consequences

- Keep the signing surface and binary small by supporting only the EVM.
- Use the same Rust derivation and signature behavior on iOS and Android.
- Use `bip39` zeroization, `bip32` with pure-Rust `k256`, and Ethereum-compatible recoverable
  ECDSA from `k256`.
- Source builds and the lockfile avoid authenticated binary registries and support CI
  provenance checks.

The lockfile records `bip32`'s inactive optional C-backed `secp256k1-ffi`. The command
`cargo tree --workspace --target all` confirms that no active target uses it. The selected
`secp256k1` feature uses the pure-Rust `k256` backend.

### Rejected alternative

Trust Wallet Core is mature, audited, Apache-2.0, and mobile-focused. It supports more than 130
chains. Its Android artifacts use authenticated GitHub Packages. Keep it as a fallback if the
narrow core cannot meet device qualification.

## Gates

- Run known-answer tests for mnemonic parsing, derivation, addresses, low-S recoverable
  signatures, invalid material, and both supported mobile architectures.
- Zeroize secret-bearing types on drop. Clear transient platform buffers in native wrappers.
- Never accept or return a mnemonic or private key through JavaScript FFI.
- Record dependency licenses, advisories, checksums, and final iOS and Android artifacts.
  Require reproducible records and artifacts before enabling signing.

## References

- [RustCrypto k256](https://github.com/RustCrypto/elliptic-curves/tree/master/k256)
- [rust-bitcoin bip39](https://github.com/rust-bitcoin/rust-bip39)
- [RustCrypto bip32](https://github.com/iqlusioninc/crates/tree/main/bip32)
- [Trust Wallet Core Integration Guide](https://trustwallet.github.io/developer/wallet-core/integration-guide.html)
