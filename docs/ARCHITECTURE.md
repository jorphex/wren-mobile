# Architecture

- [Product flows](FLOWS.md) covers product behavior, review, and recovery.
- [Physical-device qualification](QUALIFICATION.md#physical-device-qualification) covers build gates and device evidence.

## System boundary

Wren Mobile manages accounts, public wallet state, approvals, RPC routing, WalletConnect sessions,
and the native vault on one device. Desktop Wren and Wren Companion have no access to these
operations. The products cannot migrate or sync data with one another.

## Current state

**Wren Mobile 0.1.0 · 2026-11-27**

| Schema                   | Current version | What it describes                                                                                                                     |
| ------------------------ | --------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Public SQLite database   | 36              | On-device public data and migration history. See [SQLite migrations](../src/adapters/sqlite/migrations.ts).                           |
| Native capability status | 8               | Status fields and per-flow capabilities reported by the vault. See [`WrenVaultStatus`](../modules/wren-vault/src/WrenVault.types.ts). |

The database and the native status report have separate version sequences. In SQLite, v8
identifies a migration. In the native status report, v8 identifies the bridge contract.

See [Physical-device qualification](QUALIFICATION.md#physical-device-qualification) for build gates and the
[Safety glossary](SAFETY.md#glossary) for terms used here.

## Layers

```text
React Native UI
  -> application use cases and review queue
    -> pure Wren domain rules
      -> ports: vault | WalletConnect | RPC | public persistence | lifecycle
        -> adapters: native vault | WalletKit | JSON-RPC | SQLite | iOS/Android
```

- **Domain** contains platform-free parsing, normalization, limits, risk classification, immutable
  review snapshots, and state transitions.
- **Application** owns use cases and coordinates adapters. It never accepts claims from the UI about
  the account, chain, target, calldata, signing method, or reviewed bytes.
- **Adapters** contain SDK and platform behavior. SDK objects and errors do not cross into domain
  types.
- **UI** shows snapshots from the application and returns only user decisions allowed by the snapshot.

## App startup and navigation

### Startup and app entry

Keep Expo SplashScreen visible from module load until fonts and strict public database product
state have settled. After five seconds, a watchdog can reveal a stable waiting screen in the
system font. The watchdog never cancels or races SQLite initialization.

Open the public database once per React Native runtime. Unmounting detaches the UI without
closing the connection. Android can replace its activity while the runtime and its statements
are still live. If initialization fails, close the connection and clear the cached attempt
before **Retry**.

The Android Expo SQLite 57.0.7 patch stops the IO queue and drains started calls before runtime
cleanup releases their handles. Cleanup takes a snapshot of the cached databases before clearing
the list and closes those connections. This prevents the observed `sqlite3_reset` use-after-free
during font-size recreation. Transaction and recovery rules still apply. Installation checks the
patch version. Serialized verification checks the guard and requires a source build through
Android autolinking. Review the patch when changing SQLite versions.

Use the canonical Wren mark on the native splash and launcher, adaptive, and themed icons.

An opaque accessibility-modal cover locks native authority on a returning wallet's cold launch
or genuine background return. In the foreground, require fresh strong biometrics or a system
device credential. Republish the exact persisted signer and chain snapshot before clearing the
cover. First-run onboarding can open without the cover. See [App lock](SAFETY.md#app-lock).

Native secret and signing screens hold a bounded, process-local presentation lease. OS
authentication can temporarily change Android AppState. Keep native capture, lifecycle, and
authority checks exclusive until settlement to prevent a second app-entry prompt.

### Onboarding

A singleton public `product_state` row tracks onboarding. New databases start in onboarding.
Intact pre-v13 databases migrate as returning, even if the last account was removed. Commit
onboarding completion only after the selected account path settles. See
[SQLite migrations](../src/adapters/sqlite/migrations.ts).

The isolated Android qualification variant starts at Welcome. The exact native capabilities
control access to native 12-word creation, CSPRNG private-key creation, and both import forms.
Watch and account-free entry have their own paths. See [build gates](QUALIFICATION.md#physical-device-qualification).

Recovery depends on which write completed before restart.

- After account admission, offer only the idempotent completion step.
- After native commit without public admission, offer only the matching protected recovery flow
  until admission settles.

The root replaces the route after commit. Protected route admission must wait for that
replacement so it cannot race onboarding unmount.

### Routes and presentation

**Wallet**, **Activity**, and **Control** are Expo Router tabs. Switch accounts and pair
WalletConnect from **Wallet**. **Wallet** and **Control** show connected apps in their own
sheets and use the same WalletConnect controller. Open **Contacts** or **Networks** from **Control**.

Pushed Assets, Earn, Contacts, Networks, and Send routes share Wren screen, list, state, input,
button, and evidence components. Onboarding, account detail, Home, Receive, Activity, Inspector,
and Settings use the same presentation system. Watch account details expose a local label,
full-address copy, removal, and read-only limits.

A process-wide guard tracks the initiating caller. It admits only one forward route, modal,
alert, share sheet, or external action at a time.

- A pathname change acknowledges a route. A modal acknowledges when shown.
- Alerts and asynchronous platform actions release on dismissal or settlement.
- Backgrounding clears stale ownership. A bounded timeout frees a failed launch.

One native **Reduce Motion** subscription controls optional fades. It fails closed.

Use one `WrenScreen` scroll owner, flat ledger and fact rows, fixed action shelves, bounded
short sheets, and full-screen app reviews. On background, app reviews fail closed. Return focus to
the exact launcher or its documented editor fallback. Signing and secret authority remain with the native
flows. Preserve 48 dp buttons, 52 dp fields, and 12 px functional text. Size the tab bar for the
actual accessibility font scale.

## Networks and RPC

The mobile evidence layer uses bounded parsers and configured-RPC policy for simulation,
effects, and traces.

The chain registry tracks the active chain and the enabled WalletConnect chain set. Wallet uses
the active chain for its single-network view. The saved presentation preference controls whether
Wallet shows all networks or one. Enabling a chain preserves compatible sessions. When disabling a
chain, select an enabled fallback if needed and publish the committed configuration. Durably
revoke only sessions whose same-namespace chain, account, and method grants can no longer be met.

SQLite stores validated built-in and custom EVM chains, ordered RPC endpoints, and one
Home-network selection. Migration verifies tables, indexes, foreign keys, and check constraints.
Networks lists built-in mainnets in DefiLlama TVL order from 2026-11-27. Retired Gnosis and Katana
built-ins remain disabled in SQLite so local history keeps its chain references.
Neither `user_version` nor object names prove validity. Use the domain constructors to
decode every chain and the selection in one exclusive read. Invalid, missing, disabled,
or partial state fails closed. The application notifies mounted consumers only after it
commits a change. Consumers then reread the SQLite snapshot.

Android qualification uses one bundled transaction-signing catalog for TypeScript and the native
vault. A profile names the canonical chain ID, reference block, native currency, fee model, and
admitted operations. RPC changes keep a known chain's profile. Wren selects an endpoint that
matches both the chain ID and reference block before pinning signing reads. If the endpoint lacks
a required RPC method, Wren can restart the whole signing check on a verified standby within the
original deadline.

WalletConnect uses the bundled signing configurations and saved signing checks for edited or
custom RPC settings. A saved check applies to the exact RPC configuration, profile, and version
of the check. The check uses the same simulation parser as contract-call review. A temporary outage
leaves a valid check in place. Use **Verify signing RPC** in Networks to check saved settings after
an edit or a change to the check. Each request still must pass its own RPC preflight.

A new custom chain can display public data. It needs an imported profile from the trusted
issuer to sign transactions. The Android vault verifies and stores signed profiles. The review
binds the profile digest and the exact RPC configuration. The outbox retains the reference
block for broadcasting, retries, and receipt checks, including after a profile update.

Qualification builders can set `WREN_NETWORK_PROFILE_ISSUER_SPKI` to a base64 P-256 SPKI public key.
The profile file contains `base64(payload).base64(DER signature)`. Use SHA-256 with ECDSA over
the exact ASCII payload. Separate these ten fields with LF and omit a trailing line break.

1. `wren-network-profile-v1`
2. Canonical CAIP-2 chain ID
3. Positive decimal revision
4. Network name
5. Native currency symbol with 18 decimals
6. `1` for testnet or `0` for mainnet
7. `eip1559`, `op-stack`, or `nitro`
8. Canonical hexadecimal reference block number
9. Lowercase reference block hash
10. Sorted comma-separated operations from `contract-call`, `erc20-transfer`, and `native-transfer`

The file limit is 1,024 bytes. Built-in profiles cannot be replaced by imports. A profile update
must raise the revision and keep the enrolled network identity and fee semantics.
After SQLite commits a custom network deletion, Wren retires the profile and frees its active slot.
Startup retires profiles for missing networks. Registering a custom ID again checks for an older
profile before saving the network. Wren retains the last signed revision for rollback checks.
Signing on the re-added network requires an explicit profile import.

Accept one to five canonical HTTPS RPC endpoints with no URL credentials. Limit request
and streamed response sizes. Reject redirects and time out after five seconds. Before
admission, a custom endpoint must return the configured chain ID from `eth_chainId`.
Keep URLs, paths, query values, and remote errors out of logs and diagnostics. Keep
latency and health in process memory.

Networks shows coarse router outcomes for the exact configuration for five minutes. It never
probes merely to draw a status or identifies an endpoint before a verified response. It shows no
endpoint URLs, latency, or remote error details.

For multi-call evidence, open a bounded session pinned to one active endpoint. Check
`eth_chainId` on that exact endpoint. A session permits at most 16 consumer calls and 30 seconds.
It applies normal call and body limits, aborts peers on failure, and never fails over mid-snapshot.
Both generic and pinned requests enforce the adapter's read-only method policy. A pinned session
also copies and enforces each consumer's strict, non-empty allowlist. Both routes exclude signing
and broadcast. An opaque fingerprint binds the exact ordered endpoint configuration to the
consumer. An endpoint retry starts a new evidence attempt.

## Vault boundary

Swift and Kotlin implement a typed native module around a shared reviewed core where practical.
JavaScript receives only public addresses, capabilities, status, and signatures.

### Capability status

Native status requires an exact key set. It reports fixed implementation, ABI and self-test,
lock, wallet-count, and qualification fields. Each operation has its own boolean.

- Secrets and accounts: `canStoreSecrets`, `canImportKeystore`, `canDeriveSeedAccounts`.
- Messages and typed data: `canSignPersonalMessage`, `canSignEip712V3`, `canSignEip712V4`.
- Transactions: `canSignNativeTransfer`, `canEditEip1559Fees`, `canSignContractCall`,
  `canTransferErc20`, `canRevokeEip7702`, `canSignEip1559Replacement`, `canSignSweepCall`.
- Workflows: `canExecuteWalletCalls`, `canExecuteEarnWorkflow`.

Unknown, missing, extra, legacy aggregate, or non-qualification true status values fail closed.
UI, WalletConnect namespaces, and execution entries use only the capability for their own operation.

### Secret input, reveal, and import

Native Web3 Secret Storage import accepts only bounded V3 JSON with PBKDF2-HMAC-SHA256 and
AES-128-CTR. Authenticate the MAC and declared address before admitting the private key.
Exclude V1, scrypt, and every other KDF or cipher. Keep passwords and plaintext in native
memory. Its independent capability stays false in distribution and on iOS. Android
qualification may exercise it.

Keep generation, import fields, recovery display, password processing, key derivation, and
buffer clearing in native views or calls. Biometrics authorize the device-bound wrapping key.
Recovery still requires the user's recovery material. Background, screen lock, capture risk,
biometric-set changes, and vault errors lock the vault or fail closed.

Warn 30 seconds before closing recovery displays. Clear native UI state after 60 seconds,
or 120 seconds with Android touch exploration active. Qualify timing and interruption on
real devices.

#### Android clipboard

Android imports have a native-only Paste action. The secret field blocks context and
insertion menus, hardware clipboard shortcuts, autofill, and accessibility clipboard or
selection actions.

Only the native Android private-key creation and reveal screens offer a secondary copy action.
Show and announce its outcome. Mark the session-labeled clip sensitive. Wren attempts to clear it after 60 seconds,
when the secret flow settles, or when lifecycle changes withdraw access. Clear it only
if the exact label and digest prove Wren owns the clip. If Android hides the clip identity after focus loss,
keep ownership and the timer after the dialog closes. Retry when the app returns to the
foreground. Never clear a newer or unverifiable clip. See
[Recovery and private keys](SAFETY.md#recovery-and-private-keys).

### Signing review

The `WrenVault` Expo module exposes status, lock, reconciliation, and staged secret screens.
Native `personal_sign` and EIP-712 V4 screens have independent gates. A signing request brings
only public request and account metadata and exact reviewed bytes. It supplies no digest,
trusted display, or risk verdict.

Native code independently decodes and analyzes the bytes. Require complete disclosure and
authentication. Derive the requested canonical account path, then recheck address and expiry.
Sign and verify signature recovery before returning canonical RPC bytes.

Both platforms independently re-derive SIWE claims and risks from the exact bytes. Reset
acknowledgments when claim-time risks change. Recheck them after authentication to prevent
signing against stale warnings. Retain the exact selected signer and reconciliation epoch
from launch. Recheck admission before and after authentication, at coordinator finalization,
and before releasing the result.

For EIP-712, rerun the Rust analyzer before signing. The fresh result must match the review
exactly. Ordinary distribution rejects both launchers before parsing or storage. See
[build gates](QUALIFICATION.md#physical-device-qualification).

No legacy aggregate flag exists. iOS compilation, real-device approval, authentication and
lifecycle tests, and live WalletConnect relay tests remain gates.

### Cryptographic core and bridge

`crates/wren-core` implements shared secret-bearing primitives. It computes the exact EIP-191
`personal_sign` digest over reviewed bytes. It signs only 32-byte digests and recovers EVM
addresses only from canonical low-S `r || s || yParity` signatures. Parsing payloads, interpreting
display, identifying approval, persisting state, and settling WalletConnect stay outside the core.
See [ADR 0001](decisions/0001-native-crypto-core.md).

`crates/wren-core-ffi` provides an ABI version and a public known-answer canary. Bounded,
caller-owned operations generate, import, recover, derive, sign digests, wipe buffers, generate
vault IDs, and construct canonical envelopes. Wipe mutable secret inputs on every validated
return. Zero failure outputs. Reject overlapping ranges before forming Rust references.
Map panics to a stable generic status.

Gradle source-builds and packages 16 KiB-aligned Android libraries for arm64 and x86_64.
CocoaPods builds the corresponding static library for iOS devices and simulators.

Kotlin uses public framing and wipe operations plus internal secret calls via exact direct
buffers. It scopes secret results to one-shot wipe-on-close objects. Swift uses manually
allocated raw buffers with the same contract. Wipe them before deallocation. Android passes
logical derivation-path lengths through JNI. An empty private-key path must not depend on a
zero-capacity buffer address.

Coordinators expose only typed derive, sign, and recovery calls internally. Keep generic
plaintext callbacks private. Dispose of any output produced during a lifecycle cancellation
race. Both platforms connect these calls to native create, import, and reveal screens.
Generate private keys from Rust-backed OS CSPRNG bytes with secp256k1 scalar rejection and
retry. Verify the key in native presentation before commit. Return only public account metadata.

See [build gates](QUALIFICATION.md#physical-device-qualification). Adapter admission and device testing
remain separate gates. See [ADR 0002](decisions/0002-native-core-bridge.md).

### Vault storage and lifecycle

Platform code performs AES-GCM encryption and keeps Android Keystore keys non-exportable.
Rust defines the canonical envelope format so both platforms write compatible bytes.
The platform cipher authenticates all routing metadata. Android wraps with Keystore. iOS
wraps through Keychain and CryptoKit.
Use platform-generated nonces and clear scoped plaintext. See
[ADR 0003](decisions/0003-encrypted-vault-format.md) for the versioned ciphertext and fixed-size plaintext.

Platform coordinators serialize create and open. Cancel pending authorization on lock.
Cross an explicit commit point before atomic persistence. On failure, remove the new
envelope before its uncommitted key. During onboarding, derive public metadata from a copy
that is wiped and encrypt the original immediately. Backup or reveal opens the committed
vault after a second authentication.

Public SQLite admission immediately refreshes native vault-kind and exact signer snapshots.
Reveal requires matching vault-kind membership. Signing requires the complete
`vault ID + account type + address + derivation path` tuple, including each admitted seed child.
Keep plaintext out of JavaScript. Serialize admitted-vault deletion and remove its envelope
before its wrapping key. See [ADR 0004](decisions/0004-native-vault-state-and-commit.md).

After a seed commit, a presentation or lifecycle failure returns the durable public outcome.
After process death, reconciliation finds the recoverable vault. A recoverable vault blocks
every new create or import at the native and application boundaries. Require successful
reconciliation publication in the current foreground epoch before native create or import.
Fail closed on cold start, background, failed work, or stale publication. Unknown inventory
cannot count as empty.

Offer authenticated discard only when recovery proves that exact unadmitted artifact has
an invalidated wrapping key or irrecoverable ciphertext integrity. Require an explicit,
device-authenticated action. Reconciliation never discards such an artifact automatically.
Remove its envelope before its key.

#### Derived seed accounts

Admit indexes 0 through 99 only from an active managed seed vault, at
`m/44'/60'/0'/0/<index>`. Reconciliation binds the complete public vault and child inventory,
including active empty seed vaults and deleting children. Operational signer authority is
the exact non-deleting flattened child set.

Both platforms recheck inventory before and after device-owner authentication and at
derivation. Serialize against all secret, signing, and deletion operations. Return only
checksummed public metadata. The UI requires the exact derivation capability. Ordinary
Android and current iOS keep it false. Qualification can exercise it. See
[ADR 0012](decisions/0012-dormant-derived-seed-account-boundary.md).

#### Vault deletion

Account and vault details distinguish removing one non-final seed child from deleting the vault.

1. Take the shared native authority lock. Durably withdraw WalletConnect authority.
2. Present the native warning and require fresh device-owner authentication.
3. Commit the irrevocable SQLite deletion intent. Use a one-use, 60-second native authorization.
4. Allow only a reconciled deleting vault into phase two. Wait for native deleted or missing
   before SQLite cascades the public rows.

Backgrounding supersedes the transition. Past the coordinator's irreversible commit, complete
the envelope-before-key deletion. List pending intents after focus or restart and allow retry.
SQLite and native restart tests verify that interruption cannot restore signer admission.

### Seed backup verification

Admitted seed vaults remain pending until native storage holds a strict vault-ID-bound marker.
Reconciliation exposes only sorted pending IDs. JavaScript has no marker write API.

Reveal for at most 60 seconds. Wipe the vault-derived phrase before rendering verification.
Authenticate again to open the vault and compare words from the written copy. Accept success
only after durable marker write and fresh reconciliation. See
[ADR 0005](decisions/0005-native-backup-verification.md).

Account detail shows **Unverified** next to **Recovery phrase** when reconciliation reports
a pending backup and the vault is eligible for a reminder. Wren skips this reminder for
imported phrases. Open native verification for one vault at a time. Final Send review
keeps backup status visible. Each action requires its exact native capability.

See [build gates](QUALIFICATION.md#physical-device-qualification).

## Persistence

| Data                                                  | Store                           | Rule                                                                             |
| ----------------------------------------------------- | ------------------------------- | -------------------------------------------------------------------------------- |
| Accounts, chains, contacts, activity, operation state | SQLite                          | Public state only. Validate on read and migration.                               |
| WalletConnect protocol and sessions                   | WalletKit storage adapter       | Exclude seeds, private keys, and vault credentials.                              |
| Encrypted vault and device-bound wrapping material    | Native protected storage        | Non-exportable wrapping key where supported                                      |
| Seed-backup verification marker                       | Native protected storage        | Public ID-bound marker with a native write path                                  |
| Plaintext seed or private key                         | Native transient memory         | Clear after use or lock. Never persist.                                          |
| RPC and simulation evidence                           | Bounded public persistence      | Presentation only. Never signing authority.                                      |
| Balance privacy and ERC-20 hide preferences           | SQLite                          | Exact bounded public presentation scopes                                         |
| Signed transaction outbox                             | SQLite                          | Persist profile-bound public bytes before submit.                                |
| Submitted outbound-target memory                      | SQLite                          | Domain-separated address hashes for risk context only                            |
| Activity archives, local recents, cover preference    | SQLite                          | Strict bounded public presentation schema                                        |
| Earn receipt handoffs                                 | SQLite                          | Parent receipt correlation only. Require a fresh child quote.                    |
| Settings-only export                                  | SQLite and domain serialization | Plaintext allowlist. Exclude wallet, vault, and secret backups.                  |
| Guardrails, safe permissions, Sweep, and replacements | SQLite                          | Bounded public state. Product controls require exact qualification capabilities. |
| Request and incoming-token observations               | SQLite                          | Bounded lossy public history                                                     |

### Account registry and reconciliation

The admitted-vault registry links to public seed and private-key account metadata. Admit
in one exclusive transaction after native commit. On read, validate address, stable
identity, path, vault kind, and registry relationship. Filter watch-only queries by type.

Partial unique indexes enforce unambiguous provenance for each seed path and private-key
vault before commit. Re-establish both exact indexes transactionally on startup. Schema
versions and index names alone cannot prove validity. Validated signer records cross Expo.
Native code aggregates unique vault IDs for storage inventory and keeps exact signer tuples.

Android inventories `.vault`, `.bak`, and `.new`. iOS inventories canonical `.vault` and
deterministic `.vault.stage`. Reconcile only after both envelope and key inventories succeed.
Delete only provably unadmitted key-only leftovers. Preserve every ciphertext artifact and
complete pair.

Return sorted public IDs only for complete unadmitted pairs whose canonical envelope can
be opened. Authenticated native recovery identifies the kind and derives the initial public
address for SQLite to retry admission. It exports no secret and creates no replacement vault.

A positive deletion timestamp puts a vault in the irrevocable deletion queue. A null
timestamp leaves it out of the queue. Exclude pending vaults from operational signer reads
immediately. Keep them in maintenance inventory until native deletion confirms. One
coordinator controls when lifecycle refresh can run during removal, deletion intent,
native deletion, public finalization, and reconciliation. Native reconciliation epochs block
late or background work from repopulating cleared caches. The registry cannot store
secrets or ciphertext or grant signing by itself.

#### Account selection and activation

SQLite keeps one strict `account_settings` row. Selection is null only when no live account
exists. Migration backfills the canonical first live account, preferring watch accounts to
non-deletion-pending secret accounts. Reject malformed schema, triggers, dangling selections,
and contradictory nullability.

Select on first admission atomically. Removing a selected account or requesting its vault's
deletion selects a live fallback in the same transition before the row loses authority.

Switch accounts through one serialized compare-and-set. Lock native review, require
account-bound durable WalletConnect local denial, and commit SQLite. Reconcile complete vault
inventory and the exact `selectedSigner`. Only then publish refresh. Wallet, Assets, Earn,
Send, WalletConnect, and native signing reread this authority. Watch selection denies signing
and retains vault maintenance inventory.

Keep one public pending account-activation intent at most. Watch, secret, and derived
admission persist the exact account ID in the same exclusive transaction. The intent fences
another admission or conflicting selection. Cancel it atomically on removal of that account,
seed child, or vault.

The returning-product monitor waits for WalletConnect and lifecycle readiness. Settle
WalletConnect denial, SQLite selection, and the locked native selected-signer snapshot
before clearing the intent. Activation can resume without storing secrets or repeating
creation. See [SQLite migrations](../src/adapters/sqlite/migrations.ts).

### Session and operation state

SQLite bounds guardrail rules, WalletConnect safe permissions, sequential Sweep operations
and calls, and EIP-1559 replacement lineages and attempts. Store one-way topic scopes.
Exclude raw topics, secrets, and broad RPC authority.

Replacement recovery interrupts unfinished review on startup. Signed, unsubmitted bytes
require explicit resolution. In-flight submissions become uncertain. Recovery never
automatically resends.

### Settings export and diagnostics

Settings export uses a deterministic, size-bounded plaintext v1 allowlist. It includes
balance, privacy-cover, and alert preferences plus enabled and selected built-in chain IDs.
Exclude accounts, contacts, activity, custom chains, endpoints, WalletConnect state, vault
material, and secrets.

After preview, restore atomically merges or replaces built-in enablement. Pass the exact
preview target revision to the write. Reject drift with zero writes. The adapter compares
and sets the same revision.

Settings import and export retain the historical default-off cover preference for compatibility.
Returning wallets always follow the [app-entry policy](#startup-and-app-entry).

Copyable diagnostics include app and runtime version, schema health, capability states,
notification setting, chain IDs, enabled and source state, and endpoint counts. Exclude
addresses, balances, contacts, transaction IDs and hashes, RPC URLs and fingerprints,
remote errors, secrets, and WalletConnect topics. Settings also includes About.

## Physical-device qualification

See [build gates and device evidence](QUALIFICATION.md#physical-device-qualification).

## External signer boundary

The Trezor-first design uses an external-signer profile outside the vault. One application-owned
adapter serializes Suite handoff and owns global SDK cancellation. Treat the deep-link ID as
correlation only. Filter callbacks through one bounded exact route before SDK delivery.

A hardware account stores a public address and path. It carries no vault ID, envelope, wrapping
key, or backup status. Revalidate wallet-owned or WalletConnect authority for each operation.
Independently re-derive signed bytes and recover the signer before profile-aware outbox
persistence. Suite success, device labels, callback data, and assumed device or passphrase
binding confer no authority. The SDK, schema, account type, capabilities, and gates remain
design only. See [Trezor signer design](TREZOR_SIGNER_DESIGN.md).

## Platform boundary

Shared TypeScript implements product behavior. `.ios.ts` and `.android.ts` files or native modules
are reserved for lifecycle, secure input and display, biometrics, protected storage, deep links,
backup, and other platform-specific behavior. iOS and Android retain separate signing, build,
store submission, and real-device qualification pipelines.
