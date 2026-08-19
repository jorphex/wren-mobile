# Trezor-first external signer design

Status: design only. No dependency, account type, transport, signing method, capability, or gate is
enabled by this document.

## Decision

The first mobile hardware signer should be Trezor through the vendor-supported React Native
boundary, not a Wren-owned USB stack. Current Trezor Connect documentation directs React Native
applications to `@trezor/connect-mobile`, which hands requests to Trezor Suite by deep link. Direct
Android USB can be evaluated later as a separately qualified transport; it must not silently replace
or fall back from the Suite-mediated path.

Desktop Wren remains behavior precedent, not reusable runtime code. Its Trezor Connect 9.7.3 path
supports address display, personal messages, EIP-712, and EIP-1559 transaction signing, physically
qualified Safe 7 USB and Model One with documented limits, and rejects unsupported type-1
transactions rather than rewriting them. Mobile must preserve those fail-closed principles while
using the current mobile transport contract.

Primary references:

- [Trezor Connect package guidance](https://github.com/trezor/trezor-suite/blob/develop/packages/connect/README.md)
- [Trezor Ethereum firmware/capability matrix](https://github.com/trezor/trezor-suite/blob/develop/packages/connect/src/data/config.ts)
- Desktop Wren [hardware support](/home/j/projects/wren/HARDWARE_SUPPORT.md) and
  [`main/signers/trezor`](/home/j/projects/wren/main/signers/trezor)

## Boundary

Add a new external-signer adapter behind an application-owned port. It is neither a native vault
implementation nor a source of account, chain, preflight, simulation, or submission authority.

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

All requests are exact, bounded, immutable application snapshots. The adapter accepts no RPC URL,
remote metadata, contact label, risk decision, simulation claim, or broadcast callback. Vendor SDK
objects, transport errors, and deep-link payloads never cross the adapter. One adapter instance owns
one serialized address-or-sign operation at a time; it is never shared with another SDK consumer.

## Authority and verification

1. First-milestone account admission accepts only `m/44'/60'/account'/0/0`, with `account` in
   `0..9`; account 0 is first and account N requires N-1 already admitted. Arbitrary manual paths,
   address indexes other than 0, gaps, alternate coin types, and coin/path strict-safety warnings
   fail rather than falling back. It calls address display with `showOnTrezor: true`, requires
   returned address and `serializedPath` to equal the request, and makes the user compare the full
   address on-device. Persist only public address, exact path, signer type, and timestamps. Connect's
   Ethereum address result does not prove a stable device/passphrase identifier, so none is stored
   or used as authority. A standard or passphrase wallet is recognized only by deriving the expected
   address again at the same path.
2. The existing Wren review remains authoritative. A Trezor screen is a second independent review,
   not a replacement for Wren's bounded parser, policy, warnings, or acknowledgements.
3. Immediately before dispatch, revalidate the exact operation authority, request expiry,
   lifecycle, outbox row, and reviewed bytes. Wallet-owned transfer/call flows revalidate their
   selected chain/config. WalletConnect personal/EIP-712 flows instead re-admit the exact live
   session, approved account, chain, method, and request identity. The callback ID is only local
   correlation and a denial-of-service surface—not a capability, authenticator, or approval.
4. After return, independently recover every message/typed-data signer. For transactions, rebuild
   canonical signed type-2 bytes from the exact reviewed unsigned transaction plus returned
   signature, then require chain, nonce, fees, gas, destination, value, calldata, access list, hash,
   low-S form, and recovered signer equality. Vendor success is not sufficient evidence.
5. Persist signed evidence through the existing profile-aware outbox before it can reach submission.
   Hardware signing never broadcasts. Submission remains a separate explicit authority.

## Lifecycle and deep-link rules

- Wren registers one dedicated exact callback route, separate from ordinary Expo Router handling.
  Before passing anything to the SDK, it applies length-first bounds to the URL, correlation ID,
  and encoded response; requires the exact scheme, host, path, query-key set, and locally pending
  ID; and rejects every other initial/linking URL. General navigation URLs are never passed to
  `handleDeeplink`. A malformed callback must not trigger the SDK's resolve-all failure path.
- Before `openURL`, the serialized operation records a phase/generation and samples Wren active and
  uncaptured state. Wren cannot source-authenticate a background notification or observe capture
  inside Suite, so the interval after successful dispatch is explicitly inside Suite's trust
  boundary. On return, Wren requires a matching generation, active/not-captured state, unchanged
  operation authority, and exactly one locally correlated callback before independently verifying
  the signer and signed bytes. Extra Wren-observable transitions cancel fail-closed.
- Process death leaves the durable review interrupted and unsigned unless a future schema adds an
  explicit external-signer recovery state. The first implementation does not: a cold-start callback
  is consumed and rejected without feeding it to the SDK, and restart requires a fresh review.
- Cancellation is best effort at the transport but authoritative locally. A late signature is
  discarded and cannot revive a terminal operation. `TrezorConnect.cancel()` is SDK-global, so
  `cancel(operationId)` first exact-matches the sole locally owned operation and only that serialized
  adapter may invoke it.
- Only one Trezor address admission or signing operation may own the SDK/handoff at a time. Exclusion
  also covers native signing, backup, deletion, and other sensitive flows.

## Compatibility profile

First milestone, after qualification:

- Android Trezor Safe 7 and current production firmware: address display, `personal_sign`, exact
  EIP-712 V4, native-transfer type-2, and single-contract-call type-2.
- iOS Trezor Safe 7 requires its own Bluetooth/Suite qualification before support. Other Trezor
  models are view-only in Suite on iOS and are not signer candidates.
- Model One is Android-only and address/personal-message first, and only if the pinned
  Connect-mobile deep-link method is physically proven. Suite device connectivity alone does not
  prove Connect method support. EIP-712 remains unavailable until hash-only device presentation and
  the exact firmware matrix are qualified.
- Mainnet and Sepolia only for transaction signing, matching current mobile preflight policy.
- Type-2 only. Type-1, legacy fallback, transaction rewriting, blind hash signing, Wren-owned USB or
  Bluetooth, batch calls, token sends, Permit2, DAI permits, and arbitrary WalletConnect transaction
  methods remain unavailable. Desktop's `londonToLegacy` compatibility rewrite is specifically not
  ported.

Trezor's current Connect matrix lists EIP-1559 from Model One firmware 1.10.4 / touchscreen firmware
2.4.2 and EIP-712 from 1.10.5 / 2.4.3. These are minimum capability signals, not Wren support claims;
release support requires the exact package, Suite, device, firmware, Android, and Wren artifact to
pass qualification.

## Privacy and errors

The user must be told that opening Suite exposes timing, method, coin/path, full request payload, app
metadata, and callback data to Suite, OS link dispatch, and any handler the OS allows to intercept
the route. Define strict pre-dispatch caps for the fully percent-encoded outbound URI and inbound
callback—not only decoded personal/EIP-712 payload caps. Prefer a verified App/Universal Link; if a
claimable custom scheme remains, interception/confidentiality risk is a pre-enable decision. Never
log, analyze, breadcrumb, or persist either URI or callback. Wren must not send configured RPC
endpoints, account history, contact labels, peer metadata, notes, or unrelated addresses. Persist and
display only coarse errors: unavailable, rejected, disconnected, incompatible firmware, wrong
account/passphrase, invalid result, expired, or interrupted. Never persist or log vendor error text,
device features/labels/serial-like identifiers, signatures, or raw transactions.

## Persistence and capability model

Hardware accounts require a separate exact constructor and public SQLite row; they are neither
watch accounts nor seed/private-key vault children. The row binds canonical address/path and signer
profile without a vault ID, wrapping key, secret-backup marker, or native-envelope foreign key.
Deletion first withdraws WalletConnect and in-flight review authority, then removes only the local
public descriptor; it does not erase device state or on-chain history.

The profile-aware outbox needs a migration that records external-signer provenance without widening
native-vault request validators or backup-pending rules. External execution is a separate application
path. WalletConnect advertisement is gated by method, account profile, platform/device/firmware
qualification, and current operation authority—not merely by “not watch-only.” No hardware public
descriptor enters secret backup/export until a distinct authenticated profile-backup policy exists.

## Implementation and qualification gates

Implementation remains blocked until all are true:

1. Pin and audit the exact packed stable `@trezor/connect-mobile` release compatible with Expo
   57/React Native (stable is currently 9.7.3; v10 is prerelease/moving);
   verify its Android manifest, intents, permissions, package visibility, deep-link origin, storage,
   telemetry, URI construction, resolve-all error behavior, and SDK-global cancellation. Do not
   design against an unpinned moving API.
2. Add a profile-discriminated hardware account schema and atomic repository migration; imports,
   deletion, backup/export policy, passphrase identity, and device rebinding must be explicit.
3. Add exact domain/port/adapter contract tests, malicious callback tests, restart/lifecycle races,
   signature and transaction known-answer vectors, no-broadcast source checks, and SDK emulator
   integration without valuable accounts.
4. Qualify a release Android artifact on physical Safe 7 hardware: discovery, full address display,
   passphrase separation, approve/reject/cancel, disconnect/reconnect, app switch, lock/background,
   process death, personal signing, EIP-712, both type-2 profiles, signer recovery, outbox durability,
   and zero automatic broadcast.
5. Separately qualify the release iOS artifact on a physical Safe 7 through Suite Bluetooth. Model
   One signing remains Android-only unless Connect-mobile's exact method flow is physically proven.
6. Keep all production capability gates literal false until the audit and physical evidence are
   recorded. Ledger or direct USB work starts only as a separate transport/qualification milestone.
