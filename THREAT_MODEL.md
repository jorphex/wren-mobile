# Threat model

## Scope and assets

Wren Mobile is a standalone, self-custodial EVM wallet. The model protects seeds, private keys,
vault credentials, signatures, and the user's approval intent. It also covers WalletConnect
sessions, account and contact data, RPC settings, reviewed payloads, operation state, recovery,
and release integrity.

The model excludes a compromised OS, a rooted or jailbroken device, an equally privileged debugger,
and broken firmware. It also excludes a malicious maintainer or signing account, physical coercion,
vulnerable contracts, and dishonest RPC results. A user can still approve deceptive content that
Wren displays accurately.

## Trust boundaries

- Only the native vault stores secrets, derives keys, and signs.
- Only the application and domain layers admit requests, create review snapshots, and hold approval state.
- Treat React Native input and presentation as untrusted. Keep selection and modification of signing bytes
  behind the trusted boundary.
- Treat the WalletConnect peer, relay, transport, and metadata as untrusted.
- Treat configured RPC endpoints and external data sources as untrusted. They can observe private activity.
- Validate public state from SQLite and WalletKit on read. An attacker can change those records.
- Qualify build signing, store signing, and the supply chain for each OS.

## Required invariants

- Before vault access, reject malformed, unsupported, unapproved, expired, and replayed requests.
  Reject requests for the wrong account, chain, or session at the same boundary.
- Bind approval to the immutable request identity and exact signing payload. Recheck that binding
  just before signing and before responding.
- Settle each request once. Cancellation, expiry, disconnect, background lock, and removal of the
  account or chain each invalidate pending authority.
- Never log request payloads, messages, typed data, transaction calldata, session topics, pairing URIs,
  signatures, vault results, seeds, keys, or credentials.
- Keep seed and private-key plaintext out of JavaScript state, Async Storage, SQLite, screenshots,
  notifications, analytics, crash reports, and backups. Only the user's copy action on a native Android
  private-key creation or reveal screen can put secret plaintext on the clipboard.
  See [Android clipboard rules](docs/ARCHITECTURE.md#android-clipboard).
- Biometrics authorize local access. Recovery requires the user's recovery material. A biometric change must
  never silently destroy the only recoverable wallet copy or weaken access control.
- Treat simulation, traces, prices, token metadata, WalletConnect metadata, and RPC responses as
  fallible claims. Flag evidence failures in review. A failed evidence check does not prove safe execution.
- Require a separate policy review before remotely supplied executable code, arbitrary remote artwork,
  telemetry, or production over-the-air updates enter the signing path.

## Mobile-specific risks to qualify

- Background snapshots, screen recording, clipboard managers, keyboards, accessibility services,
  notification previews, deep-link confusion, task restoration, and process death.
- iOS Keychain persistence and backup behavior. Android backup, restore, and Keystore invalidation.
- Weak or newly enrolled biometrics, passcode removal, lockout, device migration, uninstall and reinstall,
  and OS upgrade.
- WalletConnect proposal expansion, stale sessions, expiry, relay loss, and duplicate delivery.
  Also qualify malicious metadata, chain or account mismatch, and hijacked redirects or deep links.
- Dependency compromise, native build drift, lost signing credentials, and mismatched store artifacts.

The invariants describe intended controls. See [Safety](docs/SAFETY.md) for the current test build.
