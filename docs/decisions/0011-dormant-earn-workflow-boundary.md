# ADR 0011: Dormant fixed Earn workflow boundary

## Status

Accepted as an implementation boundary. Earn actions are qualification-only on Android when the
exact native Earn capability is true; ordinary Android distribution is false. iOS source parity is
dormant, reports false, and has not been compiled or qualified on the Apple toolchain. This ADR does
not claim a product route, APK, or physical-device qualification.

## Decision

Execution is an allowlist over the locally pinned catalog on Ethereum, Base, and Katana. Remote
catalog/position data is read-only evidence and cannot add a chain, vault, target, selector,
calldata, spender, loss tolerance, or action. The allowed actions are fixed ERC-4626 direct
deposit/withdraw; yvUSD unlocked/locked deposit, cooldown start/cancel, and locked exits; and
yBOLD stake plus fixed zap deposit/withdraw with `maxLoss` fixed at zero.

Every step is independently prepared, anchored, natively reviewed, persisted to the profile-aware
outbox, signed, and submitted at most once. A nonzero allowance is reset to zero first, then newly
observed as zero before an exact-amount approval, which is itself newly observed before the action.
Earlier calldata, preflight, or approval is never authority for a later step. Recovery is
receipt-only: it may settle durable state, never sign, resend, quote, or continue an action.

The locked yvUSD continuation is admitted only through an authoritative submitted parent/receipt
association. A fresh independently anchored child quote/preflight atomically claims that handoff
before the next locked-exit step; cancellation and terminal recovery remain durable distinct states.
This replaces the former blanket exclusion of the second locked exit.

Earn has no user fee-edit rail. Fees are automatic and bound to each exact type-2 transaction:
Base reads the canonical Gas Price Oracle's L1 data fee for those exact unsigned bytes at the
anchored block, and Ethereum/Katana carry an explicit zero additional fee. The additional fee is
included in maximum cost and minimum-balance checks. The fixed-Earn rail grants no generic call
authority. The separately admitted single-call profile may use Base only with its own
transaction-bound evidence; substituted or stale evidence fails closed.

The product execution entry remains a literal-false boundary. The qualification runtime separately
requires the labeled qualification build, current native Earn capability, a live secret account,
an enabled selected supported chain, fresh configured-RPC evidence, native review, and lifecycle
continuity. Read-only Earn presentation, external links, and metadata are never action authority.

## Remaining enablement gates

- Keep distribution action UI absent until an explicit product decision follows qualification.
- Qualify each admitted action, the Base L1 rail, cancellation, interruption, durable terminal
  retention, and receipt-only restart recovery on supported physical Android devices/endpoints.
- Compile and qualify the same boundary on iOS before changing any iOS capability.
- Re-run security, accessibility, lifecycle, and recovery review before exposing an action control.
  Qualification evidence does not itself authorize distribution.

## References

- Desktop behavioral reference: `main/yearn/workflows/builders.ts` and
  `main/yearn/workflows/service.ts` at `f5a506389b9e4cec861888d5e2159965c52bf0b2`.
- [ERC-4626: Tokenized Vaults](https://eips.ethereum.org/EIPS/eip-4626)
