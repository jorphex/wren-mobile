# ADR 0012: Dormant derived seed-account boundary

## Status

Android qualification only.

The public inventory, TypeScript application seam, Expo bridge, and native Android and iOS
controllers are implemented. Expose the route only in the isolated Android qualification
build with the exact derivation capability. Without the capability, the route reaches neither
SQLite nor native code.

See [build gates](../QUALIFICATION.md#physical-device-qualification).

## Decision

Add accounts only to an existing active recovery-phrase vault. User-facing numbers 1 through
100 map exactly to BIP-32 indexes 0 through 99 at `m/44'/60'/0'/0/<index>`. Reject caller-supplied
paths, addresses, seeds, account types, or arbitrary indexes. Default to the lowest unused
supported number. An admitted number cannot be selected again.

Reconciliation carries complete public `managedVaults`. An active seed vault can have zero
children. A private-key vault has exactly one. Require `operationalSigners` to equal the exact
flattened child set of non-deleting managed vaults. The selected signer must belong to that
set. Deletion inventory must match managed records exactly. Reject legacy, partial, duplicate,
reordered, or contradictory views.

After the exact derivation-capability gate, TypeScript rereads the active seed vault. Map
the bounded number and send only `{vaultId,index}` to native code. Each platform requires the
same exact current managed-vault admission before and after device-owner authentication and
before deriving the address.

Native returns only vault ID, index, canonical path, and EIP-55 address. Clear mutable buffers
and auth contexts on every terminal path. Lifecycle changes interrupt the flow. Serialize
derivation against creation, reveal, signing, transfer review, contract-call review, and
deletion.

Admit the public child in one exclusive SQLite transaction only if the vault remains active
and of seed kind, and the path remains unused. Reconcile complete public inventory after
commit. Publish the account-registry change even if reconciliation fails. A native
derivation that loses the SQLite race confers no signing authority.

## Consequences

The disabled deep-link screen shows an empty state without mounting database or vault hooks.
Account and vault details require live native storage capability and the separate product
gate for any derivation control. Keep disabled teasers out of the release.

## Gates

Qualify TypeScript and native gates together on physical Android and iOS devices in one
reviewed change. Cover biometric and device-credential success, cancellation, lifecycle
interruption, concurrent reconciliation and account or deletion changes, and duplicate-path
races. Also cover process death, accessibility, and exact public-state recovery. Host tests
and emulators cannot authorize a gate change.

## References

- Desktop derivation behavior at reviewed commit `534b3dc3`. Mobile excludes the Electron and
  worker implementation.
- [ADR 0002: Native core bridge](0002-native-core-bridge.md)
- [ADR 0004: Native vault state and commit](0004-native-vault-state-and-commit.md)
