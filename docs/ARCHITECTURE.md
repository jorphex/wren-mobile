# Architecture

## System boundary

Wren Mobile owns accounts, public wallet state, approvals, RPC routing, WalletConnect sessions, and
the native vault on one device. Desktop Wren and Wren Companion are neither clients nor authorities.
There is no migration or synchronization protocol between the products.

## Current state

**Wren Mobile 0.1.0 · 2026-11-26**

| Schema                   | Current version | What it describes                                                                                                                     |
| ------------------------ | --------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Public SQLite database   | 31              | On-device public data and migration history. See [SQLite migrations](../src/adapters/sqlite/migrations.ts).                           |
| Native capability status | 8               | Status fields and per-flow capabilities reported by the vault. See [`WrenVaultStatus`](../modules/wren-vault/src/WrenVault.types.ts). |

The database and the native status report use separate version numbers. SQLite v8 was a database
migration. Native status v8 is a bridge contract.

See [Physical-device qualification](#physical-device-qualification) for build gates and the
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
- **Application** owns use cases and coordinates adapters. It never accepts renderer/UI claims for
  the account, chain, target, calldata, signing method, or reviewed bytes.
- **Adapters** contain SDK and platform behavior. SDK objects and errors do not cross into domain
  types.
- **UI** renders application-owned snapshots and returns only bounded user decisions.

## App startup and navigation

### Startup and app entry

Keep Expo SplashScreen visible from module load until fonts and strict public database product
state have settled. After five seconds, a watchdog can reveal a stable waiting screen in the
system font. The watchdog never cancels or races SQLite initialization.

Open the public database once per React Native runtime. React unmounts detach the UI from the
connection. Android can replace the activity while that runtime and its statements are still live.
On initialization failure, close the connection and clear the cached attempt before Retry.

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
Watch and account-free entry have their own paths. See [build gates](#physical-device-qualification).

Recovery depends on which write completed before restart.

- After account admission, offer only the idempotent completion step.
- After native commit without public admission, offer only the matching protected recovery flow
  until admission settles.

The root replaces the route after commit. Protected route admission must wait for that
replacement so it cannot race onboarding unmount.

### Routes and presentation

Wallet, Activity, and Control are Expo Router tabs. Wallet owns the account switcher and
connected-app sheet because they share live account and WalletConnect authority. Open Contacts
and Networks from Control.

Pushed Assets, Earn, Contacts, Networks, and Send routes share Wren screen, list, state, input,
button, and evidence components. Onboarding, account detail, Home, Receive, Activity, Inspector,
and Settings use the same presentation system. Watch account details expose a local label,
full-address copy, removal, and read-only limits.

One process-wide, owner-aware fence admits a single forward route, modal, alert, share, or external
action at a time.

- A pathname change acknowledges a route. A modal acknowledges when shown.
- Alerts and asynchronous platform actions release on dismissal or settlement.
- Backgrounding clears stale ownership. A bounded timeout frees a failed launch.

One fail-closed native Reduce Motion subscription controls nonessential fades.

Use one `WrenScreen` scroll owner, flat ledger and fact rows, fixed action shelves, bounded
short sheets, and full-screen app reviews. On background, app reviews fail closed. Return focus to
the exact launcher or its documented editor fallback. Signing and secret authority remain with the native
flows. Preserve 48 dp buttons, 52 dp fields, and 12 px functional text. Size the tab bar for the
actual accessibility font scale.

## Networks and RPC

The mobile evidence layer uses bounded parsers and configured-RPC policy for simulation,
effects, and traces.

The chain registry tracks the active chain and the enabled WalletConnect chain set. Wallet opens
on a route-local All-networks view and permits any enabled chain. The last view is a public
presentation preference. Enabling a chain preserves compatible sessions. When disabling a
chain, select an enabled fallback if needed and publish the committed configuration. Durably
revoke only sessions whose same-namespace chain, account, and method grants can no longer be met.

SQLite stores validated built-in and custom EVM chains, ordered RPC endpoints, and one
Home-network selection. Migration verifies tables, indexes, foreign keys, and check constraints.
Neither `user_version` nor object names prove validity. Decode data through the domain constructors. A registry read decodes every chain and selection
in one exclusive snapshot. Invalid, missing, disabled, or partial state fails closed. Only
committed application mutations notify mounted consumers. Consumers reread the SQLite snapshot.

Treat public RPC configuration as privacy-sensitive. Accept one to five canonical HTTPS endpoints
with no URL credentials. Bound requests and streamed responses, reject redirects, and time out after
five seconds. A custom endpoint must return the configured `eth_chainId` before admission. Keep URLs,
paths, query values, and remote errors out of logs and diagnostics. Latency and health stay in
process memory.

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

## Send

### Composer and intent

Open Send only for a validated live secret signer selected in durable state. Wallet disables Send
for watch accounts. A direct link without that authority returns home. The composer offers
supported enabled native assets and nonzero discovered ERC-20s. An exact asset deep link selects
its chain before loading authority.

Show the full address before the unverified contact label. Zero amounts, overspending,
and unavailable balances fail closed before review. Every network attempt uses a fresh router for the exact
configuration. Backgrounding or loss of focus cancels work and clears derived evidence. Reload
public authority before continuing.

For execution, rebuild preflight, open protected native review, persist exact signed bytes, and
make at most one submission attempt. Keep rejection, expiry, interruption, submitted, uncertain,
and signed-not-submitted outcomes distinct. Activity resumes recovery without another review or
signature.

The first native-asset transfer intent is for display only. Reread the signer, selected chain, and
exact contact revision from SQLite. Fetch the balance for that signer, chain, and currency. Check
authority again before assembly. Reject the zero address and overspending. The frozen intent is
unpriced and nonconfirmable. It contains no fee, gas, nonce, signature, serialization, or broadcast
shape. Build a new priced review with fresh authority and pinned RPC evidence.

### Native transfer preflight

Build nonconfirmable preflight evidence from the current signer, selected chain, and exact contact
revision. Require an RPC port that matches their chain and ordered endpoint fingerprint. Use one
runtime-allowlisted pinned session.

- Read balance, nonce, and code at the exact anchor hash.
- Check the canonical anchor before and after numeric-only fee history and gas estimation.
- Simulate the exact final transaction at that hash. Require its immediate successor block and a
  matching parent.
- Bind canonical fees, the capped gas limit, simulated gas use, and exact unsigned serialization.
  Retain current and pending balances and nonces, code classifications, a final live chain-ID
  check, and an expiry under one minute.

Ethereum mainnet and Sepolia use EIP-1559 execution fees. Base also calls the canonical
GasPriceOracle at the same block with the exact unsigned type-2 bytes. Include that L1 data fee in
maximum cost and protected review. Missing, malformed, stale, or byte-mismatched Base evidence
fails closed. Other chains remain unsupported. Preflight offers no confirmation, signing, or
broadcast action.

Native Max is short-lived display evidence. Start with a fresh one-wei preflight. Iterate at most
three times on `min(canonical balance, pending balance) - maximum fee`. Show the reserved
worst-case fee and expiry. Clear Max on recipient edit, background, expiry, configuration change,
or failure to converge. Final preflight must independently re-derive Max or reject it as stale.

### Native transfer review

Require fully revalidated preflight. Rust independently parses the exact canonical unsigned
type-2 envelope and
derives the only signing digest. It rejects legacy transactions, contract creation, zero-value
transfers, calldata, access lists, and values outside the reviewed gas and fee profile.

Native-asset transfer review has its own distribution gate and qualification capability. Android
and iOS gate their controllers independently. The bridge receives only public signer, chain,
contact revision, preflight, expiry, and canonical unsigned bytes. It accepts no caller digest,
warning verdict, signature, or approval.

- Derive transaction values and the digest from the fixed 248-byte Rust analysis.
- Bind the review to the reconciled signer, selected chain, and exact configuration fingerprint.
- Require acknowledgment for each warning. Recheck analysis, expiry, lifecycle, capture, and
  derived account around signing, including reanalysis after authentication.
- Finalize canonical signed bytes through Rust and recover the exact admitted signer. JavaScript
  verifies the returned bytes again before outbox persistence.

The controllers have no RPC or broadcast dependency. Persist the signed result in the SQLite
outbox before returning it as non-broadcast evidence. See
[ADR 0008](decisions/0008-native-transfer-execution-boundary.md).

### ERC-20 transfer

The `erc20-transfer-type2-v1` profile takes one selected, persisted token identity. It requires a
positive uint256 amount, zero native value, and exact `transfer(address,uint256)` calldata. It
excludes approvals, permits, multicalls, arbitrary calldata, and generic contract calls.

On Base, use the same byte-bound GasPriceOracle evidence as native Send and the single-call
profile. Check canonical and pending token balances apart from native maximum-fee coverage.
Revalidate the exact token, recipient, and amount before wrapping the completed simulation.
Rust, C ABI, JNI, and Swift bind the signer, chain, RPC configuration, token contract,
token-provenance fingerprint, decimals, and public preflight fingerprint.

JavaScript and both platform launchers still reject before database/RPC or request decoding under
independent literal-false gates. The ABI and native review helpers can be tested. A flag change
alone fails closed until a device-qualified parser, biometric, and vault-signing integration has
been reviewed.

### Outbox and submission

The durable outbox distinguishes signing profiles. Rebuild preflight from the minimal transfer
intent. Before native work, commit a native-random operation ID, exact unsigned serialization,
chain, configuration, preflight, and signer. Verify that signed rows decode as the same canonical
type-2 transaction, recover that signer, and match the locally computed hash before returning
signed evidence.

Rejection or a live review error ends that review as interrupted. Startup atomically interrupts
every restored review. It never reopens or auto-signs them. A restored `submitting` row becomes
`submission-uncertain`. Only old interrupted or submitted history may be pruned.

A privileged submission adapter verifies canonical signed type-2 bytes and their local hash.
It rechecks one endpoint's chain and makes exactly one `eth_sendRawTransaction` call, without
post-dispatch failover. The service checks the enabled persisted chain and exact configuration
fingerprint in the same SQLite transaction that marks the row `submitting`.

Only a matching returned hash gives submitted status. Timeout, remote error, cancellation, a
malformed or mismatched response, and ambiguous final persistence all leave uncertainty. Reconcile
only with exact receipt or transaction evidence for the local hash. An explicit retry resends only
the identical persisted bytes.

Send uses this runtime after a fresh final check and the exact native transfer or ERC-20
capability. Activity can submit a durable `signed` row or reconcile and retry a durable uncertain
row. Neither recovery action opens a new review or signs again.

## Assets and tokens

### Balances and token admission

Assets reads the durable selected account. It can show the active network or all enabled
networks without changing the active chain. Wallet labels fiat totals and explains that each
network has its own native units. Never add unlike native quantities.

Anchor native and token balances to a canonical block on the active network. SQLite keeps
bounded public observations for the exact account ID and address, chain, asset, decimals, and
ordered RPC fingerprint. A matching observation can survive backgrounding or restart as
`last-known` while a fresh foreground read runs.

Withdraw the cached value immediately when account, chain, or RPC authority changes. Never use
cached balances or prices for Send, review, signing, or broadcast. Show unavailable for an
unavailable or malformed response. Show zero only when a read proves it.

Home and Assets share presentation observations for the exact authority within one mounted
product stack. A fresh bounded page can serve route revisits for 30 seconds without a visible
reload. Explicit refresh presents new network work. In a merge, distinguish successful reads,
scheduled failures, and unrequested rows. A successful zero clears the prior observation only
for that exact account, chain, and RPC fingerprint, in memory and SQLite. Label retained
uncovered evidence stale and surface refresh failures.

#### Custom tokens

ERC-20 identity is the canonical chain and contract. Metadata remains local and unverified.
Read native and admitted custom balances at a block hash. A failed token read stays
unavailable without affecting other tokens. Read `balanceOf` with an EIP-1898 block-hash selector
in one pinned session. Reread the numbered block and live chain in that session.

An account-free observer reads one contract at one canonical block on configured RPC. It can
read standard name, symbol, decimals, total supply, and nonempty runtime code. Its immutable
`local-unverified` result binds the endpoint configuration and observation block. The result
cannot confirm an action, create inventory, or prove metadata authenticity.

Add token shows that metadata as `local-unverified`. It can admit only the exact retained
observation through a five-minute, single-use capability held in process memory. The caller
presents the opaque ID and fingerprint. The insert atomically rechecks the enabled chain and
endpoint configuration.

SQLite validates accepted definitions for corruption and stores at most 1,000. Disabling a
chain preserves its tokens. Only custom-chain deletion cascades its definitions. Manage Tokens
includes disabled network records so obsolete entries remain removable.

#### Catalog discovery and search

A generated, revisioned Wren catalog contains 67 allowlisted candidates. It covers Ethereum,
Optimism, Polygon, Base, and Arbitrum. The normalized Uniswap token-list artifacts are
commit-pinned and checked for license and SHA-256.

- Runtime caps are 25 entries per chain, 120 total, and six chains. Each admitted chain has
  its own code-hash-pinned Multicall3 deployment.
- One configured-RPC session checks the runtime code and one canonical anchor. It runs
  sequential batches of at most 24 calls. Caps are 48 KiB calldata, 64 KiB response, and
  a 30-second deadline.
- The portfolio reads at most 32 candidates per chain. Prioritize custom definitions and
  visible known identities. Keep unqueried custom rows unavailable. Show catalog entries
  only after an exact nonzero `balanceOf` result.
- Assets adds a bounded page after a stable viewability delay. Offer explicit refresh.
  Paging retains ready evidence only for the same authority. It provides no signing input.

Discovery excludes indexers, transfer-log scans, remote inventory, runtime catalog updates,
artwork fetches, and background scans. Exact contract identities can select bundled local SVGs
with reviewed provenance. Use a deterministic local mark for the rest. A symbol or remote URI
cannot select artwork.

Add token searches 7,620 pinned offline candidates over the five discovery chains. Show at
most eight results with full addresses. Selection runs fresh RPC preparation and requires
explicit admission. Keep this list distinct from admitted definitions and the native reviewed
catalog. It omits decimals and artwork and includes its MIT notice. It cannot schedule portfolio
scans or authorize signing. Serialized verification checks source and normalized digests. It needs
no runtime service or Desktop dependency. See [source and licenses](../src/domain/tokenDiscoveryCatalog.SOURCE.md).

### Balance privacy

One app-wide visible or hidden preference covers Wallet, Assets, Send, and Activity list and
detail. Keep values masked until the preference validates. Store at most 500 exact selected
account, chain, and ERC-20 hide scopes.

Native asset rows cannot be hidden. Hidden ERC-20s remain recoverable from Manage Tokens, including
after custom definition removal. Removing a custom token purges only its exact cached balance
and price observations. Privacy and hide settings affect presentation only. They never
change on-chain assets, balance evidence, transaction admission, or signing authority.

### Prices and totals

Request current and 24-hour historical USD observations from DefiLlama. Send only the adapter's fixed
native identifier and exact identifiers for locally admitted, proven-nonzero ERC-20s.
Each strict batch caps tokens at 16, URL length at 2,048 characters, and response size at one
MiB. Use a ten-second timeout, global concurrency two, and a 30-second portfolio deadline.

Requests omit wallet addresses and amounts. Together, batches can still reveal the complete
nonzero token set and infer interests. DefiLlama sees the network address and timing.

SQLite can retain account-free `third-party-unverified` prices as `last-known` until refreshed.
Validated batches may fill rows progressively. Failed or unfinished reads stay unavailable.
Use integer microdollars for unit price, daily change, per-asset value, and the portfolio total.
Show a total only when the priced set is complete. See [price safety](SAFETY.md#prices).

## Activity and notifications

### Timeline and clear

Activity reads public transaction facts apart from delivery state. Reparse each local signed
type-2 transaction independently. Project only sender, recipient, value, nonce, hash,
timestamps, and lifecycle. For canonical ERC-20 transfers, derive contract, recipient, and
base-unit amount from the exact profile-bound signed calldata. Mutable metadata cannot
reinterpret history.

A refresh may use one pinned current-chain session to read exact receipts, blocks, and
pending hashes. The reader never trusts remote transaction details, writes SQLite, retries,
or signs. The first canonical receipt shows `confirmed` or `failed` for immediate feedback.
Finality is a different claim. Keep receipt displacement in process memory only.

Poll only while Activity and the app are active. Poll every four seconds in flight and
every fifteen seconds once settled. Allow one cycle at a time, at most 24 entries per cycle,
and concurrency three. Withdraw network observations when hidden. Show interrupted reviews as
local “not sent” events. Nonfinal monitoring ends at 30 days without changing the durable outbox.

Separate row actions submit saved signed bytes or check the exact uncertain hash. An uncertain
retry requires confirmation and sends the identical bytes.

The recent projection caps the screen at 250 rows. It provides exact-field search, kind,
status, and network filters, archive markers, and the global value mask.

- Clear names the eligible completed rows shown. Delete only settled unassociated local
  records whose timestamps still match. Skip changed records and WalletConnect or Earn rows.
- Clear also removes hashed target memory and opted-in recent recipients. It discloses
  removal of every stored settled WalletConnect and incoming-token presentation row.
- Keep older unshown transactions, active or protected transaction families, incoming
  cursors, and Earn state. The cursors keep old logs from returning after Clear.

Settled WalletConnect rows retain only a lossy request-class and outcome projection. Incoming
ERC-20 `Transfer` observations are bounded to recent safe blocks and a small reviewed or custom
token set. Scan only enabled configured RPCs within exact selected account and chain scopes.
Anchor and recheck canonical blocks and configuration before persisting. These observations
can omit native transfers and older or arbitrary tokens. They provide neither an indexer nor
complete history.

Incoming scans and recovery actions require focused foreground ownership. Abort on lifecycle
loss. Ignore late UI success and retain durable submission uncertainty.

### Transaction detail and Inspector

Each retained row can open local read-only detail. Use the route parameter only as identity.
Reread and validate the exact operation. Show bounded facts without exposing the serialized
bytes or calldata. Keep RPC receipt evidence separate from the durable record. Show fee caps,
nonce, calldata length and selector, and profile-bound ERC-20 facts.

The read model takes no pasted input. It performs no ABI, indexer, trace, log, simulation,
explorer, signing, submission, retry, persistence, or sharing work. Poll only while focused and
foregrounded, with the same faster in-flight cadence. Withdraw detail on blur or background.
Drop receipt evidence if the operation or chain configuration changes. Keep local facts if a
historical network is no longer configured. Receipt observations and confirmations cannot
establish finality. Separate outbox commands for exact signed or uncertain submission and
replacement recovery stay on the operation-bound detail route.

The standalone Inspector accepts bounded pasted transactions, calldata, typed data, and
selected JSON-RPC shapes. Canonicalize locally understood fields and decode the small bundled
standard ABI set when possible. Label missing context and untrusted configured-RPC evidence.
The only optional network action is normalized `eth_estimateGas` on the currently configured
chain. Ignore pasted RPC URLs and methods outside the selected shapes. Inspector cannot
write state, reach the vault or review queue, sign, submit, deploy, or verify. It offers no
arbitrary RPC, ABI, or trace tools.

### Local notifications

Local transaction alerts default off. Enabling them requests OS permission. SQLite keeps
at most 1,000 exact operation, hash, and terminal-status reservations.

While the process can run in the background, a bounded observer uses configured RPC. It
admits only defensible confirmed, failed, reorged, 24-hour pending, or 30-day monitoring-stopped
Activity evidence. The durable submission timestamp must be at or after the latest opt-in.
Recheck lifecycle before reserving and before posting. Reserve before scheduling generic local
copy. Deep-link through the validated exact operation route.

Revoked OS permission prevents the observer from starting. Alerts have no remote push service
or background execution guarantee. They carry no addresses, amounts, sound, or badge. They
provide no foreground alert, signing, or broadcast authority.

### Recipient history

Recent recipients default off. Keep up to 50 confirmed native or ERC-20 recipients globally
for at most 365 days. Scope them by selected local account and chain. The shared observer
writes only after a fresh successful receipt for a submission after opt-in. Exclude
WalletConnect, contract, Earn, incoming, failed, and pre-opt-in activity. Disabling recents or
clearing local Activity removes the plaintext entries. A separate erase requires destructive
review.

SQLite keeps bounded outbound-target memory by account, chain, profile, and domain-separated
address hash. It stores no plaintext recipient. Write best-effort only after the durable
outbox reaches `submitted`. A memory write failure cannot change the submission result.
Use it only for “new recipient” risk context. Reject malformed or over-cap storage on read
and write. Account or chain deletion cascades these rows.

## Earn

Pin the curated desktop catalog-v2 semantics. Snapshot and validate its descriptors against
an independent golden digest. The fixed-purpose Kong adapter sends no account or caller
query. Join only bounded `third-party-unverified` observations to the local catalog identities.

The per-vault reader derives deposit asset, shares, asset equivalent, and yvUSD cooldown from
catalog-owned calls at one EIP-1898 block hash. Reread the block and live chain. A malformed
call fails the snapshot. The overview shows the fixed catalog and optional Kong observations.
Detail reads at most one account and vault position on its configured chain.

Qualification-only actions cover pinned Ethereum, Base, and Katana vaults. Serialize allowance
reset, exact approval, and action. Bind each step to fresh configured-RPC preflight, native
review, and its atomic workflow and outbox association. Submit each step at most once.
Recover receipts without signing or resubmitting.

Use automatic fees only. Base binds the canonical Gas Price Oracle L1 data fee to the exact
type-2 bytes. Ethereum and Katana require an explicit zero additional fee. A locked yvUSD exit
can continue only through a receipt-bound parent handoff. The child needs a fresh, independently
anchored quote and preflight that claims the handoff atomically. Keep cancellation and terminal
recovery distinct. Coalesce and bound foreground receipt polling. Blur and background abort
account-bound work.

Ordinary Android and all current iOS Earn execution capabilities remain false. See
[ADR 0011](decisions/0011-dormant-earn-workflow-boundary.md) and
[workflow migrations](../src/adapters/sqlite/migrations.ts).

## Fees and transaction replacement

Fee editing and replacement use separate type-2 contracts. They grant no generic signing authority. Fee editing builds a bounded,
user-selected fee proof from fresh transaction evidence. Replacement reanalyzes one signed
parent and the same-nonce type-2 speed-up or self-cancel candidates before native signing.
Both keep immutable lineage and outbox evidence. Reject changes to signer, chain, nonce,
calldata relationship, or fee floor.

No product route or generic native coordinator reaches these qualification seams directly.
Compose them only when the static qualification identity and exact live native capability
agree. Ordinary distribution and iOS capability gates remain closed.

- Send offers native and ERC-20 fee control.
- WalletConnect accepts only a complete max and priority fee pair.
- Activity offers pending Ethereum, Sepolia, and Base **Speed Up** or cancellation attempts,
  with explicit uncertainty recovery.

For Base, query the code-pinned GasPriceOracle at one canonical configured-RPC anchor. Use the
exact fingerprint-ordered parent and candidate set and replacement bytes. Intent fingerprint
v2 durably binds the results to the persisted exact envelopes. Include the replacement L1 fee
in funding. Android review validates the exact byte set before showing the L1 fee and maximum
network fee.

### Sweep

Sweep is a fixed recipient consolidation plan with at most four native or ERC-20 calls. It is
non-atomic. Freshly preflight, review, sign, persist, and submit each call in order. Never
auto-run another call.

The native continuation session carries only the immediately reviewed sequence. Durable
recovery records receipts and terminal states. It never quotes, signs, resubmits, or starts
the next call. The native Sweep capability and monitor are qualification seams without a
user-facing product route.

## Allowances and revocation

### Token approvals

Control's Token approvals reads at most 500 account-scoped ERC-20 observations from the bounded
submitted outbox. Deduplicate by owner, chain, token, and spender. Only catalog or locally
admitted custom ERC-20s enter the list because ERC-721 shares the `approve` selector. The
projection adds no schema, indexer, history scan, or claim about NFTs or signed permits. Clearing
retained records removes the observations without changing on-chain allowances.

Show twenty rows per page. After local preparation, use at most two concurrent ten-second
reads in a twelve-second budget. Retain completed values and their original checked times
while refreshing the rest. An expired or failed attempt invalidates its older value. Discard
cached evidence on owner, configuration, page, focus, or background changes.

Per-row checks read indexed, fully signature-validated operations. Listing and execution keep
full-store validation. Bind each read to an exact canonical block and recheck its hash, chain,
selected owner, enabled network, and RPC configuration. Distinguish failed reads from zero.
Use validated saved contacts and admitted custom-token metadata for presentation. Keep the
contact source and unverified metadata label. Honor balance privacy and retain access to full
addresses and exact base units. Display labels carry no signing authority.

### Shortcut revocation

Use only the independent native catalog for revocation. Re-admit the selected signing account,
enabled active network, unchanged configured RPC, pinned ERC-20 identity, and exact qualification
capability. Reread a positive allowance before preparing only `approve(observedSpender,0)`.
Reuse contract-call preflight, native review, the outbox, one-shot submission, and receipt
recovery. Cached screen evidence cannot authorize signing.

Custom tokens stay read-only. Ethereum, Sepolia, and Base follow the contract-call
capabilities. Distribution and iOS gates stay closed. Bound RPC preparation to thirty seconds.
Native review follows the exact evidence expiry.

Retain the durable operation ID before submission so errors can open the exact Activity
recovery record. Cancel stale reads when account, network, or focus changes. Preserve the
return surface while the native presenter owns device authentication.

### Broad access in native review

Recognize only exact 68-byte `approve(address,uint256)` and `setApprovalForAll(address,bool)`
calldata with canonical address padding and boolean words. Rust, TypeScript, and each native
decoder independently derive maximum-approval and operator-grant risk bits. The review
commitment and preflight fingerprint bind those bits.

Require a distinct native acknowledgment beyond ordinary contract-call consent. In a sequence,
require acknowledgment for every broad call. Android Earn uses the same guard. iOS Earn
reuses generic contract review. Recognizing a selector cannot prove contract behavior.

V4 shows pinned native catalog units for recognized authority amounts only when the domain
and active chains match. Otherwise show exact base units. Legacy V3 keeps generic review and
omitted-field disclosure for unrecognized authority.

### EIP-7702 awareness and self-revocation

See [ADR 0009](decisions/0009-eip7702-awareness-and-revocation.md) for first-hop delegation
observations, dedicated self-revocation, and the code-clearance rule.

## QR and address input

### Receive

Receive presents the full checksummed address with direct copy. With a valid selected network,
it can render and share `ethereum:<checksummed-address>@<decimal-chain-id>`. Use the exact
requested chain. Fail closed for an invalid or disabled explicit route.

Parse an optional native amount without floating-point arithmetic. Add only
`?value=<canonical-base-unit-integer>`. Exclude token, function, memo, expiry, and arbitrary
query fields. If URI construction fails, hide its QR and URI controls. Keep the validated
address available. This surface provides presentation only.

### Scan and resolve a recipient

Send uses the shared camera lifecycle and its own address parser. Accept only a bounded bare
EVM address or address-only `ethereum:<address>@<chain-id>` URI. Amounts, functions, query
parameters, zero addresses, malformed chains, and WalletConnect payloads fail closed. A
wrong-chain URI never supplies its address to the composer.

Assign each scanner opening a generation. Close, blur, or background invalidates queued
native callbacks before the preview unmount finishes.

Manual input accepts an exact address or normalized ENS name. Resolve ENS only on enabled
configured Ethereum mainnet RPC at one canonical block-hash selector. CCIP-read is unsupported.
Show the full resolved address and allow copy. Require the same address and configuration
when resolving again before review, final preflight, and execution. Only the address conveys
recipient authority.

Watch resolves complete `.eth` names through the same configured Mainnet boundary. Show the
full address and RPC provenance. Re-resolve before one-action admission.

### Contacts and archives

Contacts are public, on-device, and chain-agnostic. Store a stable random local ID, one
immutable checksummed address, a bounded unique label, an optional bounded note, and monotonic
edit times. Local labels and attestations confer no recipient identity or chain support.
Show the full canonical address for confirmation before saving.

Migration and repository reads validate the entire book. Exclusive writes enforce a
1,000-contact cap, deterministic address and label uniqueness, and optimistic timestamps.
Use Expo Crypto's asynchronous native random-byte API for IDs. Fail closed if it is
unavailable. Exclude the development debugger's synchronous fallback.

An outside-Wren-check timestamp records only the user's attestation. On first save or a
new check, record the current monotonic edit timestamp. Later edits can retain that exact
timestamp or remove it. They cannot rewrite or backdate it. Use local contact labels and
explain that Wren does not verify the address. Send revalidates the exact full address and
contact revision.

Search a bounded in-memory view of the validated book. Strict version-1 JSON archives cap
files at one MiB and 1,000 entries. Validate the entire file before a confirmed all-or-nothing
merge. Export discloses that addresses, labels, and notes are plaintext before making a
short-lived cache file. Archives exclude local IDs, timestamps, and outside-Wren attestations.

Import carries a route-owned abort and generation lease through every SQLite await and the
final pre-commit check. Blur, background, cancellation, or a newer attempt expires the lease
and rolls back the transaction. An old preview cannot authorize a later mutation.

## WalletConnect request path

1. WalletKit receives a proposal or request and identifies the topic and peer metadata.
2. The adapter validates shape, expiry, namespace, chain, account, and method.
3. Before any review, a bounded durable journal records the request fingerprint as reviewing.
   A restored review is indeterminate. Never reopen native approval for it.
4. The application normalizes the domain request and assigns a stable local identity.
5. The selected RPC supplies bounded, untrusted fees, balances, code, trace, and simulation evidence.
6. The application freezes the exact review snapshot and presents it.
7. On approval, recheck session, account, chain, method, expiry, lifecycle, and snapshot identity
   before invoking the vault.
8. The vault signs the exact reviewed bytes. Persist the terminal JSON-RPC response before
   delivery. Duplicate or restored delivery replays that response without another native review.
   After delivery, keep a settled tombstone until expiry.

A proposal grants and shows only the intersection of the dapp request, exact live native
capabilities, and supported EIP-155 chains, methods, events, and accounts. The isolated
qualification build has distinct metadata, package, and redirect. It requires a public
Reown project ID at build time. Keep that ID out of artifact reports.

Require wallet confirmation for `wallet_switchEthereumChain`. It can select only an already
enabled configured network. Dapp RPC metadata grants no network authority. Peer metadata
provides labels and risk signals. Treat its identity as unauthenticated unless independently
verified. Never log opaque session topics in production.

Persist local revocation tombstones before WalletKit disconnect. They retain authority across
restart until the SDK confirms removal. Relay delivery can retry the same terminal JSON-RPC
value. The wallet guarantees no repeat review or signing effect. It makes no distributed
exactly-once delivery guarantee.

Use the provider's one revisioned account snapshot for display and proposal approval. Capture
that revision and a monotonic authority epoch. Recheck both after WalletKit approval. Durably
fence and disconnect a returned stale topic.

Registry refresh immediately suspends new admission and retains the last ready transport
identity. Resume atomically with the refreshed account and chain snapshot. Disconnect only
incompatible sessions. Provider unmount withdraws the account and all handlers from the
process-global transport.

### Safe methods and guardrails

Scope durable guardrail rules and EIP-2255-style permissions to one live session. Recheck
authority at request intake, queued change, and immediately before native work. Revoke local
authority before remote settlement.

The qualification runtime advertises a safe method only with a provider-owned,
route-independent review and warning presenter. It needs the configured-chain, custom-token,
permission, guardrail, revocation, and cached-asset ports. Ordinary builds and partial
compositions stay unadvertised. A permissive or no-op presenter cannot substitute.

One bounded FIFO admits safe-method reviews and guardrail warnings. Only one authority
surface can be live. Lifecycle withdrawal terminally rejects queued and settling requests
before clearing topic journals. Include sanitized requester, exact account and chain, all
bounded authority facts, and the complete fingerprint in each review.

Add-chain review shows every persisted RPC, currency, and explorer fact. Its database
notification carries one opaque commit origin. Only the exact settling review survives its own
synchronous registry refresh. Missing or unrelated origins fail closed.

### Pairing and active sessions

Wallet owns the pairing sheet. Mount Expo Camera only when it is focused and the app is
active. Request QR decoding from the back camera only. Unmount on blur, background, error,
or settlement.

Bound and validate the exact v2 pairing URI before handing it to WalletKit. Process one
scan at a time. Keep scanned URIs out of logs and persistence. Offer bounded secure paste
as a fallback. Successful pairing waits for a separate proposal. Review its account, chain,
and method grants through the same request path.

Wait at most 45 seconds for the matching proposal topic. Use bounded, user-safe categories
for timeout, relay authentication, subscription, offline, expired, and duplicate failures.
Close, blur, or background cancels the exact pairing generation. Evict failed shared
WalletKit initialization so Scan again or Paste URI can start a fresh attempt.

Use one bounded EIP-155 projection for active sessions. Include canonical chains from
CAIP-10 account grants even if WalletKit omits `chains`. Exclude methods from foreign
namespaces. For an oversized, malformed, or partial inventory, withhold all permission
facts as unreported.

Show the exact unambiguous account or an explicit multiple or missing state. Show configured
network names or raw CAIP IDs, granted methods, and expiry. Keep session topics internal.

### Message and typed-data signing

Parse `personal_sign` into a short-lived, immutable review. Accept the standard
`[message, address]` and Wren's legacy `[address, message]` orders. Bound the payload and
requester metadata. Escape nonprinting display controls without changing the exact message
bytes. Label peer metadata unverified.

Use the desktop-pinned SIWE parser for SIWE-looking text. Report malformed requests and
origin, account, chain, and time risks. WalletConnect metadata cannot prove origin. Admit
and advertise `personal_sign` only with its exact native capability. That capability is
limited to the Android qualification build. See [ADR 0006](decisions/0006-personal-sign-review-boundary.md).

Use separate exact-byte capabilities for `eth_signTypedData_v3` and `eth_signTypedData_v4`
JSON strings. Keep V3 bounded for legacy compatibility. V4 rejects undeclared or missing
fields, coercion, unsafe JSON numbers, unsupported type aliases, unused or recursive schemas,
and unbounded arrays or text.

Keep the exact UTF-8 bytes, canonical signed tree, and control-escaped display tree distinct.
Verify the EIP-712 domain separator, message hash, and final digest against declared field
order. The JavaScript digest serves testing only. Native code must independently re-derive
review and digest from the exact bytes.

Use the bounded durable WalletConnect intake and native request path. Advertise either
method only with its own exact capability. Ordinary distributions and current iOS keep
both false. See [ADR 0007](decisions/0007-eip712-v4-review-boundary.md).

Show recognized authority only for the exact EIP-2612 `Permit`, DAI `Permit`, Permit2
allowance or transfer, and ERC-3009 transfer, receive, or cancellation forms. Rust derives
structural authority and static risks. Native review derives expiry from a stable clock.
Bind an applicable owner or authorizer to the admitted signer.

Require exact shape and domain. Render near-matches as generic EIP-712. Recognition supplies
explanations and risks. It grants no token metadata authority, method capability, or broader
permission.

## Contract calls and wallet-call bundles

### Wallet-call intent and composition

Validate and fingerprint bounded non-atomic call parameters for one approved account and
chain. Qualification-only EIP-5792 adds durable 100/200/400/500/600 status. It uses one
native bundle review, sequential exact per-call signing and submission, receipt and log
recovery, and chain-scoped settlement.

Advertisement requires both the qualification identity and exact wallet-call capability.
Keep contract-call preflight and native review independently gated so they cannot inherit
native-transfer assumptions. See [ADR 0010](decisions/0010-wallet-call-preparation-boundary.md).

### Single-call preflight and execution

Accept one owned type-2 call for Mainnet, Sepolia, or Base.

- Atomically recheck the admitted signer and selected chain three times.
- Pin one RPC endpoint and bind state reads to one canonical block hash.
- Derive bounded fees and gas. Require a successful successor-block simulation before
  emitting immutable, nonconfirmable evidence.
- Retain exact calldata and bounded target code to rederive risks. Validate and discard
  simulation return data and logs.
- On Base, bind the same-anchor GasPriceOracle L1 data fee to the exact unsigned type-2
  bytes. Include it in funding and protected review.

Execution rebuilds evidence, commits the exact review to the profile-aware outbox, and
invokes only the separately gated native signer. Submit only the resulting durable exact
bytes. Qualification WalletConnect `eth_sendTransaction` and EIP-5792 require their exact
capabilities and current grant, account, and chain authority. The transaction handler
passes the single-element wallet-call parameter array to automatic-fee and fee-edit execution.

Rust reparses the exact unsigned type-2 bytes and bounded sender and target code. It derives
the digest, calldata and code hashes, target class, structural risk bits, and a
domain-separated review commitment. The additive C/JNI ABI returns a fixed 1,116-byte
analysis. To finalize a canonical low-S signature, reanalyze every input and match that
commitment. Keep raw transaction, hash, and recovered signer as internal native evidence.

The profile grants no submission or WalletConnect authority and leaves native-transfer
parsing unchanged. Its additive native bridge and platform review remain behind separate
literal false gates.

TypeScript reconstructs complete preflight before the bridge. Independently decode the
signed result and require canonical low-S bytes, every reviewed field, the exact signer,
and the locally computed hash.

Android and iOS each have a separate contract-call review controller behind a literal false
gate. The controllers distinguish Rust-derived transaction facts and calldata from unverified
app and configured-RPC evidence. Offer optional technical details and require explicit
acknowledgment. Reanalyze after authentication, finalize against the core commitment, and
verify the recovered signer. The signed result remains `broadcastable:false`.

Native admission binds current selected chain and configuration. Both platforms independently
derive the exact framed public preflight fingerprint before review. Treat RPC observations as
advisory unless independently re-observed. Device lifecycle and authentication qualification
remain required before either gate can open.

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

Only private-key reveal offers a secondary native Copy action, with visible and spoken
settlement. Mark the session-labeled clip sensitive. Wren clears it after 60 seconds, on
settlement, or on lifecycle withdrawal only if the exact label and digest prove ownership.
If Android hides clip identity after focus loss, ownership and the timer survive dialog
dismissal. Retry on foreground. Never clear a newer or unverifiable clip. See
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
[build gates](#physical-device-qualification).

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

See [build gates](#physical-device-qualification). Adapter admission and device testing
remain separate gates. See [ADR 0002](decisions/0002-native-core-bridge.md).

### Vault storage and lifecycle

Platform code owns AES-GCM so Android Keystore keys stay non-exportable. Rust owns canonical
framing for byte-compatible envelopes. The platform cipher authenticates all routing metadata.
Android wraps with Keystore. iOS wraps through Keychain and CryptoKit.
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

The Home screen shows a non-dismissible warning for pending seed vaults reported by
reconciliation. Launch native verification one vault at a time. Final Send review keeps
backup status visible. Each action requires its exact native capability.

See [build gates](#physical-device-qualification).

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

A nullable positive deletion timestamp is the irrevocable public queue. Immediately exclude
pending vaults from operational signer reads. Keep them in maintenance inventory until native
deletion confirms. One coordinator fences lifecycle refresh through removal, deletion intent,
native deletion, public finalization, and reconciliation. Native reconciliation epochs also
block late or background work from repopulating cleared caches. The registry cannot store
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

Wren has ordinary Android and iOS distribution builds and a separate Android qualification build.
Ordinary Android and iOS hard-disable secret storage and signing and report those capabilities
as false. The Android qualification build uses a separate package, label, and signature. It may
report only the exact capabilities it exercises. The Status column below is authoritative for
per-flow qualification. Runtime access requires the exact [native capability flag](#capability-status).

Distribution still needs its own device qualification. Host and emulator checks are required
alongside device checks. The iOS source is dormant. Compilation and tests on the required
Apple toolchain remain pending.

| Capability                        | Required retained evidence                                                                                                                                                                                                                                                                                | Status                                           |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| Android secret lifecycle          | API 30+ physical devices<br>strong biometric and device credential<br>create/import/recover/reveal/backup/delete/derived child<br>capture, rotation, background, lock, biometric-set change, process death, storage artifacts, duplicate paths, and accessibility timeout                                 | Pending<br>qualification-only capability         |
| Android personal-sign and EIP-712 | SIWE time transitions, permit deadlines, full disclosure, biometric cancellation/retry, selected-account or reconciliation mutation during authentication, WalletConnect disconnect/expiry, TalkBack and large text                                                                                       | Pending<br>qualification-only capabilities       |
| Android native transfer           | Ethereum mainnet/Sepolia execution fees plus Base exact L1 data-fee evidence<br>selected chain/config mutation during authentication<br>exact outbox persistence/restart<br>offline, timeout, wrong hash, reconcile, and identical-byte retry                                                             | Pending<br>qualification-only capability         |
| Android ERC-20 transfer           | Exact token provenance/decimals/calldata<br>token and native-fee balances including Base L1 data fee<br>signer/chain/config mutation<br>biometric cancellation<br>outbox/restart/submission<br>TalkBack and large text                                                                                    | Pending<br>qualification-only capability         |
| Android contract/wallet calls     | Mainnet/Sepolia execution fees plus Base exact L1 data-fee evidence<br>full calldata/code and non-atomic bundle review<br>configured-RPC advisory labeling<br>signer/chain/config mutation<br>auth cancellation<br>exact signed-byte persistence, ordered settlement, and uncertain recovery              | Pending<br>qualification-only capabilities       |
| Android fixed-policy Earn         | Approval reset/exact/action ordering, locked receipt handoff, lifecycle cancellation, restart recovery, one-shot submission, TalkBack and large text                                                                                                                                                      | Pending<br>qualification-only capability         |
| Android release                   | Signed qualification install and cold start<br>backup-exclusion/restore behavior<br>no secrets in logs, screenshots, recents, or JavaScript<br>native-only private-key clipboard disclosure/sensitive marking/owned-entry clearing<br>recovery phrases remain non-copyable<br>supported API/device matrix | Pending<br>distribution gates stay false         |
| iOS shared boundaries             | Xcode/CocoaPods compile plus device Keychain/LocalAuthentication, lifecycle/capture, VoiceOver, storage, signing-admission, and transaction tests                                                                                                                                                         | Deferred to the macOS/device lane<br>gates false |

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
are reserved for lifecycle, secure input/display, biometrics, protected storage, deep links, backup,
and other genuinely different platform behavior. iOS and Android retain separate signing, build,
store submission, and real-device qualification pipelines.
