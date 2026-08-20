# ADR 0011: Dormant Earn workflow boundary

## Status

The fixed mainnet action policy and pure preflight validator are implemented as non-authorizing
foundations. Earn remains visibly read-only. A separate literal-false production gate rejects before
request parsing or any database, RPC, outbox, native, signing, or broadcast access.

## Decision

Action policy is derived only from Wren's fixed local Earn catalog and admits only Ethereum mainnet.
Base and Katana remain read-only. Callers cannot provide a target, selector, calldata, spender, loss
tolerance, or arbitrary action matrix. The allowed subset is:

- ERC-4626 deposit and withdrawal for fixed direct and unlocked vault variants;
- locked yvUSD deposit, cooldown start, cooldown cancellation, and the first unlock withdrawal;
- yBOLD stake, fixed zap deposit, and fixed zap withdrawal with `maxLoss` pinned to zero.

Any token approval is a separate exact profile. A nonzero existing allowance requires a zero reset;
the following fresh observation must show zero before an exact-amount approval can be prepared. The
action is prepared only after another fresh observation shows that exact allowance. Every step is
independent and serial; no stored calldata or earlier preflight becomes authority for the next step.

Preflight evidence is short-lived and non-confirmable. It binds the selected account, checksummed
address, mainnet chain, ordered RPC configuration fingerprint, canonical block, exact allowance,
position/cooldown/capacity observations, exact-call simulation, and a final authority reread. A new
cooldown requires both `none` status and zero cooldown shares. Expired cooldown shares must be
cancelled before another cooldown can begin.

The second locked-yvUSD asset exit is deliberately not admitted. Desktop obtains a distinct
secondary amount after the unlock step. Mobile must not assume a one-to-one amount or accept a
caller-shaped receipt as predecessor proof. That leg requires an authoritative, profile-specific
submitted-operation/receipt association plus a newly anchored secondary quote before it can be
added.

No current object can authorize an Earn action. The policy does not open RPC itself, the preflight
is `confirmable: false`, the execution entry is unavailable, and no app route imports it. Read-only
vault observations, external links, and risk copy remain presentation evidence only.

## Remaining implementation and enablement gates

- Add a configured-RPC coordinator that produces the exact anchored evidence rather than accepting
  a supplied evidence object.
- Add profile-specific immutable requests, Rust analyzers/finalizers, C/JNI/Swift bridges, and
  Android/iOS review controllers for reset, exact approval, and each fixed action.
- Add a dedicated durable workflow/outbox association, receipt-driven serial progression,
  independently refreshed secondary quotes, one-shot broadcast, and uncertain/reorg recovery.
- Add accessible mobile action/review UI only after the complete dormant path exists; do not add
  disabled teasers before then.
- Qualify every profile on supported physical devices and configured endpoints before changing the
  independent JavaScript or native gates from literal false.

## References

- Desktop reference: `main/yearn/workflows/builders.ts` and
  `main/yearn/workflows/service.ts` at reviewed commit `534b3dc3`.
- [ERC-4626: Tokenized Vaults](https://eips.ethereum.org/EIPS/eip-4626)
