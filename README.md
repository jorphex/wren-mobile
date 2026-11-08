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

The current milestone includes Wallet, Activity, and Control destinations; production Assets and
fixed-catalog Earn routes; validated network/RPC editing, exact-authority balance and price caches,
reviewed token discovery on five code-pinned EVM networks, ENS-assisted contacts/watch accounts, and
searchable contact persistence with strict Wren JSON import/export; and
production-plumbed transaction recovery. A shared native presentation system now covers onboarding,
accounts, Home, Assets, Receive, Send, Earn, Activity, Inspector, Contacts, Networks, Settings, and
consequence-oriented full-screen app reviews, with bounded motion, focus restoration, Dynamic Type,
and 48 dp action targets. Watch-account details expose local labels, removal,
full-address copy, and explicit read-only limits. Settings now contains persisted balance privacy,
sanitized copyable diagnostics, About, opt-in
confirmed-recipient suggestions, and default-off best-effort local transaction alerts; there is no
remote push service or background delivery guarantee. Returning wallets require authenticated entry
on cold launch and genuine background return. Send can rebuild native-transfer preflight, enter native
review, persist exact signed bytes, and make one bounded submission attempt. Activity can submit a
saved signed transaction or check and explicitly retry identical uncertain bytes without signing
again. Its bounded outgoing timeline includes search, local filters, archive/clear controls, global
value masking, and exact metadata-free ERC-20 transfer facts,
and each retained row opens a local-only read-only transaction detail without arbitrary input,
simulation, explorer, deployment, or verification capability. Account and vault detail routes
separately remove one eligible seed child or resume an
irreversible two-phase vault deletion. Ordinary Android and iOS distribution capabilities remain
independently false pending physical-device qualification, so a distribution build still cannot
store secrets or sign. The separately identified Android qualification build reports exact
per-flow capabilities and can exercise recovery-phrase and private-key creation/import, signing, submission, and recovery without
weakening those distribution constants. A strict EIP-712 V4 path binds exact JSON bytes to canonical
signed and safe display trees and journals bounded WalletConnect requests; it is advertised only
when that exact native capability is present.
Active WalletConnect sessions show bounded granted account, EIP-155 network, method, and expiry
facts without exposing opaque topics or expanding authority. Qualification-only safe methods and
guardrail changes use one provider-owned, route-independent review queue with exact requester,
account, chain, configuration, and authority evidence; partial compositions remain unadvertised.
Contacts may record only the user's
local statement that an address was checked outside Wren; this is never represented as verification
or trust. A cross-platform child-account derivation boundary exists for exact recovery-phrase paths
and is shown only when the native status reports that precise capability. The fixed
Ethereum-mainnet Earn catalog has a qualification-only action path: exact configured-RPC preflight,
platform review, atomic workflow/outbox association, serial approval/action steps, one-shot
submission, receipt-only crash recovery, and a receipt-bound independently refreshed locked-yvUSD
exit. Ordinary Android and all iOS Earn gates remain false.
Receive optionally encodes an exact native-asset amount as base units in its address-and-chain QR
without adding token, function, memo, or invoice authority. The read-only Inspector parses bounded
pasted transaction, calldata, typed-data, and selected JSON-RPC shapes and may estimate gas only
through the currently configured chain; it cannot sign, submit, deploy, verify, or adopt pasted RPC
authority. Send accepts strict address-only QR input, resolves ENS through enabled configured Ethereum
mainnet RPC with fresh same-address checks, and derives a short-lived native Max from conservative
fee evidence. The exact ERC-20 transfer profile, Rust/FFI analyzer, and durable outbox discriminator
are joined by exact native review/signing and one-shot recovery-aware submission in qualification
builds. Base native Send, canonical ERC-20 Send, and single reviewed contract calls bind the exact
unsigned type-2 bytes to a same-anchor GasPriceOracle L1 data fee; that fee is part of maximum
native cost. Qualification WalletConnect `eth_sendTransaction` uses the same boundary, while
multi-call Base bundles remain unadvertised. Activity additionally retains privacy-minimal settled WalletConnect request outcomes and
bounded recent incoming ERC-20 observations from configured RPCs; it explicitly does not claim
complete account history. Distribution JavaScript and platform launchers remain independently
false-gated. The Android qualification build exposes exact EIP-1559 fee control for Send and bounded
WalletConnect fee pairs, plus Ethereum/Sepolia/Base pending Speed Up and same-nonce cancellation attempts
through Activity. Each path re-preflights, uses a dedicated native review, and retains restart-safe
lineage; ordinary builds and iOS remain false-gated. Base replacement binds same-anchor GasPriceOracle
L1 fee evidence to the exact parent, candidate, and replacement bytes. Sweep retains its separate
qualification boundary.

