# Wren Mobile

Wren Mobile is a standalone, self-custodial EVM wallet for iOS and Android. It follows Wren's
product and security principles. Mobile and Desktop never pair, sync, share profiles, or
establish a trust relationship.

Read [Safety](docs/SAFETY.md) before testing Wren Mobile.

## Product boundary

- One React Native and TypeScript application for iOS and Android.
- On-device software and watch-only accounts.
- WalletConnect WalletKit is the dapp transport.
- Configurable EVM RPC endpoints with no Wren-operated backend.
- Account-free market observations for the Home native asset and locally admitted tokens come from
  DefiLlama.
- Native, lifecycle-locked vault for seed and private-key operations.
- Wren review and approval precedes every signing or broadcast action.
- No Electron, localhost provider, browser Companion, desktop synchronization, or desktop
  hardware-wallet integration.

See [Architecture](docs/ARCHITECTURE.md), [Desktop parity](docs/DESKTOP_PARITY.md),
[Trezor-first external signer design](docs/TREZOR_SIGNER_DESIGN.md), and
[Threat model](THREAT_MODEL.md). See the [decision index](docs/decisions/README.md) for individual
design decisions. Local implementation notes and plans are untracked.

## Development status

**Wren Mobile 0.1.0** as of **2026-11-26**.

| Area                     | Available in this milestone                                                                                                                                                              |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Wallet                   | Watch accounts, balances, Assets, and Receive                                                                                                                                            |
| Activity and Control     | Local Activity, read-only Inspector, Contacts, Networks, Settings, and observed token approvals                                                                                          |
| Earn                     | Fixed catalog and read-only positions                                                                                                                                                    |
| WalletConnect            | Pairing and session details. Method grants depend on what the running app [supports](docs/SAFETY.md#glossary).                                                                           |
| Native vault and signing | Ordinary builds on Android and iOS [disable secret storage and signing](docs/ARCHITECTURE.md#physical-device-qualification). A separate Android test build can exercise supported flows. |

See [Architecture](docs/ARCHITECTURE.md) for each flow’s requirements and recovery steps. The
[Android qualification build](docs/SAFETY.md#glossary) has its own identity and is for testing only.

Use Expo SDK 57 development builds. The local Swift/Kotlin vault module requires a development
build and cannot load in Expo Go. Use the Node and npm versions listed in `package.json`.
The lockfile resolves application dependencies within Expo-compatible ranges.

## Local development

1. Install the exact Node and npm versions in `package.json` and the Rust release in
   `rust-toolchain.toml`.
2. Run `npm ci` and `npm run verify`.
3. For WalletConnect, set `EXPO_PUBLIC_WALLETCONNECT_PROJECT_ID` to a 32-character Reown project
   ID. Use the public client identifier.
4. Run `npm run android` or `npm run ios` to build a client with the native vault module.

Expo SDK 57 pins Screens 4.26.2. Installation backports its Android mounting-listener fix
with only source-path changes. Verification and Android test builds require it. Installation
fails on a pinned-version change until reviewed. Remove the patch when an Expo-supported
release includes the fix. See [Screens PR4413](https://github.com/software-mansion/react-native-screens/pull/4413)
and the [MIT license](scripts/patches/LICENSE.react-native-screens).

Installation applies a version-checked Android SQLite 57.0.7 teardown guard. Verification
requires it and checks that Android builds SQLite from source instead of the precompiled AAR.
Review the guard when changing SQLite versions. See [startup and app entry](docs/ARCHITECTURE.md#startup-and-app-entry)
and the [MIT license](scripts/patches/LICENSE.expo-sqlite).

### Android qualification builds

Use only `scripts/build-qualification-apk.sh` to build the Android test APK. It uses a distinct
package, label, and deep-link scheme. It requires an explicit non-debug signing identity.
It packages only the two Rust-core ABIs and checks the certificate, permissions, ABIs, and hashes. Use the
result for local testing only.

1. Create the stable signing identity outside the repository once. Run
   `WREN_QUALIFICATION_SIGNING_DIR=/absolute/private/path scripts/create-qualification-signing-key.sh`.
2. Store the printed certificate SHA-256 in an independently protected build secret.
3. Set `WREN_QUALIFICATION_SIGNING_DIR` and `WREN_QUALIFICATION_CERTIFICATE_SHA256` for
   `scripts/build-qualification-apk.sh`.
4. Preserve the signing directory to authenticate updates. Keep the keystore, passwords, and
   independent fingerprint trust record out of source control.

### Native prerequisites and checks

Use JDK 17 or newer and NDK `27.1.12297006` for Android. Gradle builds the locked Rust core
for `arm64-v8a` and `x86_64` before packaging the vault module.

Use macOS, Xcode, and `cargo` on the build environment's path for iOS. CocoaPods builds
the static core for the active device or simulator architectures before compiling the module.

Review the Rust core in `crates/wren-core`. In addition to React Native checks, `npm run verify`
checks Rust formatting, Clippy, known-answer tests, and iOS and Android targets. See
[ADR 0001](docs/decisions/0001-native-crypto-core.md).

For release dependency review, run `npm run core:audit`. Install the pinned tool with
`cargo install cargo-audit --version 0.22.2 --locked`.

See the [bridge and buffer rules](docs/decisions/0002-native-core-bridge.md),
[derived-account contract](docs/decisions/0012-dormant-derived-seed-account-boundary.md), and
[device-bound envelope](docs/decisions/0003-encrypted-vault-format.md).
