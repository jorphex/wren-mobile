# ADR 0009: EIP-7702 awareness and revocation boundary

## Status

First-hop delegation awareness is a public configured-RPC observation only. Wren does not expose an
EIP-7702 authorization signer, revocation action, type-4 transaction builder, native review,
submission path, or WalletConnect capability. Revocation remains design-only behind future
independent literal-false gates.

## Decision

Wren recognizes only the exact 23-byte delegation indicator `0xef0100 || address`. An awareness read
may expose the first delegate and inspect that delegate's code once at the same canonical block. It
never follows a second indicator: EIP-7702 execution resolves only the first pointer, and recursive
interpretation would invent behavior the protocol does not provide. Empty delegate code remains
ambiguous because the target may be a precompile. Configured RPC evidence is not an audit, trust
claim, or signing capability.

Ordinary native-transfer and contract-call review may warn when a recipient or target has a
delegation indicator. The existing rule that a transaction signer must have empty code remains in
force. A delegated EOA can originate transactions at protocol level, but relaxing that rule would
change Wren's signer and simulation model and is not implied by awareness.

Revocation, if implemented, is a dedicated EIP-2718 type-4 profile. It must not reuse or relabel the
type-2 native-transfer, contract-call, ERC-20, WalletConnect-call, or Earn profiles. The only admitted
authorization sets the selected software account's delegate to the zero address. The outer
transaction is self-funded and uses that same account as sender and destination with zero value,
empty calldata, and an empty access list. It contains exactly one authorization and no dapp-supplied
delegate, relayer, paymaster, call, or capability.

For a current account nonce `n`, the outer transaction nonce is `n`, the authorization nonce is
`n + 1`, and the expected nonce after a valid self-revocation is `n + 2`: the protocol increments the
outer sender before processing the authorization, then increments the authorization authority.
Preparation must bind the exact account, chain, ordered RPC fingerprint, current delegation,
delegate-code observation, balance, pending/latest nonce equality, fees, canonical block, successful
simulation, and short expiry. All authority and code evidence is reread immediately before native
review and again before finalization.

Rust must independently parse the type-4 RLP and authorization tuple, derive both signing digests,
enforce low-S signatures and the complete profile, recover the selected authority, and return only
canonical exact bytes. Android and iOS must use a dedicated review controller and independently
false-gated parser, authentication, signing, submission, and monitor entry. No generic
`signTransaction` or external authorization-list method is added.

Exact signed bytes and their locally computed hash are durably recorded before one bounded broadcast
attempt. Any post-dispatch ambiguity is `submission-uncertain`; retry can use only the identical
bytes and can never request another authorization signature. Restart, expiry, account withdrawal,
chain mutation, and lifecycle loss preserve the same one-way outbox rules as other transaction
profiles without sharing their decoders.

A successful receipt is not proof that delegation was cleared. EIP-7702 processes authorization
tuples before transaction execution, and those code changes are not rolled back when the outer call
fails. Wren may say `delegation cleared` only after canonical receipt/reorg reconciliation and a
block-hash-bound `eth_getCode` read shows empty account code under the exact current configuration.
Receipt status and clearance status remain separate; a failed receipt can still accompany a cleared
delegation. Until that read is available and sufficiently confirmed, the terminal copy is
`clearance unverified`, never success.

## Remaining implementation and enablement gates

- Add a strict type-4 Rust analyzer/finalizer plus versioned C, JNI, and Swift bridges.
- Add dedicated Android/iOS review, authentication, exact signing, lifecycle, and accessibility
  tests without exposing a general authorization signer.
- Add profile-specific preflight, outbox, broadcast, restart, receipt/reorg, and no-code clearance
  state with exhaustive `n / n+1 / n+2` and exact-byte adversarial vectors.
- Qualify the complete flow on supported physical devices and configured endpoints before any
  revocation UI or capability can appear.
- Keep WalletConnect EIP-7702 authorization requests, relayers, sponsorship, modules, and delegated
  sender execution unsupported.

## References

- [EIP-7702: Set Code for EOAs](https://eips.ethereum.org/EIPS/eip-7702)
- Desktop reference: `main/transaction/eip7702.ts`, `main/eip7702/revoke.ts`, and
  `main/operationLifecycle/reconciler.ts` at reviewed commit `534b3dc3`.
