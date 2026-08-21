# ADR 0002: Explicit native bridge and secret-buffer ownership

## Decision

The Rust core is built once per target and consumed behind two small platform adapters: a C ABI
imported by Swift and a JNI adapter called by Kotlin. Its stable canary remains allocation-free. Its
secret-bearing C ABI now supports wallet generation, import, recovery, derivation, and signing with
fixed or explicitly bounded caller-owned buffers. Android connects the complete ABI through
exact-capacity direct `ByteBuffer` adapters, with no `byte[]` or string overload; a private Kotlin
facade scopes plaintext and recovery output to one-shot, wipe-on-close objects. Swift can call the C
ABI through an equivalent facade backed by manually allocated raw buffers that wipe before
deallocation. Neither platform connects these operations to native UI or JavaScript.

Android builds use React Native's pinned NDK `27.1.12297006`, API 24 linkers, and explicit 16 KiB
ELF page alignment for arm64 and x86_64. Gradle owns this source-build task and packages its ignored
outputs through `jniLibs`. CocoaPods invokes a locked static-library build for arm64 devices and
arm64/x86_64 simulators; generated native artifacts are never committed.

Secret inputs use mutable byte buffers rather than language strings and are cleared by Rust on every
return after pointer validation. All input and output ranges must be disjoint. Outputs are
initialized to zero and stay zero on failure; successful secret outputs are caller-owned and must
be cleared by the platform adapter. Generic numeric status values cross the ABI, and panic
containment plus success/failure clearing are covered by host tests. The Swift/Kotlin vault layer
must still clear any source and copied buffers when parsing, encryption, storage, recovery,
derivation, or signing fails.

JNI lookup failures map to `INVALID_ARGUMENT` and panics map to `PANIC`. Mnemonic recovery returns a
packed 64-bit result whose high half is the status and low half is the length of a zero-padded
256-byte direct output; no Java array or string is created. Native-owned onboarding and approval
views must use this facade rather than call JNI directly. Android passes derivation-path length
separately and validates it against direct-buffer capacity; an empty private-key path uses an
addressed sentinel instead of relying on zero-capacity JNI buffer behavior.

Platform coordinators keep their generic decrypted-buffer callbacks private and expose only typed
derive, sign, and recovery operations internally. Recovery values are one-shot objects, and a
lifecycle-cancellation race closes them before returning failure. Explicit vault deletion is also
coordinator-owned and serialized; it removes the encrypted envelope before the device-bound key so
a storage failure cannot strand an otherwise recoverable ciphertext.

The Expo module remains a higher-level capability surface. No mnemonic, seed, private key,
encrypted vault blob, or secret-buffer handle may be added to its TypeScript API. Public addresses
and signatures may cross to JavaScript only after the vault and application approval checks exist.

## Why not generated secret bindings

UniFFI supports Swift and Kotlin well, but its convenient `String` and `Vec<u8>` conversions can
introduce generated intermediary allocations whose zeroization is not part of Wren's contract. A
small explicit bridge is more work, but keeps the unsafe surface reviewable and makes ownership and
clearing testable. This decision can be revisited if generated bindings gain a suitable
zero-copy/zeroization contract.

## Qualification gates

- Generate deterministic static libraries for both iOS architectures and shared libraries for
  Android arm64 and x86_64 from the committed toolchain and lockfile.
- Verify ABI version and known-answer self-test from XCTest and Android instrumentation tests.
- Review every unsafe attribute and every `unsafe` block in the bridge crate; `wren-core` itself
  remains unsafe-free.
- Compile and execute a C11 host smoke test against the checked-in header and release static
  library so header declarations and exported symbols cannot drift independently.
- Keep host tests proving caller and Rust temporary buffers are cleared across successful, failed,
  overlapping, and panicking paths.
- Keep distribution `canStoreSecrets` and every exact signing capability false until storage,
  lifecycle, biometric invalidation, and reviewed-digest tests pass on real devices.

Reference: [UniFFI design](https://mozilla.github.io/uniffi-rs/latest/) and
[Swift integration guidance](https://mozilla.github.io/uniffi-rs/latest/swift/xcode.html).
