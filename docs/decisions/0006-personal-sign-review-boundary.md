# ADR 0006: `personal_sign` review boundary

## Status

Implemented and advertised only in the isolated Android qualification build when its exact native
personal-sign capability is true. Ordinary Android distribution and current iOS gates remain false.

## Decision

The first signing method is `personal_sign`. Domain code converts an already admitted request into
one immutable review snapshot containing its stable identity, EIP-155 chain, selected account,
expiry, explicitly unverified requester metadata, exact lower-case message bytes, safe display form,
and risks. It accepts the standard `[message, address]` order and Wren's legacy
`[address, message]` compatibility, but does not add `eth_sign`.

Messages are limited to 8 KiB and reviews to 15 minutes. Odd or invalid `0x` data, invalid Unicode,
wrong accounts, malformed metadata, and noncanonical chains fail closed. Thirty-two-byte or invalid
UTF-8 messages display as opaque hex. Display control and Unicode format characters are escaped
without changing the reviewed bytes. WalletConnect peer name and URL remain labels, never proof of
origin.

SIWE-looking text is parsed with the same exact `siwe` 3.0.0 dependency as desktop Wren. The domain
retains the structured public fields and reports malformed messages, unverified or mismatched
origin, account/chain mismatch, expiry, not-before, and future-issued risks. These domain findings do
not replace native review. Android and iOS independently parse the exact native-decoded bytes,
display equivalent claims and warnings, reset acknowledgments when claim-time risks change, and
recheck the current review immediately before signing.

Rust applies the EIP-191 personal-message prefix and Keccak-256 to the exact reviewed bytes. Native
code decodes `messageHex` and independently recomputes its display encoding and baseline risk
conditions; the domain display value is never trusted as the native decision surface. JavaScript
never supplies a digest.

Both native platforms stage the operation behind compile-time false gates. The public request
contains only exact message hex plus bounded public identity, requester, chain, vault, address, and
the account's actual canonical derivation path. Native rechecks expiry after authentication, derives
the address, hashes and signs inside one plaintext scope, recovers the signer, and returns only a
terminal outcome or canonical RPC signature. The TypeScript result decoder independently recovers
the signature against the exact request bytes and selected address.

Startup reconciliation supplies every validated public signer tuple from SQLite. Native code
aggregates vault IDs for storage maintenance but authorizes signing only when the complete vault,
kind, address, and path tuple is present; admitting one seed child never admits another path.

WalletConnect grants are retained per EIP-155 chain so methods and accounts cannot be borrowed from
another chain or namespace. A 15-minute, bounded AsyncStorage journal persists request fingerprint,
reviewing, terminal response, and settled state. It records reviewing before native UI and the
terminal JSON-RPC response before delivery. After a crash, an indeterminate review is denied rather
than relaunched; terminal responses retry without repeating signing. Account/capability withdrawal
synchronously revokes affected topics, durably tombstones them until WalletKit confirms removal,
and cancels native work before settlement. This is at-most-once wallet effect plus idempotent
response replay, not a distributed exactly-once delivery claim.

## Remaining distribution gates

Before an ordinary distribution advertises `personal_sign`, each platform still needs native
compilation, real-device approval/authentication/lifecycle/capture qualification, and live relay
testing of approval, rejection, expiry, restart, response retry, and disconnect races. Its exact
personal-sign capability remains false until those checks pass.
