# ADR 0003: Device-bound AES-GCM vault envelope

## Decision

Each secret wallet is stored as one 124-byte versioned envelope. Platform code encrypts and opens
the envelope with AES-256-GCM using a device-bound key; Rust owns canonical plaintext encoding,
vault-ID generation, header construction, framing, and validation. Android obtains the nonce from a
Keystore-backed `Cipher` initialized without a caller IV, preserving randomized-encryption
enforcement; iOS generates it with the system CSPRNG before CryptoKit sealing. Android keys remain
non-exportable. iOS stores 32 random key bytes as a non-synchronizable, this-device-only Keychain
item.

The decrypted plaintext is always 64 bytes. It stores BIP-39 entropy—not mnemonic words—or an exact
32-byte private key, followed by authenticated zero padding. All standard BIP-39 entropy sizes and
private keys therefore produce the same ciphertext length. Plaintext buffers are native-owned and
zeroizing; the Expo/TypeScript API never receives them.

## Binary format v1

All integer fields are unsigned big-endian. The first 44 bytes are AES-GCM additional authenticated
data (AAD), so changing any routing or algorithm field invalidates the tag.

| Offset | Size | Field                                      |
| -----: | ---: | ------------------------------------------ |
|      0 |    8 | `WRENVLT\0` magic                          |
|      8 |    2 | envelope version `1`                       |
|     10 |    1 | algorithm `1` = AES-256-GCM                |
|     11 |    1 | reserved zero                              |
|     12 |   16 | random vault ID / platform key alias input |
|     28 |   12 | unique-per-encryption GCM nonce            |
|     40 |    4 | ciphertext length `64`                     |
|     44 |   64 | ciphertext                                 |
|    108 |   16 | GCM authentication tag                     |

The 64-byte plaintext is `WSEC` magic, version, secret kind, material length, one reserved zero
byte, up to 32 bytes of material, then zero padding. Parsing rejects unknown versions or kinds,
wrong lengths, invalid BIP-39/private-key material, nonzero reserved bytes, and nonzero padding.
Structural parsing never establishes authenticity; the platform must successfully open AES-GCM
with all 44 header bytes as AAD before Rust parses the plaintext.

## Key and file policy

- Require a configured device passcode/secure lock before creating a secret wallet. Watch-only
  accounts remain available without it.
- Store ciphertext only in app-private, backup-excluded storage and write replacements atomically.
  Public SQLite records may reference the random vault ID and derivation path but never contain the
  envelope, key alias, or secret material.
- Let the platform cipher generate a new random 96-bit nonce for every encryption, including policy
  changes and migrations, then have Rust construct canonical AAD from that nonce. Never retry
  encryption with a previously used header.
- iOS Keychain accessibility is `kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly`; biometric mode
  uses system user presence so device passcode remains a recovery-independent fallback.
- Android uses an AES-256 GCM/NoPadding Keystore key with randomized encryption required. On API 30+
  biometric mode requires each use to be authorized by strong biometrics or device credential.
  Older Android versions must not offer biometric mode until an equivalent non-destructive fallback
  is implemented and device-qualified.
- Biometric enrollment changes may revoke biometric convenience, but must not silently make the
  ciphertext permanently undecryptable. Changing policy decrypts once under the old policy,
  re-encrypts with a fresh key and nonce, commits atomically, then deletes the old key.
- Missing keys, authentication failures, invalidated keys, malformed envelopes, tag failures,
  rollback/mismatch, and partial migrations are distinct native states but map to generic errors
  outside the vault. None may trigger automatic wallet deletion or key replacement.

## Admission gates

- Keep distribution `canStoreSecrets` and every exact signing capability false until both platforms
  implement atomic persistence, backup exclusion, key creation/deletion, authentication, and
  failure-path buffer clearing.
- Cross-platform tests must open the same known-answer envelope and reject modified header,
  ciphertext, and tag bytes.
- Real-device tests must cover lock/background, process death, device reboot, passcode and biometric
  changes, authentication cancellation/lockout, uninstall/reinstall, backup restore, interrupted
  writes, key loss, and recovery from the user's external phrase.

References: [Apple Keychain accessibility](https://developer.apple.com/documentation/security/restricting-keychain-item-accessibility),
[Apple AES-GCM authenticated data](<https://developer.apple.com/documentation/cryptokit/aes/gcm/seal(_:using:nonce:authenticating:)>),
and [Android Keystore key policy](https://developer.android.com/reference/android/security/keystore/KeyGenParameterSpec.Builder).
