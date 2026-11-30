# ADR 0005: Native seed-backup verification

## Status

Accepted, staged.

The secret capability stays disabled pending device qualification.

See [build gates](../QUALIFICATION.md#physical-device-qualification).

## Decision

Seed vaults start with native-owned public backup state `pending`. Verification writes a strict
vault-ID-bound marker in backup-excluded app-private storage. A valid marker means `verified`.
Missing, malformed, mismatched, or unreadable state means `pending`. Private-key vaults use no
marker. JavaScript can read pending IDs through reconciliation. It has no marker write API.

Authenticate to reveal the phrase for at most 60 seconds. Before rendering verification, close
the reveal and wipe the vault-derived phrase. Retain only randomly chosen public word positions.
The user enters words from the written copy. Authenticate again to reopen, compare, and wipe
the phrase.

Check all positions for a twelve-word phrase. Check six unique random positions for a 24-word
phrase. Three mismatches end only the session. The wallet stays usable and pending.

Android commits by synchronizing an `AtomicFile`. iOS writes and synchronizes a protected
staging file with a deterministic name, then renames it as the last step that can fail.
After platform commit, run reconciliation again. Report success only when it shows that the
vault is no longer pending. Backgrounding, capture risk, cancellation, or teardown clears
native fields and leaves the marker absent.

## Consequences

- The phrase never crosses Expo or JavaScript or survives the transition from reveal to verify.
- A stale JavaScript row or migration cannot suppress the backup warning.
- Reimport creates a new vault ID and pending state.
- Ignore orphan markers. Remove them only after complete owned inventory is available.
  Correctness does not require removal.
- Verification informs warnings and cannot replace the phrase. Pending state does not
  cryptographically prevent sending after explicit risk acknowledgment.
- iOS screenshot notification is post-hoc. The first image may already exist. When a secret
  is visible, immediately cover, wipe, lock, and dismiss the flow. The landing surface still
  needs remediation copy.

## Gates

Directory-metadata power-loss behavior remains a device-qualification item.
