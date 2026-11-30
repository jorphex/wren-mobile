# Architecture decision records

Use this index to find the decision behind a feature or boundary. Each entry gives the
status from the record. See [Current state](../ARCHITECTURE.md#current-state) for app and
schema versions.

- [ADR 0001: Narrow source-built Rust cryptographic core](0001-native-crypto-core.md). Accepted. Which cryptographic operations should the Rust core handle?
- [ADR 0002: Explicit native bridge and secret-buffer ownership](0002-native-core-bridge.md). Accepted. How do Swift and Kotlin call Rust and clear secret buffers?
- [ADR 0003: Device-bound AES-GCM vault envelope](0003-encrypted-vault-format.md). Accepted. How does Wren encrypt and store each vault on the device?
- [ADR 0004: Native vault state and atomic commit](0004-native-vault-state-and-commit.md). Accepted. How does the vault commit, recover, and delete encrypted records?
- [ADR 0005: Native seed-backup verification](0005-native-backup-verification.md). Accepted, staged. How does Wren check a written recovery phrase backup?
- [ADR 0006: `personal_sign` review boundary](0006-personal-sign-review-boundary.md). Android qualification only. Which personal messages can Wren sign, and how does it review them?
- [ADR 0007: Strict EIP-712 V4 review boundary](0007-eip712-v4-review-boundary.md). Android qualification only. How does V4 review tie displayed fields to signed typed data?
- [ADR 0008: Native-transfer execution boundary](0008-native-transfer-execution-boundary.md). Android qualification only. Which transaction profile can the native vault sign, and what gates apply?
- [ADR 0009: EIP-7702 awareness and revocation boundary](0009-eip7702-awareness-and-revocation.md). Android qualification only for self-revocation. How does Wren detect delegation and verify self-revocation?
- [ADR 0010: Wallet-call preparation and status boundary](0010-wallet-call-preparation-boundary.md). Android qualification only. How does Wren review, submit, and report the status of non-atomic bundles?
- [ADR 0011: Dormant fixed Earn workflow boundary](0011-dormant-earn-workflow-boundary.md). Accepted. Android qualification only for Earn actions. Which Earn actions can Wren execute, and how does it recover their receipts?
- [ADR 0012: Dormant derived seed-account boundary](0012-dormant-derived-seed-account-boundary.md). Android qualification only. When can Wren derive another account from an existing seed vault?
