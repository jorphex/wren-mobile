# ADR 0005: Native seed-backup verification

## Status

Accepted for staged implementation; the secret capability remains disabled pending device
qualification.

## Decision

Seed vaults begin with a native-owned public backup state of `pending`. Verification writes a
strict, vault-ID-bound marker in backup-excluded app-private native storage. A valid marker means
`verified`; missing, malformed, mismatched, or unreadable state means `pending`. Private-key vaults
do not use this marker. JavaScript can read pending IDs through reconciliation but has no marker
write API.

The native flow authenticates to reveal the phrase for at most 60 seconds. Advancing closes and
wipes the vault-derived phrase before the verification screen renders, retaining only randomly
chosen public word positions. The user enters words from the written copy, then authenticates again
so native code can reopen, compare, and wipe the phrase. Twelve-word phrases verify all positions;
24-word phrases verify six unique randomly selected positions. Three mismatches end only the backup
session; the wallet remains usable and pending.

Native code reports success only after its platform commit completes. Android synchronizes an
`AtomicFile`; iOS writes and synchronizes a deterministic protected stage, then renames it as the
last fallible step. The application reruns reconciliation and accepts success only if that vault is
no longer pending. Directory-metadata power-loss behavior remains a device-qualification item.
Backgrounding, capture risk, cancellation, or teardown clears native fields and leaves the marker
absent.

## Consequences

- The full phrase never crosses Expo/JavaScript or survives the transition from reveal to verify.
- A stale JavaScript row or migration cannot falsely suppress the backup warning.
- Reimporting the same material creates a new vault ID and therefore a new pending backup state.
- Marker cleanup is not required for correctness; orphan markers are ignored and may be removed
  only after complete owned inventory is available.
- Verification state informs warnings. It does not replace the recovery phrase or cryptographically
  prevent the user from sending after explicit risk acknowledgment.
- iOS screenshot notification is post-hoc and cannot prevent the first image. If secret material is
  visible, Wren immediately covers, wipes, locks, and dismisses the flow to limit further exposure.
  Landing-surface remediation copy remains part of the product-screen integration.
