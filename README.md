# Wren Mobile

Wren Mobile is a standalone, self-custodial EVM wallet for iOS and Android. It shares Wren's
product and security principles, but it does not pair, synchronize, share profiles, or establish a
trust relationship with the Wren desktop application.

The project is under active development and is not ready to hold assets. There is no independent
security audit. Use disposable test accounts only.

## Product boundary

- One React Native and TypeScript application for iOS and Android.
- On-device software and watch-only accounts.
- WalletConnect WalletKit is the dapp transport.
- Configurable EVM RPC endpoints; no Wren-operated backend.
- Account-free market observations for the Home native asset and locally admitted tokens come from
  DefiLlama and remain explicitly third-party-unverified.
- Native, lifecycle-locked vault for seed and private-key operations.
- Wren review and approval precedes every signing or broadcast action.
- No Electron, localhost provider, browser Companion, desktop synchronization, or desktop
  hardware-wallet integration.

See [Architecture](docs/ARCHITECTURE.md), [Desktop parity](docs/DESKTOP_PARITY.md),
[Trezor-first external signer design](docs/TREZOR_SIGNER_DESIGN.md), and
[Threat model](THREAT_MODEL.md). Local implementation notes and plans are intentionally untracked.

## Development status

The current milestone includes Wallet, Activity, and Control destinations; production read-only
Assets and Earn routes; a profile-aware recent outgoing Activity observer; the watch-only
WalletConnect slice; validated network, RPC, balance, custom-token, and contact persistence; and a
signer-gated, read-only native-transfer review. It can assemble
short-lived priced and simulated public evidence, but exposes no confirmation, signing, or broadcast
operation. A dormant execution foundation now strictly analyzes canonical type-2 native transfers
and persists exact reviewed/signed provenance in a crash-aware public outbox, but no production
route can sign, submit, or broadcast it. A disabled account-removal foundation now distinguishes one seed child from an entire
vault and uses durable deletion intent plus native two-phase authorization/deletion. No removal UI
is exposed yet. A dormant strict EIP-712 V4 path now binds exact JSON bytes to canonical signed and
safe display trees, journals bounded WalletConnect requests, and stages native review/signing. Its
independent method and native gates remain false, so no typed-data capability is advertised or
admitted. Native secret storage and all signing capabilities remain disabled pending platform and
device qualification.

The repository targets Expo SDK 57 and uses development builds rather than Expo Go. Node, npm, and
application dependencies are exact-pinned. A local Swift/Kotlin vault module is linked but
deliberately reports that it cannot store secrets or sign until the native cryptographic core and
device-backed wrapping design are qualified.

## Local development

1. Install the exact Node and npm versions in `package.json` and the Rust release in
   `rust-toolchain.toml`.
2. Run `npm ci` and `npm run verify`.
3. Set `EXPO_PUBLIC_WALLETCONNECT_PROJECT_ID` to a 32-character Reown project ID when testing
   WalletConnect. It is a public client identifier, not a wallet secret.
4. Run `npm run android` or `npm run ios` to build a development client with the local vault module.

Native Android builds require JDK 17 or newer and the pinned NDK `27.1.12297006`. Gradle builds the
locked Rust core for `arm64-v8a` and `x86_64` before packaging the local vault module. Native iOS
builds require macOS, Xcode, and `cargo` on the build environment's path; CocoaPods builds the
static core for the active device or simulator architectures before compiling the module.

The source-built cryptographic core and its decision record live in `crates/wren-core` and
[`docs/decisions/0001-native-crypto-core.md`](docs/decisions/0001-native-crypto-core.md). `npm run
verify` checks its formatting, Clippy findings, known-answer tests, and iOS/Android Rust targets in
addition to the React Native checks.

Release dependency review also runs `npm run core:audit`; install its pinned tool with
`cargo install cargo-audit --version 0.22.2 --locked`.

The native artifact canary and secret-buffer rules are recorded in
[`docs/decisions/0002-native-core-bridge.md`](docs/decisions/0002-native-core-bridge.md).
The fixed-size, device-bound ciphertext format is recorded in
[`docs/decisions/0003-encrypted-vault-format.md`](docs/decisions/0003-encrypted-vault-format.md).
