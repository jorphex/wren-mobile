# ADR 0010: Wallet-call preparation and status boundary

## Status

The pure EIP-5792 request and status domains plus an isolated durable status store are implemented as
non-authorizing foundations. WalletConnect does not advertise, parse, answer, review, sign, submit,
or display `wallet_sendCalls`, `wallet_getCallsStatus`, `wallet_showCallsStatus`, or
`wallet_getCapabilities`. No bundle can exist in production while the independent qualification
gates remain false.

## Decision

Wren's first wallet-call profile is EIP-5792 version `2.0.0` with
`atomicRequired: false`. It accepts one to four ordered same-chain calls, each with a nonzero target,
at most 768 calldata bytes, and at most 3,072 calldata bytes in aggregate. Contract creation,
paymasters, account abstraction, authorization lists, arbitrary required capabilities, generic
`eth_sendTransaction`, and atomic or contiguous execution guarantees are unsupported.

The request is admitted only under an exact live WalletConnect topic, selected checksummed account,
approved CAIP-2 chain, request identity, session/request expiry, and at most 15-minute review
lifetime. Optional capability objects may contain untrusted payload, but Wren reads only enough own
data descriptors to establish `optional: true`, records only the bounded capability names in the
ephemeral intent, and grants or interprets none of them. Any unknown non-optional capability fails
closed.

Non-atomic means calls may eventually be executed as separate transactions in request order. A
single approval must disclose that an earlier call can succeed even when a later call fails. Wren
must not send any call after rejection. Each future call independently rebuilds fresh selected
account, chain, fee, balance, target-code, simulation, nonce, and expiry evidence and uses a distinct
native transaction profile; a bundle is never promoted into one opaque generic transaction.

The bundle identifier is either the exact valid app-provided ID or unpredictable wallet-generated
bytes. It is unique within the topic and sender scope and is durably reserved before any future
`wallet_sendCalls` success response. Status lookup is scoped by topic, account, and CAIP chain;
cross-scope lookup is indistinguishable from an unknown ID. The bounded store retains only the ID,
scope, call count, timestamps, and status code. It never stores calls, calldata, values, requester
metadata, capability payloads, endpoint details, or secrets.

Until an execution layer can durably retain the standard's exact receipt subset, status represents
only EIP-5792 `100` (pending) and `400` (offchain failure), always with `atomic: false`. It never
returns `200`, `500`, or `600`: each describes onchain evidence and would require receipts (for
non-atomic batches, all included transactions' receipts in onchain inclusion order). The 24-hour
availability recommendation is a maximum retention boundary, not a promise of background
monitoring. A future execution layer may add only the standard's bounded, revalidated receipt subset;
it must never expose unrelated logs or remote transaction fields.

Crash safety is split deliberately. The existing WalletConnect request journal provides exact
JSON-RPC response replay and prevents a second review. The status store owns bundle identity and
outcome. Persist-before-response ordering prevents a crash from returning an ID that cannot be
looked up. Revocation and account withdrawal fence queued work and make retained cross-scope IDs
opaque.

No Activity bundle row or disabled review surface appears while execution is impossible. Dormant
infrastructure must not imply a shipped feature. Session method advertisement and request parsing
remain byte-pinned to the existing account/personal-sign/EIP-712 set until all wallet-call review,
native signing, per-call outbox, sequential submission, partial-result, restart, and device gates are
separately qualified.

## Remaining implementation and enablement gates

- Add a dedicated application coordinator that re-admits topic/account/chain/expiry before review,
  before each call, and before settlement.
- Add a full-screen native bundle review with all calls disclosed, explicit non-atomic warning,
  failed-simulation acknowledgements, 2x text reflow, TalkBack order, and lifecycle cancellation.
- Add per-call exact transaction profiles, durable outbox association, sequential submission, and
  partial/uncertain recovery without automatic retry or re-signing.
- Add receipt-subset reconciliation and status response settlement without leaking another topic or
  account's existence.
- Qualify the complete path on supported physical devices before enabling or advertising any of the
  four methods.

## References

- [EIP-5792: Wallet Call API](https://eips.ethereum.org/EIPS/eip-5792)
- Desktop presentation/lifecycle reference at reviewed commit `534b3dc3`; desktop call-count,
  payload, Electron, Node, and origin-permission mechanics are not mobile authority.
