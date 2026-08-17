# Architecture

## System boundary

Wren Mobile owns accounts, public wallet state, approvals, RPC routing, WalletConnect sessions, and
the native vault on one device. Desktop Wren and Wren Companion are neither clients nor authorities.
There is no migration or synchronization protocol between the products.

## Layers

```text
React Native UI
  -> application use cases and review queue
    -> pure Wren domain rules
      -> ports: vault | WalletConnect | RPC | public persistence | lifecycle
        -> adapters: native vault | WalletKit | JSON-RPC | SQLite | iOS/Android
```

- **Domain** contains platform-free parsing, normalization, limits, risk classification, immutable
  review snapshots, and state transitions.
- **Application** owns use cases and coordinates adapters. It never accepts renderer/UI claims for
  the account, chain, target, calldata, signing method, or reviewed bytes.
- **Adapters** contain SDK and platform behavior. SDK objects and errors do not cross into domain
  types.
- **UI** renders application-owned snapshots and returns only bounded user decisions.

## WalletConnect request path

1. WalletKit receives a proposal or request and identifies the session topic and peer metadata.
2. The transport adapter validates shape, expiry, namespace, chain, account, and allowed method.
3. The application normalizes the request into a Wren domain request with a stable local identity.
4. The selected RPC supplies bounded, untrusted evidence such as fees, balances, code, traces, and
   simulation results.
5. The application freezes the exact review snapshot and presents it to the UI.
6. On approval, the application rechecks session, account, chain, method, expiry, lifecycle, and
   snapshot identity before invoking the vault.
7. The vault signs the exact reviewed bytes. The application broadcasts when the method requires
   it and settles the WalletConnect response at most once.

Session proposals grant only the intersection of dapp requests and Wren-supported EIP-155 chains,
methods, events, and accounts. Peer metadata is a label and risk signal, not authenticated identity
unless independently verified. Session topics are opaque identifiers and must never appear in
production logs.

## Vault boundary

The vault is a typed native module with Swift and Kotlin adapters around one reviewed cryptographic
core where practical. JavaScript receives public addresses, capabilities, status, and signatures;
it does not receive seeds or private keys.

Seed generation, import fields, recovery display, password processing, key derivation, and secret
buffer clearing belong to native-owned views or native calls designed not to copy secrets into
React state. Biometrics authorize access to a device-bound wrapping key; they do not replace the
user's recovery material. Backgrounding, screen lock, capture risk, timeout, biometric-set changes,
and vault errors lock or fail closed.

## Persistence

| Data                                                  | Store                      | Rule                                                |
| ----------------------------------------------------- | -------------------------- | --------------------------------------------------- |
| Accounts, chains, contacts, activity, operation state | SQLite                     | Public state only; validate on read and migration   |
| WalletConnect protocol/session state                  | WalletKit storage adapter  | No wallet seeds, private keys, or vault credentials |
| Encrypted vault and device-bound wrapping material    | Native protected storage   | Non-exportable wrapping key where supported         |
| Plaintext seed/private key                            | Native transient memory    | Never persisted; clear after use or lock            |
| RPC and simulation evidence                           | Bounded public persistence | Evidence only; never treated as authoritative       |

## Platform boundary

Shared TypeScript implements product behavior. `.ios.ts` and `.android.ts` files or native modules
are reserved for lifecycle, secure input/display, biometrics, protected storage, deep links, backup,
and other genuinely different platform behavior. iOS and Android retain separate signing, build,
store submission, and real-device qualification pipelines.
