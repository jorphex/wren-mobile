<p align="center">
  <img src="assets/icon.png" alt="Wren Mobile logo" width="150" />
</p>

<h1 align="center">Wren Mobile</h1>

<p align="center">A standalone, self-custodial EVM wallet for iOS and Android.</p>

<p align="center">
  <a href="https://getwren.xyz">Website</a> ·
  <a href="https://github.com/jorphex/wren">Wren Desktop</a> ·
  <a href="docs/FLOWS.md">Product flows</a> ·
  <a href="docs/DEVELOPMENT.md">Build and test</a> ·
  <a href="docs/ARCHITECTURE.md">Architecture</a>
</p>

Mobile and Desktop run independently. They never pair, sync, share profiles, or establish
a trust relationship.

Read the [test-build safety guidance](docs/SAFETY.md) before you test Wren Mobile.

## Product boundary

Wren Mobile uses one React Native and TypeScript app for both platforms.

- Wren supports on-device software accounts and watch accounts.
- WalletConnect WalletKit connects dapps.
- You can configure EVM RPC endpoints. Wren runs without a Wren-operated backend.
- Wren reads market data from DefiLlama and GeckoTerminal for the Wallet native asset and locally
  admitted tokens. These reads send no account data.
- The native vault handles seed and private-key operations. The app lifecycle controls
  when the vault locks.
- Wren requires review and approval before each signing or broadcast action.

Electron, the localhost provider, browser Companion, desktop synchronization, and
desktop hardware-wallet integration are outside the mobile product.

## Development status

Wren Mobile **0.1.0** is published for Android (`arm64-v8a` APK).

| Area                     | Available in 0.1.0                                                                                                                                                |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Wallet                   | Local recovery-phrase, private-key, encrypted-keystore, and watch-only accounts; balances, Assets, Send, Sweep, and Receive                                       |
| Activity and Control     | Local Activity, read-only Inspector, Contacts, Networks, Settings, notifications, and token approvals                                                             |
| Earn                     | Curated Yearn catalog, read-only positions, and Android native actions                                                                                            |
| WalletConnect            | Pairing, session permissions, `personal_sign`, EIP-712, transactions, and EIP-5792 wallet calls                                                                   |
| Native vault and signing | Android distribution builds enable all 15 native capability gates; iOS remains dormant (`false`) pending macOS and device [qualification](docs/QUALIFICATION.md). |

See [product flows](docs/FLOWS.md) for requirements and recovery. See
[device qualification](docs/QUALIFICATION.md) for build gates and evidence per flow.

## Local development

Follow [Develop and test Wren Mobile](docs/DEVELOPMENT.md) to set up your checkout, run
verification, and build the signed Android qualification APK.

## Technical documentation

- [Architecture and native vault](docs/ARCHITECTURE.md)
- [Threat model](THREAT_MODEL.md)
- [Mobile design system](docs/DESIGN.md)
- [Desktop feature parity](docs/DESKTOP_PARITY.md)
- [Trezor external signer design](docs/TREZOR_SIGNER_DESIGN.md)
- [Architecture decision records](docs/decisions/README.md)
