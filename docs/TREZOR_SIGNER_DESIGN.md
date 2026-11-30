# Trezor-first external signer design

This is a design proposal. Wren has yet to add the dependency, account type, transport,
signing methods, capabilities, or gates.

## Decision

Use `@trezor/connect-mobile` for the first external signer. The Connect guide recommends
this package for React Native. It sends requests to Trezor Suite by deep link. Direct Android
USB needs separate qualification. Never use it as a substitute or fallback for Suite. The
first milestone excludes a Wren-owned USB stack.

Use Desktop Wren as a behavioral reference. Keep its runtime code out of Mobile. Desktop Connect
9.7.3 supports address display, personal messages, EIP-712, and EIP-1559 signing. Desktop physical
qualification covered Safe 7 over USB and Model One within documented limits. Preserve fail-closed
review. Reject unsupported type-1 transactions without rewriting them.

- [Trezor Connect package guidance](https://github.com/trezor/trezor-suite/blob/develop/packages/connect/README.md)
- [Trezor Connect firmware support by model](https://github.com/trezor/trezor-suite/blob/develop/packages/connect-core/src/data/config.ts)
- Out-of-repo Desktop Wren references are `HARDWARE_SUPPORT.md` and `main/signers/trezor`.

## Boundary

Put the external-signer adapter behind an application-owned port outside the native vault.
The adapter grants no account, chain, preflight, simulation, or submission authority.

```ts
type ExternalSignerAccount = Readonly<{
  id: `hardware:trezor:${string}`;
  type: "trezor";
  address: string;
  derivationPath: string;
}>;

interface ExternalSignerPort {
  deriveAndDisplayAddress(request: AddressRequest): Promise<AddressEvidence>;
  signPersonalMessage(request: PersonalSignRequest): Promise<SignatureEvidence>;
  signEip712V4(request: Eip712V4Request): Promise<SignatureEvidence>;
  signType2Transaction(
    request: Type2TransactionRequest,
  ): Promise<SignedTransactionEvidence>;
  cancel(operationId: string): void; // local match; the serialized adapter owns SDK-global cancel
}
```

Pass exact, bounded, immutable snapshots from the application. Exclude RPC URLs, remote
metadata, contact labels, risk decisions, simulation claims, and broadcast callbacks. Keep SDK
objects, transport errors, and deep-link payloads inside the adapter. Each instance handles
one address or signing operation at a time. Never share it with another SDK consumer.

## Authority and verification

1. Admit only addresses at `m/44'/60'/account'/0/0` with `account` in `0..9`. Start at 0 and
   require N-1 before N. Reject manual paths, nonzero address indexes, gaps, alternate coin
   types, and strict coin or path warnings. Never fall back.
2. Call address display with `showOnTrezor: true`. Require returned address and
   `serializedPath` to match the request. Ask the user to compare the full address on the
   device. Store only public address, exact path, signer type, and timestamps.
3. Persist and trust no device or passphrase identifier from the address result. Recognize a
   standard or passphrase wallet only by deriving the expected address again at the same path.
4. Apply Wren's bounded parser, policy, warnings, and acknowledgments. Require that review
   as the authority. The device screen provides a second independent review.
5. Just before dispatch, revalidate exact operation authority, expiry, lifecycle, outbox row,
   and reviewed bytes. Wallet-owned transfers and calls revalidate selected chain and
   configuration. WalletConnect personal and EIP-712 re-admit the exact live session,
   approved account, chain, method, and request identity. Use the callback ID only to match
   a response locally. An attacker can use it to disrupt the operation.
6. On return, independently recover every message or typed-data signer. Independently re-derive
   canonical signed type-2 bytes from the exact reviewed unsigned transaction and returned
   signature. Require equality for chain, nonce, fees, gas, destination, value, calldata,
   access list, hash, low-S form, and recovered signer. Vendor success alone is insufficient.
7. Persist signed evidence in the profile-aware outbox before submission. Hardware signing
   never broadcasts. Submission requires its own explicit authority.

## Lifecycle and deep-link rules

- Register one dedicated callback route outside ordinary Expo Router handling. Bound URL,
  correlation ID, and encoded response lengths first. Require the exact scheme, host, path,
  query keys, and locally pending ID. Reject every other initial or linking URL. Keep general
  navigation away from `handleDeeplink`. Reject malformed callbacks before SDK resolve-all.
- Before `openURL`, record phase and generation. Sample Wren's active and uncaptured state.
  Treat the interval after successful dispatch as Suite's trust boundary. Wren cannot
  authenticate the source of a background notification or observe capture inside Suite.
- On return, require a matching generation, active and uncaptured state, unchanged authority,
  and exactly one locally correlated callback. Then independently verify signer and signed
  bytes. Extra transitions observable by Wren cancel and fail closed.
- If the process dies, leave the persisted review interrupted and unsigned. Recovery would
  require a new external-signer state in the schema. On cold start, consume and reject
  callbacks before passing them to the SDK. Require a fresh review after restart.
- Transport cancellation is best effort. Local cancellation is authoritative. Discard late
  signatures so terminal operations stay terminal. `TrezorConnect.cancel()` is SDK-global.
  Only the serialized adapter calls it after `cancel(operationId)` matches its sole operation.
- Allow only one Trezor admission or signing operation during SDK handoff. Until that
  operation ends, block native signing, backup, deletion, and other sensitive flows.

## Compatibility profile

The first milestone requires qualification for each supported profile.

- For Android Safe 7 on production firmware, support address display, `personal_sign`, exact
  EIP-712 V4, and type-2 native transfers and single contract calls.
- For iOS Safe 7, qualify Bluetooth and Suite separately before support. Other Trezor models
  remain view-only in Suite on iOS and outside the signer profile.
- Model One is Android-only and starts with address and personal message support. First prove
  the exact pinned Connect-mobile deep-link method on hardware. Suite connectivity alone
  cannot prove method support. Qualify hash-only device presentation and the exact firmware
  matrix before EIP-712.
- Limit transaction signing to Mainnet and Sepolia with the mobile preflight policy.
- Use type-2 only. Exclude type-1, legacy fallback, rewriting, blind hash signing, Wren-owned USB
  or Bluetooth, batch calls, token sends, Permit2, DAI permits, and arbitrary WalletConnect
  transaction methods. Exclude Desktop's `londonToLegacy` rewrite.

The Connect matrix lists EIP-1559 from Model One firmware 1.10.4 and touchscreen firmware
2.4.2. It lists EIP-712 from 1.10.5 and 2.4.3. These are minimum capability signals. Qualify
the exact package, Suite, device, firmware, Android, and Wren artifact before claiming support.

## Privacy and errors

Tell the user what opening Suite exposes. Suite, OS link dispatch, and any permitted
interceptor can see timing, method, coin and path, full request payload, app metadata, and
callback data.

Limit the fully percent-encoded outbound URI and the inbound callback before dispatch.
Limit decoded personal and EIP-712 payloads too. Prefer a verified App or Universal Link.
Before enabling a claimable custom scheme, decide whether to accept the interception
and confidentiality risks.

Never log, analyze, breadcrumb, or persist URIs or callbacks. Send no configured RPC
endpoints, history, contact labels, peer metadata, notes, or unrelated addresses.

Persist and show only these error categories.

- Unavailable
- Rejected
- Disconnected
- Incompatible firmware
- Wrong account or passphrase
- Invalid result
- Expired
- Interrupted

Never persist or log vendor errors, device features, labels or serial-like identifiers, signatures,
or raw transactions.

## Persistence and capability model

Use a dedicated hardware-account constructor and a public SQLite row. Hardware accounts
have their own profile, distinct from watch accounts and seed or private-key vaults.
Bind the canonical address and exact path to the profile. Exclude vault IDs, keys,
secret-backup markers, and native envelope foreign keys.

On deletion, withdraw WalletConnect and in-flight review authority first. Remove only the
local public descriptor. Device state and on-chain history stay intact.

Record external-signer provenance in the profile-aware outbox through a migration. Keep
native-vault validators and backup-pending rules narrow. Execute external profiles on a
separate application path. WalletConnect advertisement requires the method, account
profile, qualified platform, device and firmware, and current operation authority. An account
type alone grants no authority. Keep hardware descriptors out of secret backup and export
until an authenticated profile-backup policy exists.

## Implementation and qualification gates

All gates must pass before implementation can proceed.

1. Pin and audit the exact packed stable `@trezor/connect-mobile` release compatible with
   Expo 57 and React Native. The reviewed stable reference is 9.7.3. Treat v10 as a moving
   prerelease. Keep the design pinned. Verify Android manifest, intents, permissions,
   package visibility, deep-link origin, storage, telemetry, URI construction, resolve-all
   errors, and SDK-global cancellation.
2. Add a profile-discriminated hardware account schema and atomic repository migration.
   Define import, deletion, backup or export, passphrase identity, and device rebinding.
3. Test exact domain, port, and adapter contracts, malicious callbacks, and restart and
   lifecycle races. Run known-answer signature and transaction vectors. Verify no broadcast
   from the source. Test SDK emulator integration without valuable accounts.
4. Qualify a release Android artifact on physical Safe 7 hardware. Test discovery, full
   address display, passphrase separation, approve, reject, cancel, disconnect, and reconnect.
   Test app switch, lock, background, process death, personal signing, EIP-712, both type-2
   profiles, signer recovery, outbox durability, and zero automatic broadcast.
5. Qualify a separate iOS release artifact on physical Safe 7 through Suite Bluetooth.
   Model One signing remains Android-only unless the exact Connect-mobile method flow is
   physically proven.
6. Keep all production capability gates literal false until the audit and physical evidence
   are recorded. Ledger and direct USB require separate transport qualification.
