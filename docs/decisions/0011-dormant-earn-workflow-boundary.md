# ADR 0011: Dormant Earn workflow boundary

## Status

The complete fixed-mainnet workflow is actionable only in the isolated Android qualification build
when its exact Earn capability is true. It includes serial native-reviewed steps, durable outbox and
receipt-only recovery, plus a receipt-bound independently refreshed locked-yvUSD second exit.
Ordinary Android distribution and current iOS gates remain false.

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

No current product route can authorize an Earn action. The configured-RPC coordinator, immutable
workflow request, native review/finalization, durable outbox association, one-shot submission, and
receipt-only recovery are reachable only through an admitted qualification seam behind the
production gate. Preflight is `confirmable: false`, and no app route imports that seam. Read-only
vault observations, external links, and risk copy remain presentation evidence only.

## Remaining enablement gates

- Keep product action UI absent while the JavaScript and native gates are literal false.
- The second locked-yvUSD asset exit remains excluded until a receipt-bound first leg and an
  independently refreshed secondary quote are specified and implemented.
- Qualify every admitted profile on supported physical devices and configured endpoints before
  changing either independent gate. iOS must also compile and run on the platform toolchain.
- Re-run the complete security, accessibility, lifecycle, and recovery review before exposing any
  action control. Qualification evidence does not itself authorize distribution.

## References

- Desktop reference: `main/yearn/workflows/builders.ts` and
  `main/yearn/workflows/service.ts` at reviewed commit `534b3dc3`.
- [ERC-4626: Tokenized Vaults](https://eips.ethereum.org/EIPS/eip-4626)
