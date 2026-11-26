# ADR 0006: `personal_sign` review boundary

## Status

Android qualification only.

Advertise and admit `personal_sign` only in the isolated Android qualification build with its
exact native capability.

See [build gates](../QUALIFICATION.md#physical-device-qualification).

## Decision

The first signing method is `personal_sign`. Convert an admitted request into one immutable
review with stable identity, EIP-155 chain, selected account, and expiry. Include unverified
requester metadata, exact lower-case message bytes, safe display form, and risks. Accept
`[message, address]` and Wren's legacy `[address, message]`. Keep `eth_sign` unsupported.

Limit messages to 8 KiB and reviews to 15 minutes. Odd or invalid `0x` data, invalid Unicode,
wrong accounts, malformed metadata, and noncanonical chains fail closed. Show 32-byte or
invalid UTF-8 messages as opaque hex. Escape display controls and Unicode format characters
without changing the reviewed bytes. Treat WalletConnect peer names and URLs as labels.
They cannot prove origin.

Parse SIWE-looking text with the same exact `siwe` 3.0.0 as Desktop. Keep structured public
fields. Report malformed messages, unverified or mismatched origin, account or chain mismatch,
expiry, not-before, and future-issued risks. Native review independently parses the exact
bytes and displays equivalent claims and warnings on both platforms. Reset acknowledgments
when claim-time risks change. Recheck the current review just before signing.

Rust applies the EIP-191 personal-message prefix and Keccak-256 to the exact reviewed bytes.
Native code decodes `messageHex` and independently re-derives display encoding and baseline
risks. JavaScript supplies neither a trusted display value nor a digest.

Both native platforms stage the operation behind compile-time false gates. The public request
contains exact message hex and bounded identity, requester, chain, vault, and address fields.
Include the account's actual canonical derivation path. After authentication, recheck expiry
and derive the address. Hash and sign in one plaintext scope. Recover the signer and return
only a terminal outcome or canonical RPC signature. TypeScript independently recovers the
signer from the exact request bytes and checks the selected address.

Reconcile every validated public signer tuple from SQLite on startup. Aggregate vault IDs
for maintenance. Require the complete vault, kind, address, and path tuple to sign. One
admitted seed child grants no authority for another path.

## Consequences

Retain WalletConnect grants per EIP-155 chain. Methods and accounts cannot cross chains or
namespaces. A bounded 15-minute AsyncStorage journal stores fingerprint, reviewing state,
terminal response, and settled state. Write reviewing before native UI and the terminal
JSON-RPC response before delivery.

After a crash, deny indeterminate reviews and replay terminal responses without signing
again. Account or capability withdrawal immediately revokes affected topics. Retain durable
tombstones until WalletKit confirms removal. Cancel native work before settlement.

Wallet effects happen at most once. Response replay is idempotent. Relay delivery has no
distributed exactly-once guarantee.

## Gates

Before ordinary distribution advertises `personal_sign`, compile native code on each platform.
Qualify approval, authentication, lifecycle, and capture on real devices. Test approval,
rejection, expiry, restart, response retry, and disconnect races over a live relay. Keep the
exact personal-sign capability false until those checks pass.
