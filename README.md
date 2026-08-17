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
- Native, lifecycle-locked vault for seed and private-key operations.
- Wren review and approval precedes every signing or broadcast action.
- No Electron, localhost provider, browser Companion, desktop synchronization, or desktop
  hardware-wallet integration.

See [Architecture](docs/ARCHITECTURE.md), [Desktop parity](docs/DESKTOP_PARITY.md),
[Threat model](THREAT_MODEL.md), and [Implementation plan](PLAN.md).

## Development status

The current milestone is a watch-only WalletConnect vertical slice. The native vault will not be
added until request routing, permission checks, review ownership, and lifecycle boundaries have
automated coverage.

The repository targets Expo SDK 57 and uses development builds rather than Expo Go. The exact
toolchain and release commands will be pinned before the first distributable build.
