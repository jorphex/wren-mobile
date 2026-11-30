# ADR 0009: EIP-7702 awareness and revocation boundary

## Status

Android qualification only for self-revocation.

First-hop delegation awareness uses public configured-RPC observations. The isolated Android
qualification build implements dedicated self-revocation end to end. It includes exact type-4
construction, Rust two-signature analysis and finalization, native review, and a durable outbox.
It makes one bounded submission. Activity reconciles it and checks clearance independently at
a bound block.

iOS source has parity and static boundary coverage. Its build remains pending. Wren has no
general authorization signer or WalletConnect EIP-7702 capability.

See [build gates](../QUALIFICATION.md#physical-device-qualification).

## Decision

Recognize only the exact 23-byte indicator `0xef0100 || address`. An awareness read may show the
first delegate and read its code once at the same canonical block. Never follow a second indicator. EIP-7702
execution resolves only the first pointer. Empty delegate code is ambiguous because the
target may be a precompile. Configured-RPC evidence grants no audit, trust, or signing authority.

Native-transfer and contract-call review can warn about delegation at a recipient or target.
Keep the rule that a signer must have empty code. A delegated EOA can originate a transaction
under the protocol. Allowing it here would change Wren's signer and simulation model.

Use a dedicated EIP-2718 type-4 profile for revocation. Keep it distinct from type-2 native
transfer, contract-call, ERC-20, WalletConnect-call, and Earn profiles.

- Admit only an authorization setting the selected software account's delegate to the zero
  address.
- Use that account as both sender and destination. The outer transaction is self-funded with
  zero value, empty calldata, and an empty access list.
- Include exactly one authorization. Exclude dapp-supplied delegates, relayers, paymasters,
  calls, and capabilities.

For current nonce `n`, use `n` for the outer transaction and `n + 1` for the authorization.
Expect `n + 2` after valid revocation. The protocol increments the sender before processing the
authorization, then increments the authorization authority.

Bind preparation to the exact viewed and selected account, chain, ordered RPC fingerprint,
current delegation, and delegate-code observation. Require balance, pending and latest nonce
equality, fees, a canonical block, successful simulation, and short expiry. The endpoint must
support a bounded state override that simulates the zero-value self-call with account code
cleared.

Reread authority and code immediately before native review. After device-owner authentication,
check the exact selected signer and configuration again. Check delegation, delegate-code hash,
pending nonce, fee balance, and chain before admitting signed bytes to the durable outbox.

Rust independently parses type-4 RLP and the authorization tuple. It derives both digests,
enforces the complete profile and low-S signatures, recovers the selected authority, and
returns only canonical exact bytes. Android and iOS must use a dedicated review controller
and independently false-gated parser, authentication, signing, submission, and monitor entry.
Do not add generic `signTransaction` or external authorization-list methods.

Persist exact signed bytes and their local hash before one bounded broadcast attempt.
Any post-dispatch ambiguity becomes `submission-uncertain`. Retry only identical bytes.
Never request another authorization signature in a retry. Keep the same one-way outbox
rules for restart, expiry, account withdrawal, chain mutation, and lifecycle loss. Use
decoders specific to this profile.

## Consequences

A successful receipt alone cannot prove code clearance. EIP-7702 processes authorizations
before transaction execution. An outer call failure does not roll back those code changes.
A failed receipt can accompany cleared delegation.

Track receipt and clearance status separately. Show `delegation cleared` only when both
checks pass.

- Reconcile the canonical receipt and any reorg.
- Use `eth_getCode` at the bound block hash and under the exact current configuration to
  confirm that account code is empty.

Until that read is available and sufficiently confirmed, show `clearance unverified`.

## Gates

- Build and run the iOS implementation with XCTest before considering iOS capability exposure.
- Qualify the full Android flow on supported physical devices and representative configured
  endpoints. Cover state-override simulation and biometric and device-credential cancellation.
- Also cover background and capture interruption, restart recovery, nonce contention, receipt
  reorg, and a failed receipt with independently cleared code.
- Keep distribution JS and native gates false until a separate enablement change reviews the
  qualification evidence.
- Keep WalletConnect EIP-7702 authorization requests, relayers, sponsorship, modules, and
  delegated sender execution unsupported.

## References

- [EIP-7702: Set Code for EOAs](https://eips.ethereum.org/EIPS/eip-7702)
- Desktop reference at reviewed commit `534b3dc3` in `main/transaction/eip7702.ts`,
  `main/eip7702/revoke.ts`, and `main/operationLifecycle/reconciler.ts`.
