# Threat model

## Scope and assets

Wren Mobile is a standalone self-custodial EVM wallet. Protect seeds, private keys, vault
credentials, signatures, and approval intent. Also protect WalletConnect sessions, account
and contact data, RPC settings, reviewed payloads, operation state, recovery, and release integrity.

This model excludes a compromised OS, rooted or jailbroken device, equally privileged
debugger, or broken firmware. It also excludes a malicious maintainer or signing account,
physical coercion, vulnerable contracts, and dishonest RPC results. A user may still
approve deceptive content that Wren displays accurately.

## Trust boundaries

- The native vault alone owns secret storage, derivation, and signing.
- The application and domain alone own request admission, review snapshots, and approval state.
- Treat React Native input and presentation as untrusted. It cannot select or change signing bytes.
- Treat the WalletConnect peer, relay, transport, and metadata as untrusted.
- Treat configured RPC and external data as untrusted sources that can observe private activity.
- Validate SQLite and WalletKit public state on read. An attacker can modify it.
- Qualify build and store signing and supply chains independently per OS.

## Required invariants

- Before vault access, reject malformed, unsupported, unapproved, expired, or replayed requests.
  Reject the wrong account, chain, or session at the same boundary.
- Bind approval to immutable request identity and the exact signing payload. Recheck it just
  before signing and before responding.
- Settle each request once. Cancellation, expiry, disconnect, background lock, or removal of
  the account or chain invalidates pending authority.
- Never log request payloads, messages, typed data, transaction calldata, session topics, pairing
  URIs, signatures, vault results, seeds, keys, or credentials.
- Never place seed or private-key plaintext in JavaScript state, Async Storage, SQLite, clipboard,
  screenshots, notifications, analytics, crash reports, or backups.
- Biometrics authorize local access. Recovery requires the user's recovery material. Biometric
  changes must not silently destroy the only recoverable wallet copy or weaken access control.
- Treat simulation, traces, prices, token metadata, WalletConnect metadata, and RPC responses as
  fallible claims. Distinguish evidence failure from safe execution in review.
- Require a separately reviewed policy before remotely supplied executable code, arbitrary
  remote artwork, telemetry, or production OTA updates enter signing.

## Mobile-specific risks to qualify

- Background snapshots, screen recording, clipboard managers, keyboards, accessibility services,
  notification previews, deep-link confusion, task restoration, and process death.
- iOS Keychain persistence and backup behavior. Android backup, restore, and Keystore invalidation.
- Weak or newly enrolled biometrics, passcode removal, lockout, device migration, uninstall and reinstall,
  and OS upgrade.
- WalletConnect proposal expansion, stale sessions, expiry, relay loss, duplicate delivery,
  malicious metadata, chain or account mismatch, and redirect or deep-link hijacking.
- Dependency compromise, native build drift, signing credential loss, and store artifact mismatch.

This document describes intended controls. See [Safety](docs/SAFETY.md) for the current test build.