Control → Token approvals lists account-scoped ERC-20 approvals observed in retained submitted
Wren transactions. Bounded configured-RPC reads show current allowances; unavailable evidence never
appears as zero. Catalog-token revocation uses fresh preflight, native review, and the existing
durable submission/recovery path in qualification builds. Custom tokens remain read-only. This is
not a complete approval history: earlier approvals, NFTs, and signed permits are excluded, and
clearing local transaction records removes observations without changing on-chain allowances.
Saved spender contacts and admitted custom-token units are optional list presentation, with
their source and exact addresses/base units retained; they cannot enable custom-token revocation.
Native V4 authorization summaries use exact catalog token units when available. Exact maximum
approval and operator-grant calldata require separate broad-access consent; unknown calldata stays
opaque. Legacy V3 keeps its existing generic review and omitted-field disclosure.

Add token searches a pinned offline set of 7,620 candidates across the five existing discovery
chains, then uses fresh RPC metadata and explicit admission. This search data never widens the
native reviewed-token catalog or triggers background scans. [Source and licenses](src/domain/tokenDiscoveryCatalog.SOURCE.md).

The repository targets Expo SDK 57 and uses development builds rather than Expo Go. Node and npm are
exact-pinned; application versions are lockfile-resolved within Expo-compatible ranges. A local
Swift/Kotlin vault module is linked. Distribution variants report every secret and signing
capability false; the isolated Android qualification variant reports an exact schema-v8 capability
set for the flows it is built to exercise.

## Local development

1. Install the exact Node and npm versions in `package.json` and the Rust release in
   `rust-toolchain.toml`.
2. Run `npm ci` and `npm run verify`.
3. Set `EXPO_PUBLIC_WALLETCONNECT_PROJECT_ID` to a 32-character Reown project ID when testing
   WalletConnect. It is a public client identifier, not a wallet secret.
4. Run `npm run android` or `npm run ios` to build a development client with the local vault module.

Expo SDK 57 pins Screens 4.26.2, which has an Android mounting-listener lifetime race.
Installation backports upstream [Screens PR4413](https://github.com/software-mansion/react-native-screens/pull/4413)
with only source-path adjustments; its [MIT license](scripts/patches/LICENSE.react-native-screens)
is retained. Verification and qualification builds require the patch. Remove it when an
Expo-supported Screens release includes the fix; changing the pinned version deliberately fails
installation until reviewed.

Installation also applies a version-checked Android SQLite 57.0.4 teardown guard: pending IO stops,
started calls finish, and cached connections close before runtime cleanup. Its
[MIT license](scripts/patches/LICENSE.expo-sqlite) is retained. Verification requires the guard;
Android autolinking builds this module from source so Expo's precompiled AAR cannot bypass it.
Review it when changing SQLite versions.

`scripts/build-qualification-apk.sh` is the only supported Android qualification artifact path. It
uses a separate package, label, and deep-link scheme; restricts the APK to the two Rust-core ABIs;
requires an explicit non-debug signing identity; and verifies certificate, permissions, ABIs, and
artifact hashes. That local artifact is conspicuously test-only and is not a distribution release.
Create its stable repository-external signing identity once with
`WREN_QUALIFICATION_SIGNING_DIR=/absolute/private/path scripts/create-qualification-signing-key.sh`,
record the printed certificate SHA-256 in an independently protected build secret, then pass both
`WREN_QUALIFICATION_SIGNING_DIR` and `WREN_QUALIFICATION_CERTIFICATE_SHA256` to
`scripts/build-qualification-apk.sh`. Preserve the signing directory to authenticate updates;
neither its keystore, passwords, nor the independent fingerprint trust record belong in source
control.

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
The derived child-account contract is recorded in
[`docs/decisions/0012-dormant-derived-seed-account-boundary.md`](docs/decisions/0012-dormant-derived-seed-account-boundary.md).
The fixed-size, device-bound ciphertext format is recorded in
[`docs/decisions/0003-encrypted-vault-format.md`](docs/decisions/0003-encrypted-vault-format.md).
