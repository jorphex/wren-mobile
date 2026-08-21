# ADR 0012: Dormant derived seed-account boundary

## Status

The public inventory, TypeScript application seam, Expo bridge, and Android/iOS derivation
controllers are implemented. The isolated Android qualification build exposes the route only under
its exact native derivation capability. Ordinary Android distribution and current iOS gates remain
false, and the route reaches neither SQLite nor native code without that capability.

## Decision

Wren may add another account only to an existing, active recovery-phrase vault. The user-facing
account number is 1 through 100 and maps exactly to BIP-32 child index 0 through 99 at
`m/44'/60'/0'/0/<index>`. No caller supplies a path, address, seed, account type, or arbitrary
index. The default is the lowest unused supported account number; already admitted numbers cannot
be selected for admission.

The reconciliation contract now carries the complete public `managedVaults` inventory. An active
seed vault may have zero children; a private-key vault has exactly one. `operationalSigners` must be
the exact flattened child set of non-deleting managed vaults, the selected signer must be in that
set, and deletion inventory must exactly match the managed records. Native code rejects legacy,
partial, duplicated, reordered, or contradictory views.

After the exact derivation-capability gate, TypeScript rereads the active seed vault, maps the bounded account
number, and asks native code only for `{vaultId,index}`. Android and iOS independently require the
same exact current managed-vault admission before authentication, after device-owner
authentication, and before deriving the public address. Native returns only the vault ID, index,
canonical path, and EIP-55 address. Mutable buffers and authentication contexts are cleared on
every terminal path, lifecycle changes interrupt the flow, and derivation is mutually exclusive
with creation, reveal, signing, transfer review, contract-call review, and deletion.

SQLite admits the returned public child in one exclusive transaction only if the vault is still an
active seed vault and the path remains unused. It then reconciles the complete public inventory and
publishes the account-registry change even if that post-commit reconciliation reports failure. A
native derivation that loses the SQLite race grants no signer authority.

The disabled deep-link screen is an honest empty state and mounts no database or vault hooks.
Account and vault detail affordances require both live native storage capability and the separate
product gate, so the current release contains no disabled teaser.

## Enablement gate

Enabling requires one reviewed change that qualifies the TypeScript and native gates together on
physical Android and iOS devices. Evidence must cover biometric and device-credential success,
cancellation, lifecycle interruption, concurrent reconciliation/account/deletion changes,
duplicate-path races, process death, accessibility, and exact public-state recovery. Host tests and
emulator builds do not authorize a gate change.

## References

- Desktop account derivation behavior reviewed at commit `534b3dc3`; mobile does not reuse its
  Electron/worker implementation.
- [ADR 0002: Native core bridge](0002-native-core-bridge.md)
- [ADR 0004: Native vault state and commit](0004-native-vault-state-and-commit.md)
