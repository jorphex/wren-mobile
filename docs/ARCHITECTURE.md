# Architecture

Wren Mobile is a standalone, self-custodial EVM wallet for Android and iOS. It runs independently
from Wren Desktop and Wren Companion — no profile sharing, syncing, or backend services.

- [Product flows](FLOWS.md) — user-facing wallet flows and recovery behavior
- [Physical-device qualification](QUALIFICATION.md#physical-device-qualification) — platform gates and device evidence
- [Threat model](../THREAT_MODEL.md) — trust boundaries and security invariants

## Current state

**Wren Mobile 0.1.0** — Android `arm64-v8a` release enables all 15 native capability gates; iOS remains dormant (`false`).

| Contract                 | Version | Source of truth                                                                           |
| ------------------------ | ------- | ----------------------------------------------------------------------------------------- |
| Public SQLite database   | 37      | [src/adapters/sqlite/migrations.ts](../src/adapters/sqlite/migrations.ts)                 |
| Native capability status | 8       | [modules/wren-vault/src/WrenVault.types.ts](../modules/wren-vault/src/WrenVault.types.ts) |

## Layers

```text
React Native UI (app/, src/components/)
  -> Application use cases & review queue (src/application/)
    -> Pure domain rules (src/domain/)
      -> Ports (src/ports/)
        -> Adapters: native vault | WalletKit | JSON-RPC | SQLite (src/adapters/, modules/)
```

- **Domain (`src/domain/`) & Ports (`src/ports/`):** Platform- and SDK-free parsing, limits, risk classification, and immutable snapshots (enforced by `eslint.config.mjs`).
- **Application (`src/application/`):** Coordinates adapters, owns review authority, and re-validates inputs before crossing into native signing.
- **Native vault (`modules/wren-vault/`, `crates/wren-core/`):** Stores encrypted secrets, derives keys, displays protected native review/reveal screens, and signs inside Rust/Kotlin/Swift.

## Startup and app entry

- Expo SplashScreen stays visible until fonts and the SQLite product database settle (5-second watchdog reveals a calm waiting state without cancelling initialization).
- SQLite opens once per React Native runtime so Android activity recreation does not close live handles; failed startups close and reset before **Retry**.
- If a wallet exists, [App lock](SAFETY.md#app-lock) covers the screen until device authentication succeeds.

### Onboarding

First-run users can create or import a local recovery phrase, private key, or V3 keystore, add a watch-only address, or continue without an account.

### Routes and presentation

- Bottom tabs switch immediately; pushed routes use a short native fade (disabled under Reduced Motion) and synchronous `useSafeAreaInsets()` via `WrenScreen`.
- Navigation guards prevent duplicate concurrent pushes; sheets are reserved for short reversible choices while consequential reviews use full-screen flows.

## Networks and RPC

- Each enabled network routes through user-configured HTTPS EVM RPC endpoints with explicit chain-ID verification and bounded read budgets.
- RPC responses, simulation previews, token metadata, and third-party quotes are treated as fallible evidence, never signing authority.

## Vault boundary

Secret material never enters JavaScript state, AsyncStorage, SQLite, logs, screenshots, or backups. All secret creation, import, reveal, backup verification, and signing happen behind native device authentication.

### Capability status

The native module reports per-flow capability flags (`canStoreSecrets`, `canSign*`, `canTransferErc20`, `canExecuteEarnWorkflow`, etc.) plus synchronous `nativeSigningEnabled`. `qualificationBuild` is reserved strictly for build identity (app name, URL scheme, transport key, About badge), enforced by `qualificationBuildBoundary.test.ts`.

### Secret input, reveal, and import

Recovery phrases, private keys, and Web3 V3 keystores are entered and revealed exclusively on native `FLAG_SECURE` screens with bounded reveal timeouts and buffer wiping on exit. Recovery phrases are never copyable.

#### Android clipboard

Private-key creation and reveal screens allow explicit user-initiated **Copy** with Android sensitive-clipboard marking; Wren attempts to clear its own clipboard entry when leaving the screen. See [Recovery and private keys](SAFETY.md#recovery-and-private-keys).

## Persistence

- **Public SQLite:** Accounts, networks, custom tokens, contacts, WalletConnect sessions, durable transaction outbox/activity, and observed approvals.
- **Native encrypted vault:** Hardware-backed keystore envelope (`crates/wren-core`) storing seeds and private keys, reconciled against public account metadata on startup.

### Settings export and diagnostics

Settings export writes plaintext preferences only (networks, contacts, display/privacy preferences) — never secrets or session keys. Diagnostics summarize non-sensitive runtime and capability status.
