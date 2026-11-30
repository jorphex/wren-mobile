# ADR 0003: Device-bound AES-GCM vault envelope

## Status

Accepted.

See [build gates](../QUALIFICATION.md#physical-device-qualification).

## Decision

Store each secret wallet in one 124-byte versioned envelope. Encrypt with platform
AES-256-GCM and a device-bound key. Rust encodes canonical plaintext, generates vault IDs,
and builds and validates the envelope header and framing.

Android uses a Keystore-backed `Cipher` without a caller IV to enforce randomized encryption.
Its keys stay non-exportable. iOS creates a nonce with the system CSPRNG before CryptoKit
sealing. Store 32 random key bytes in a non-synchronizable, this-device-only Keychain item.

The decrypted plaintext is always 64 bytes. Store BIP-39 entropy or an exact 32-byte private
key, followed by authenticated zero padding. Exclude mnemonic words from the envelope.
Keep plaintext in native-owned zeroizing buffers. Expo and TypeScript never receive them.

### Binary format v1

Use unsigned big-endian integers. AES-GCM authenticates the first 44 bytes as additional
authenticated data (AAD). Changing any routing or algorithm field invalidates the tag.

| Offset | Size | Field                                                   |
| -----: | ---: | ------------------------------------------------------- |
|      0 |    8 | `WRENVLT\0` magic                                       |
|      8 |    2 | envelope version `1`                                    |
|     10 |    1 | algorithm `1` = AES-256-GCM                             |
|     11 |    1 | reserved zero                                           |
|     12 |   16 | random vault ID used as input to the platform key alias |
|     28 |   12 | unique-per-encryption GCM nonce                         |
|     40 |    4 | ciphertext length `64`                                  |
|     44 |   64 | ciphertext                                              |
|    108 |   16 | GCM authentication tag                                  |

Plaintext starts with `WSEC` magic, version, secret kind, material length, and a reserved
zero byte. Up to 32 material bytes follow, then zero padding. Reject unknown versions or
kinds, wrong lengths, invalid BIP-39 or private-key material, nonzero reserved bytes, and
nonzero padding. Require successful platform AES-GCM open with all 44 header bytes as AAD
before Rust parses the plaintext. Structure alone cannot authenticate it.

### Key and file policy

- Require a configured device passcode or secure lock before creating a secret wallet.
  Watch-only accounts remain available without it.
- Store ciphertext only in app-private, backup-excluded storage. Write replacements
  atomically. SQLite can reference the random vault ID and path. Exclude envelopes,
  aliases, and secrets.
- Let the platform cipher generate a fresh random 96-bit nonce for every encryption,
  including policy changes and migrations. Rust builds canonical AAD from that nonce.
  Never retry encryption with a used header.
- Use iOS accessibility `kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly`. Biometric mode
  uses system user presence so the passcode remains a recovery-independent fallback.
- Use an Android AES-256 GCM/NoPadding Keystore key with randomized encryption required.
  On API 30+, biometric mode requires strong biometrics or device credential for every use.
  Older versions require an equivalent non-destructive, device-qualified fallback before
  offering biometric mode.
- Enrollment changes may remove biometric convenience. They must not silently make
  ciphertext permanently undecryptable. For a policy change, decrypt once under the old
  policy. Re-encrypt with a fresh key and nonce, commit atomically, then delete the old key.
- Distinguish missing keys from invalidated keys. Keep authentication failure, malformed
  envelopes, tag failure, rollback or mismatch, and partial migration distinct in the vault. Report generic
  errors outside it. None can trigger automatic deletion or key replacement.

## Consequences

Every standard BIP-39 entropy size and private key produces the same ciphertext length.

## Gates

- Keep distribution `canStoreSecrets` and every exact signing capability false until both
  platforms implement atomic persistence, backup exclusion, key creation and deletion,
  authentication, and failure-path clearing.
- Cross-platform tests must open the same known-answer envelope. Reject modified header,
  ciphertext, and tag bytes.
- Test lock and background, process death, reboot, passcode and biometric changes, and
  authentication cancellation and lockout on devices.
- Also test uninstall and reinstall, backup restore, interrupted writes, key loss, and
  recovery from the user's external phrase.

## References

- [Apple Keychain accessibility](https://developer.apple.com/documentation/security/restricting-keychain-item-accessibility)
- [Apple AES-GCM authenticated data](<https://developer.apple.com/documentation/cryptokit/aes/gcm/seal(_:using:nonce:authenticating:)>)
- [Android Keystore key policy](https://developer.android.com/reference/android/security/keystore/KeyGenParameterSpec.Builder)
