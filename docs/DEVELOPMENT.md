# Develop and test Wren Mobile

## Set up your checkout

Wren uses Expo SDK 57 development builds. The Swift and Kotlin vault module requires
a development build. Expo Go cannot load it.

1. Install the exact Node and npm versions in [package.json](../package.json).
2. Set up Rust with [rust-toolchain.toml](../rust-toolchain.toml).
3. Run `npm run setup:ci` to check the tool versions and install from the lockfile.
4. Run `npm run verify` to check your checkout. GitHub Actions runs the same command
   on pushes to `main` and on pull requests into it.

Keep local implementation notes and plans outside version control.

The lockfile pins the Expo SDK 57 dependencies. Installation applies the
following patches, and verification checks them.

- The patch for Screens 4.26.2 backports its mounting-listener fix with only source-path
  changes. Installation stops if the pinned version changes. Verification and Android test
  builds require the patch. Remove it when an Expo-supported release includes the fix. See the [upstream change](https://github.com/software-mansion/react-native-screens/pull/4413)
  and [MIT license](../scripts/patches/LICENSE.react-native-screens).
- The patch for SQLite 57.0.7 guards Android database teardown. Verification checks
  that Android builds SQLite from source. Review the guard when you change SQLite
  versions. See [startup and app entry](ARCHITECTURE.md#startup-and-app-entry) and the
  [MIT license](../scripts/patches/LICENSE.expo-sqlite).
- Router 57.0.32 uses `query-string` 9.5.1 with the patched URI decoder. The patch
  updates Router's imports to use the default export. Version 10 requires a regular
  expression flag that SDK 57's Hermes compiler rejects. Review the patch and override
  when updating Router.

Wren uses a local archive of `react-native-svg` 15.15.4 without the unused
`react-native-svg/css` entry point and its vulnerable parser dependencies.
The SVG renderer and native sources are unchanged. To verify the archive on
Linux, run [the repack script](../scripts/pack-react-native-svg.sh) and
`git diff --exit-code -- vendor/`. The script checks the upstream SHA-512 before
unpacking. Return to the registry package when an Expo-compatible release
resolves the parser advisories.

## Run a development build

To exercise WalletConnect, set `EXPO_PUBLIC_WALLETCONNECT_PROJECT_ID` to your
32-character Reown public client ID.

- On Android, install JDK 17 or newer and NDK `27.1.12297006`. Run `npm run android`.
  Gradle builds the locked Rust core for `arm64-v8a` and `x86_64` before it packages the vault.
- On iOS, use macOS and Xcode. Put `cargo` on the build environment's path.
  Run `npm run ios`. CocoaPods builds the static Rust core for the active device or
  simulator architectures before it compiles the vault.

## Build a signed Android qualification APK

Read [Safety](SAFETY.md) before you use a test build. Use only
[`scripts/build-qualification-apk.sh`](../scripts/build-qualification-apk.sh)
to build the Android qualification APK. Use the APK for local testing only.

The qualification build has its own package, label, and deep-link scheme. Use an
explicit non-debug signing identity. Keep its keystore, passwords, and independent
certificate fingerprint out of source control.

1. Create the signing identity once, outside the repository. Run
   `WREN_QUALIFICATION_SIGNING_DIR=/absolute/private/path scripts/create-qualification-signing-key.sh`.
2. Store the printed certificate SHA-256 in an independently protected build secret.
3. Set `ANDROID_HOME` or `ANDROID_SDK_ROOT`. Export `EXPO_PUBLIC_WALLETCONNECT_PROJECT_ID`.
4. Set `WREN_QUALIFICATION_SIGNING_DIR` and `WREN_QUALIFICATION_CERTIFICATE_SHA256`.
   Run `scripts/build-qualification-apk.sh`.
5. Find the APK and checksum in `artifacts/`. Preserve the signing directory to
   authenticate updates.

The builder packages only the two supported Rust core ABIs. It checks the APK certificate,
permissions, ABIs, and hashes.

## Build a signed Android release APK

Use [`scripts/build-release-apk.sh`](../scripts/build-release-apk.sh) to build the public
`arm64-v8a` release APK (`io.github.jorphex.wren.mobile`). Keep the release signing directory
outside the repository and separate from the qualification signing key.

1. Set `ANDROID_HOME` or `ANDROID_SDK_ROOT` and export `EXPO_PUBLIC_WALLETCONNECT_PROJECT_ID`.
2. Set `WREN_RELEASE_SIGNING_DIR` and `WREN_RELEASE_CERTIFICATE_SHA256`, then run
   `scripts/build-release-apk.sh`.
3. Verify the generated `artifacts/Wren-<version>-android-arm64.apk` and `artifacts/SHA256SUMS`.
4. After building, remove disposable `android/`, `modules/wren-clock/android/build/`, and
   `modules/wren-vault/android/build/` directories to conserve disk space.

## Review a release

Run `npm run verify` before release review. It covers React Native, Rust formatting and
Clippy, known-answer tests, the C ABI check, and Rust checks for iOS and Android targets.
Review the Rust core in [crates/wren-core](../crates/wren-core).

Install the pinned audit tool with `cargo install cargo-audit --version 0.22.2 --locked`.
Run `npm run core:audit` to review release dependencies.

See the ADRs for the [cryptographic core](decisions/0001-native-crypto-core.md),
[native bridge](decisions/0002-native-core-bridge.md),
[encrypted vault envelope](decisions/0003-encrypted-vault-format.md), and
[derived accounts](decisions/0012-dormant-derived-seed-account-boundary.md).
