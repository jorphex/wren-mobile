# Threat model

## Scope and assets

Wren Mobile is a standalone self-custodial EVM wallet. Protected assets include seeds, private keys,
vault credentials, signatures, approval intent, WalletConnect sessions, account and contact data,
RPC configuration, reviewed payloads, operation state, recovery flows, and release integrity.

The model does not claim protection from a compromised operating system, rooted/jailbroken device,
debugger with equivalent privilege, malicious maintainer or signing account, physical coercion,
broken device firmware, vulnerable contracts, dishonest RPC results, or a user approving deceptive
but accurately displayed content.

## Trust boundaries

- **Native vault:** sole authority for secret storage, derivation, and signing.
- **Application/domain:** sole authority for request admission, review snapshots, and approval state.
- **React Native UI:** untrusted presentation/input surface; cannot select or alter signing bytes.
- **WalletConnect peer and relay:** untrusted request transport and metadata source.
- **Configured RPC and external data:** untrusted, privacy-observing evidence providers.
- **SQLite and WalletKit storage:** attacker-modifiable public state that must be validated on read.
- **Build and store distribution:** supply-chain and signing boundary qualified independently per OS.

## Required invariants

- Reject malformed, unsupported, unapproved, expired, replayed, wrong-account, wrong-chain, and
  wrong-session requests before vault access.
- Bind approval to an immutable request identity and exact signing payload; recheck it immediately
  before signing and before responding.
- Settle each request once. Cancellation, expiry, disconnect, background lock, or account/chain
  removal invalidates pending authority.
- Never log request payloads, messages, typed data, transaction calldata, session topics, pairing
  URIs, signatures, vault results, seeds, keys, or credentials.
- Never place seed or private-key plaintext in JavaScript state, Async Storage, SQLite, clipboard,
  screenshots, notifications, analytics, crash reports, or backups.
- Treat biometrics as local authorization, not recovery. Biometric changes must not silently destroy
  the only recoverable wallet copy or weaken access control.
- Treat simulation, traces, prices, token metadata, WalletConnect metadata, and RPC responses as
  fallible claims. The review UI distinguishes evidence failure from safe execution.
- No remotely supplied executable code, arbitrary remote artwork, telemetry, or production OTA
  update path enters the signing interface without a separately reviewed policy.

## Mobile-specific risks to qualify

- Background snapshots, screen recording, clipboard managers, keyboards, accessibility services,
  notification previews, deep-link confusion, task restoration, and process death.
- iOS Keychain persistence and backup behavior; Android backup/restore and Keystore invalidation.
- Weak or newly enrolled biometrics, passcode removal, lockout, device migration, uninstall/reinstall,
  and OS upgrade.
- WalletConnect proposal expansion, stale sessions, request expiry, relay loss, duplicate delivery,
  malicious metadata, chain/account mismatch, and redirect/deep-link hijacking.
- Dependency compromise, native build drift, signing credential loss, and store artifact mismatch.

This document describes intended controls, not completed implementation or an independent audit.
