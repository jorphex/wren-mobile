# ADR 0011: Dormant fixed Earn workflow boundary

## Status

Accepted. Android qualification only for Earn actions.

This decision defines the implementation boundary. Earn actions require the exact native Earn
capability. iOS source parity is dormant and reports false. Its Apple toolchain build and
qualification are pending.

This ADR does not claim a product route, APK, or physical-device qualification.

See [build gates](../QUALIFICATION.md#physical-device-qualification).

## Decision

Allow execution only from the locally pinned catalog on Ethereum, Base, and Katana.
Use remote catalog and position data as read-only evidence. It cannot add a chain, vault,
target, selector, calldata, spender, loss tolerance, or action.

- ERC-4626 direct deposits and withdrawals.
- yvUSD unlocked and locked deposits, cooldown start and cancel, and locked exits.
- yBOLD stake and fixed zap deposit or withdrawal with `maxLoss` set to zero.

Independently prepare and anchor each step. Review it natively and persist it to the
profile-aware outbox. Sign the step and submit it at most once. Reset a nonzero allowance
to zero and newly observe zero before exact-amount approval. Observe that approval anew before the
action. A later step cannot rely on earlier calldata, preflight, or approval.

Recovery settles durable state using receipts only. It never signs, resends, quotes,
or continues an action.

Require an authoritative submitted parent and receipt association for locked yvUSD
continuation. A fresh, independently anchored child quote and preflight atomically
claims the handoff before the next locked-exit step. Keep cancellation and terminal
recovery as distinct durable states. This replaces the former blanket exclusion of the
second locked exit.

Use automatic fees only. On Base, read the canonical Gas Price Oracle L1 data fee for
the exact unsigned type-2 bytes at the anchor block. Require explicit zero additional
fee on Ethereum and Katana. Include the additional fee in maximum cost and minimum
balance checks.

## Consequences

Fixed Earn actions cannot authorize generic contract calls. On Base, the independently
admitted single-call profile requires evidence bound to its own transaction. Fail closed
if that evidence is stale or has been substituted.

The product execution entry remains a literal-false boundary. The qualification runtime
requires the labeled build, current native Earn capability, and a live secret account.
It also requires an enabled selected supported chain, fresh configured-RPC evidence,
native review, and lifecycle continuity. Read-only presentation, external links, and
metadata provide no action authority.

## Gates

- Keep distribution controls absent until an explicit product decision after qualification.
- Qualify each action and the Base L1 fee rail on supported physical Android devices and
  endpoints. Cover cancellation, interruption, durable terminal retention, and receipt-only
  restart recovery.
- Compile and qualify the same boundary on iOS before changing any iOS capability.
- Review security, accessibility, lifecycle, and recovery again before exposing any action
  control. Qualification evidence does not itself authorize distribution.

## References

- Desktop behavior in `main/yearn/workflows/builders.ts` and `main/yearn/workflows/service.ts`
  at `f5a506389b9e4cec861888d5e2159965c52bf0b2`.
- [ERC-4626: Tokenized Vaults](https://eips.ethereum.org/EIPS/eip-4626)
