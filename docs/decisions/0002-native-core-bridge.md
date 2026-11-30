# ADR 0002: Explicit native bridge and secret-buffer ownership

## Status

Accepted.

The bridge and secret-buffer rules apply to both native platforms.

See [build gates](../QUALIFICATION.md#physical-device-qualification).

## Decision

Build the Rust core once per target. Swift imports the C ABI and Kotlin uses JNI. Keep the
stable canary allocation-free. Use fixed or bounded caller-owned buffers for generation,
import, recovery, derivation, and signing.

Android uses exact-capacity direct `ByteBuffer` adapters for the full ABI. Exclude `byte[]`
and string overloads. The private Kotlin facade scopes plaintext and recovery results to
one-shot, wipe-on-close objects. Swift uses an equivalent facade with manually allocated raw
buffers. Wipe them before freeing memory. Neither platform connects these operations to
native UI or JavaScript.

Use React Native's pinned Android NDK `27.1.12297006`, API 24 linkers, and 16 KiB ELF
alignment for arm64 and x86_64. Gradle builds and packages ignored outputs through
`jniLibs`. CocoaPods builds locked static libraries for arm64 devices and arm64/x86_64
simulators. Keep generated artifacts out of source control.

- Pass mutable secret bytes. Rust clears the input on every return after pointer validation.
- Require disjoint input and output ranges. Initialize outputs to zero and keep them zero on
  failure. The platform adapter clears successful caller-owned secret outputs.
- Return generic numeric statuses. Cover panic containment and success and failure clearing
  in host tests.
- Clear the source and any copies in the vault layer if parsing, encryption, storage,
  recovery, derivation, or signing fails.

Map JNI lookup failures to `INVALID_ARGUMENT` and panics to `PANIC`. Mnemonic recovery
packs status in the high half of a 64-bit result. The low half is the length within a
zero-padded 256-byte direct output. Create no Java array or string.

Require the facade for native onboarding and approval views. Pass and validate the
derivation-path length against direct-buffer capacity. An empty private-key path uses an
addressed sentinel.

Keep callbacks that access decrypted buffers private to the coordinators. Expose only
typed derive, sign, and recovery operations to other native code. Use each recovery
value once. If lifecycle cancellation races with recovery, close the value. The coordinator serializes explicit vault deletion.
Remove the envelope before its device-bound key to avoid stranding recoverable ciphertext.

Expose only higher-level capabilities through Expo. Exclude mnemonics, seeds, private keys,
ciphertext, and secret-buffer handles from the TypeScript API. Public addresses and signatures
may cross only after the vault and application approval checks exist.

## Consequences

UniFFI supports Swift and Kotlin. Its `String` and `Vec<u8>` conversions can create
intermediate buffers without Wren's zeroization guarantees. An explicit bridge adds
implementation work and makes unsafe code, ownership, and clearing reviewable. Revisit
generated bindings if they offer suitable zero-copy and zeroization guarantees.

## Gates

- Build deterministic static libraries for both iOS architectures and shared libraries
  for Android arm64 and x86_64 from the committed toolchain and lockfile.
- Verify ABI version and known-answer self-test in XCTest and Android instrumentation.
- Review every unsafe attribute and `unsafe` block in the bridge. Keep `wren-core` unsafe-free.
- Compile and run a C11 host smoke test against the checked-in header and release static
  library. Verify declarations match exported symbols.
- Test caller and Rust buffer clearing on success, failure, overlap, and panic.
- Keep distribution `canStoreSecrets` and every exact signing capability false until
  storage, lifecycle, biometric invalidation, and reviewed-digest tests pass on real devices.

## References

- [UniFFI design](https://mozilla.github.io/uniffi-rs/latest/)
- [Swift integration guidance](https://mozilla.github.io/uniffi-rs/latest/swift/xcode.html)
