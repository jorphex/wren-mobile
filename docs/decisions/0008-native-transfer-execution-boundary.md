# ADR 0008: Native-transfer execution boundary

## Status

Android qualification only.

The domain, Rust analyzer and finalizer, versioned C/JNI bridge, crash-safe orchestration,
durable outbox, and exact-byte submission and reconciliation are implemented. Android and iOS
have independently gated review controllers. Activity derives receipt state from validated
outbox bytes.

The isolated Android qualification build can execute this profile through Send or a bounded
WalletConnect transaction with its exact native capability.

See [build gates](../QUALIFICATION.md#physical-device-qualification).

## Decision

The first executable profile is an EIP-1559 native transfer to an existing nonzero address.
It accepts no calldata, contract creation, access list, authorization list, or additional
fee semantics. Legacy and other typed transactions remain separate profiles. The dormant
legacy preflight branch cannot authorize signing.

Start approval from the minimal wallet-owned transfer request. Reread the exact admitted
signer, selected chain and RPC configuration, and contact revision. Build a fresh short-lived
preflight. Simulation and fee evidence must still be current at native signing.

JavaScript carries public provenance and exact canonical unsigned bytes. It provides no
digest or trusted decoded fields. Rust strictly parses the exact type-2 RLP, enforces the
profile, and derives the digest.

1. Native UI shows Rust-derived values. Require explicit review and every applicable warning
   acknowledgment.
2. Authenticate and rerun the analyzer. Recheck lifecycle, capture, and expiry.
3. Derive the exact admitted account, sign, and recover that account.
4. Use Rust to produce canonical signed bytes and transaction hash.

The transfer gate is independent and remains false.

Persist the exact raw transaction and locally computed hash durably before network submission.
Interrupt restored reviewing state without auto-signing. An ambiguous submission becomes
`submission-uncertain`. Reconcile or retry using only the same signed bytes. Repricing and
replacement require fresh preflight and native approval.

Generic and pinned RPC reads enforce the adapter's read-only policy. A separate broadcast
port accepts bounded canonical raw bytes, hashes them locally, and verifies the configured
chain. Its only method is `eth_sendRawTransaction`. Accept only a returned hash equal to the
local hash. Timeout and malformed or mismatched responses cannot prove rejection.

Bind enabled-chain configuration and the outbox compare-and-set atomically. Record every
post-dispatch failure as uncertain. Exact-hash reconciliation and explicit identical-byte
retry never invoke signing again.

## Consequences

Derive **Activity** details only from validated local bytes. An RPC session pinned to the
current chain can retain exact canonical receipt and block evidence. Use the first canonical
receipt to show confirmation or failure. It does not establish finality. Keep receipt displacement as
process-local reorg evidence. The observer never writes the outbox, submits, or infers
replacement from nonce movement. Bounded incoming-token observations cannot reinterpret this
profile.

Qualification-only `eth_sendTransaction` may select this profile under a separate grant,
calldata and effect review, capability, durable settlement, and broadcast policy. The
profile itself grants no WalletConnect authority. `eth_signTransaction` stays unsupported.

## Gates

- Resolve or explicitly accept the final RPC-to-signing time-of-check/time-of-use window,
  including nonce and sender-code changes.
- Compile the iOS controller and XCTest source in the macOS lane. Bundle Recursive and Fira
  Code for programmatic screens. Qualify both UIs at supported accessibility sizes.
- Qualify `eth_simulateV1`, fees, authentication, lifecycle, capture, outbox recovery, and
  ambiguous submission on supported physical devices and live endpoints.
- Keep the implemented submission adapter/service uninstantiated until the native flow and ambiguous
  submission behavior pass device/live-endpoint qualification and an explicit confirmation wiring
  change is reviewed.
