# ADR 0008: native-transfer execution boundary

## Status

Domain, strict Rust analyzer/finalizer, versioned C/JNI bridge, crash-safe application orchestration,
durable outbox, independently gated Android/iOS native review controllers, and an exact-byte
submission/reconciliation service are implemented. A privacy-minimal Activity observer derives
receipt state from validated outbox bytes. The isolated Android qualification build can execute this
profile through Send or a bounded WalletConnect transaction when the exact native capability is
present. Ordinary Android distribution and current iOS gates remain false.

## Decision

The first executable transfer profile is an EIP-1559 native-asset transfer to an existing nonzero
address. It accepts no calldata, contract creation, access list, authorization list, or additional
fee semantics. Legacy and other typed transactions remain separate future profiles; the dormant
legacy preflight branch is not signing authority.

An approval attempt starts from the minimal wallet-owned transfer request, not a retained screen
snapshot. The application rereads the exact admitted signer, selected chain and RPC configuration,
and contact revision, then constructs a wholly fresh short-lived preflight. Its simulation and fee
evidence must still be current when native signing begins.

JavaScript may carry exact public provenance and canonical unsigned transaction bytes, but it does
not supply the signing digest or trusted decoded fields. Rust strictly parses the exact type-2 RLP,
enforces this transfer profile, and derives the digest. Native UI renders the Rust-derived values,
requires explicit review and any warning acknowledgements, authenticates, reruns the analyzer,
rechecks lifecycle/capture/expiry, derives the exact admitted account, signs, recovers that account,
and asks Rust to produce the canonical signed bytes and transaction hash. The transfer gate is
independent and remains false.

Signed bytes are public but consequential. Before any future network submission, SQLite must
durably record the exact raw transaction and locally computed hash in an outbox. Restored reviewing
state is interrupted and never auto-signs. An ambiguous submission becomes
`submission-uncertain`; reconciliation or retry may use only the same signed bytes. Repricing or
replacement requires a new preflight and native approval.

Generic and pinned RPC reads enforce an adapter-owned read-only method policy. The dedicated broadcast
adapter is a separate dedicated port: it accepts bounded canonical raw bytes, computes their hash
locally, verifies the configured chain, calls only `eth_sendRawTransaction`, and accepts a returned
hash only when it equals the local hash. Transport timeout or a malformed/mismatched response never
proves rejection. The application binds enabled-chain configuration and its outbox CAS atomically,
then records every post-dispatch failure as uncertainty; exact-hash reconciliation or explicit
identical-byte retry never invokes native signing again.

Transaction activity remains separate from delivery state. It derives transaction detail only from
the locally validated signed bytes and may retain exact canonical receipt/block evidence from one
pinned current-chain read session. The first canonical receipt gives immediate confirmed/failed
feedback but does not claim chain finality. Receipt displacement is process-local reorg evidence; no observer call writes the
outbox, submits bytes, or infers replacement from nonce movement. Bounded incoming-token observations
remain a separate lossy Activity projection and never reinterpret this profile.

WalletConnect request authority is not part of this profile. Qualification-only
`eth_sendTransaction` may select it through a separate grant, calldata/effect review, capability,
durable settlement, and broadcast policy. `eth_signTransaction` remains unsupported.

## Remaining enablement gates

- Resolve or explicitly accept the final RPC-to-signing time-of-check/time-of-use window, including
  nonce and sender-code changes.
- Compile the iOS controller and its XCTest source in the macOS lane; bundle Recursive/Fira Code for
  programmatic native screens and qualify both platform UIs at supported accessibility sizes.
- Qualify `eth_simulateV1`, fee policy, authentication, lifecycle, capture, outbox recovery, and
  ambiguous submission on real supported devices and endpoints.
- Keep the implemented submission adapter/service uninstantiated until the native flow and ambiguous
  submission behavior pass device/live-endpoint qualification and an explicit confirmation wiring
  change is reviewed.
