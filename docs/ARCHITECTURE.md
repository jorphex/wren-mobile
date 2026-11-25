# Architecture

## System boundary

Wren Mobile owns accounts, public wallet state, approvals, RPC routing, WalletConnect sessions, and
the native vault on one device. Desktop Wren and Wren Companion are neither clients nor authorities.
There is no migration or synchronization protocol between the products.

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

## Product bootstrap and navigation

Expo SplashScreen is prevented from auto-hiding at module load and remains visible until fonts and
the strict public-database product state have settled. A five-second watchdog changes only the
presentation: it may reveal a stable system-font waiting surface, but it never cancels or races
SQLite initialization. Provider initialization failures close their SQLite handle before retry.
The configured native splash and launcher/adaptive/themed icons use the canonical Wren mark rather
than a React-rendered substitute.

Once product state identifies a returning wallet, an opaque app-entry cover locks native authority
and requires strong biometric or system device-credential authentication before revealing React
content. A successful device authentication must republish the exact persisted signer and chain
snapshot before the cover can clear; authentication alone never restores signing authority. The
same boundary runs after genuine background withdrawal; first-run onboarding remains available
without a meaningless lock. Native-owned secret and signing presenters hold a bounded
process-local presentation lease because their OS authentication can temporarily change Android
AppState. Their native capture, lifecycle, and authority controls remain exclusive until terminal
settlement instead of racing a second app-level authentication prompt.

The public database is initialized once per React Native runtime. Android can replace the
activity while that runtime and its SQLite statements are still active. React unmounts detach
the UI from the connection. If initialization fails, Wren closes the failed connection and
clears the cached attempt so Retry can open a new one.

The pinned Android Expo SQLite 57.0.7 teardown guard stops its independent IO queue and drains
started native calls before runtime cleanup releases their handles. Cleanup snapshots the cached
database list before clearing it, so old connections actually close. This prevents an observed
`sqlite3_reset` use-after-free during font-size recreation without changing transaction or recovery
rules. The version-checked patch runs at installation and is checked by serialized verification;
review it when changing the SQLite version. Android autolinking opts this module out of Expo's
precompiled AARs, and the guard check requires that source-build configuration.

Schema v13 stores a singleton public `product_state` row. A newly created database starts in
onboarding; every intact pre-v13 database migrates as returning, including a wallet whose last
account was deliberately removed. Completing onboarding is a durable write performed only after
the selected account path has settled. The isolated Android qualification variant offers native
12-word creation, native CSPRNG private-key creation, mnemonic import, private-key import, a
dedicated Watch form, or account-free entry according to exact native capabilities after an
explicit Welcome route. A restart after account admission but before product completion offers only
the idempotent completion step, never another secret-creation flow. If native durability committed
first, reconciliation instead offers only the matching protected recovery flow until its public
account admission settles. Ordinary
distribution and current iOS secret capabilities remain false. The root owns the post-commit route
replacement so protected route admission cannot race an unmounting onboarding screen.

All user-initiated forward routes, modal launches, alerts, shares, and external actions pass through
one process-wide, owner-aware single-flight fence. Route admission is acknowledged by pathname
change; visible modals acknowledge on show; alerts and asynchronous platform actions release only
on dismissal or settlement. Backgrounding clears stale ownership and a bounded recovery timeout
prevents a failed launch from wedging navigation. Shared motion reads use one fail-closed native
Reduce Motion subscription and disable nonessential fades when requested.

Phase-2 presentation uses one `WrenScreen` scroll owner, flat ledger/fact rows, fixed action shelves,
bounded short sheets, and full-screen app reviews. App reviews fail closed on background, restore the
exact launcher or a documented editor fallback, and are never native signing or secret authority.
Buttons and fields preserve 48/52 dp floors under caller styles, functional text stays at least 12
px, and tab geometry grows with the actual accessibility font scale.

The first signing-domain slice parses only `personal_sign` into an immutable, short-lived review
snapshot. It accepts standard `[message, address]` and Wren-compatible legacy
`[address, message]` ordering, preserves exact message bytes, bounds payload and requester metadata,
escapes non-printing display controls without changing signed bytes, and labels peer metadata as
unverified. SIWE-looking text is parsed with the desktop-pinned SIWE library and reports malformed,
origin/account/chain, and time risks without treating WalletConnect metadata as origin proof. The
method is admitted and advertised only when the exact native personal-sign capability is true; in
the current tree that is limited to the Android qualification build. See
[ADR 0006](decisions/0006-personal-sign-review-boundary.md).

A second signing slice validates explicit `eth_signTypedData_v3` and `eth_signTypedData_v4` JSON
strings through separate exact-byte capabilities. V3 is a bounded legacy-compatibility path; V4
also rejects undeclared or missing fields, value coercion, unsafe JSON numbers, unsupported type
aliases, unused or recursive schemas, and unbounded arrays or text. Both preserve the exact UTF-8
source bytes separately from a canonical signed tree and a control-escaped display tree, and verify
the EIP-712 domain separator, message hash, and final digest against the declared field order. The
JavaScript digest remains test evidence only. A bounded, durable WalletConnect intake and native
request path advertise either method only under its own exact capability. Native code derives its
review and digest again from the exact bytes. Ordinary distributions and current iOS keep both
capabilities false. See [ADR 0007](decisions/0007-eip712-v4-review-boundary.md).

The typed-data authority projection recognizes exact EIP-2612 `Permit`, DAI `Permit`, Permit2
allowance/transfer forms, and ERC-3009 transfer, receive, and cancellation forms for explanation
and risk disclosure. Rust owns the structural authority and static risks; native review derives
time-sensitive expiry from a stable clock and binds an applicable owner/authorizer to the admitted
signer. Exact shape and domain requirements still apply, and near-matches remain generic EIP-712.
Recognition neither supplies token metadata authority nor enables a signing method or a broader
permission.

A separate wallet-call intent boundary validates and fingerprints bounded non-atomic call
parameters for one approved account and chain. Qualification-only EIP-5792 composition adds durable
100/200/400/500/600 status, one native bundle review, sequential exact per-call signing/submission,
receipt/log recovery, and chain-scoped WalletConnect settlement. It is advertised only when the
qualification identity and exact wallet-call capability are both present. Contract-call preflight
and native review remain separate capabilities so they cannot inherit native-transfer assumptions.

The single-call layer accepts only one type-2 Mainnet, Sepolia, or Base call from an owned intent. It
atomically rechecks the admitted signer and selected chain three times, pins one RPC endpoint, binds
state reads to one canonical block hash, derives bounded fee and gas policy, and accepts only a
successful successor-block simulation before emitting immutable, nonconfirmable evidence. The
evidence retains the exact calldata and bounded target code needed to rederive its risk projection;
simulation return data and logs are validated then discarded. A Base call additionally binds the
same-anchor GasPriceOracle L1 data fee to its exact unsigned type-2 bytes and includes it in funding
and protected review. The production execution runtime
rebuilds this evidence, commits the exact review to the profile-aware outbox, invokes only the
separately gated native signer, and submits only the resulting durable exact bytes. Qualification
WalletConnect `eth_sendTransaction` and EIP-5792 can invoke this profile only while their exact
capabilities and current grant/account/chain authority remain valid.

A separate Rust contract-call profile now reparses the exact unsigned type-2 bytes and bounded
sender/target code observations. It derives the signing digest, calldata and code hashes, target
classification, structural risk bits, and a domain-separated review commitment. Its additive C/JNI
ABI returns one fixed 1,116-byte analysis and finalizes only a canonical low-S signature after
reanalyzing every input and matching that commitment; the resulting raw transaction, hash, and
recovered signer remain internal native evidence. This profile does not widen native-transfer
parsing, grant submission authority, or enable a WalletConnect capability. Its additive native
bridge and platform review remain behind separate literal false gates.

The matching TypeScript signing boundary reconstructs the complete preflight before crossing the
bridge and independently decodes any returned signed transaction, requiring canonical low-S bytes,
every reviewed field, the exact signer, and the locally computed hash. Android and iOS now each have
a separate contract-call review controller behind a literal false gate. They render Rust-derived
transaction facts and calldata separately from explicitly unverified app/configured-RPC evidence,
retain optional technical disclosure, require explicit review acknowledgment, reanalyze after native
authentication, finalize against the core review commitment, and verify the recovered signer. The
signed result remains `broadcastable:false`. Native admission binds the current selected chain and
configuration, and both platforms independently derive the exact framed public preflight
fingerprint before review. RPC observations remain explicitly advisory unless they are independently
re-observed; device lifecycle/authentication qualification is still required before either gate can
be enabled.

Token-authorization presentation recognizes only exact 68-byte `approve(address,uint256)` and
`setApprovalForAll(address,bool)` calldata with canonical address padding and boolean words. Rust,
TypeScript, and each native decoder independently derive the maximum-approval/operator risk bits;
those bits remain inside the existing review commitment and preflight fingerprint. Broad access
requires a distinct native acknowledgment in addition to ordinary contract-call consent. Sequential
bundle consent independently requires each broad call’s acknowledgment; Android Earn applies the
same guard, and iOS Earn reuses generic contract review. Selector
recognition does not prove contract behavior. V4 recognized-authority amounts use only the pinned
native catalog when domain and active chains agree, with exact base-unit fallback. Legacy V3's
unrecognized-authority projection is unchanged.

Control's Token approvals route derives at most 500 account-scoped ERC-20 observations from the
existing bounded submitted outbox, deduplicated by owner, chain, token, and spender. Only pinned
catalog or locally admitted custom ERC-20 identities enter the list because ERC-721 shares the
`approve` selector. There is no new schema, external indexer, history scan, or claim about NFT or
signed-permit authority. Clearing retained transaction records also removes these observations;
it never revokes an allowance. Twenty rows per page use at most two concurrent ten-second reads
within a twelve-second read budget after local preparation. Refresh retains completed values with
their original checked times and resumes the remaining rows; an expired or failed attempt invalidates
its older value. Cached page evidence is discarded on owner/configuration/page/focus/background
changes. Per-row observation checks use an indexed, fully signature-validated operation read;
listing and execution retain their existing full-store validation. Each read binds an exact canonical block, rechecks its hash,
chain, selected owner, enabled network, and RPC configuration, and distinguishes failure from zero.

Approval-list presentation may use validated saved contacts and admitted custom-token metadata.
Saved names remain labeled as contacts, and contract-reported metadata remains unverified; full
addresses and exact base-unit disclosure stay available, including balance privacy. These labels
never enter signing authority, and only the independent native catalog enables shortcut revocation.

Add token's offline candidate catalog is separate from both admitted token definitions and the
native reviewed catalog. Bounded local search includes only five existing discovery chains and
renders at most eight full-address results. Selection calls the existing fresh RPC preparation
and explicit admission flow. The pinned data omits decimals and artwork, embeds its MIT notice,
and cannot schedule portfolio scans or authorize signing. Source and normalized digests are
checked during serialized verification without a runtime service or Desktop dependency.

Shortcut revocation independently re-admits the selected signing account, enabled active network,
unchanged configured RPC, pinned ERC-20 identity, and exact qualification capability. It rereads
positive allowance before preparing only `approve(observedSpender,0)`, then reuses the existing
contract-call preflight, native review, outbox, one-shot submission, and receipt recovery. Cached
screen evidence cannot authorize signing. Custom observations remain read-only, and Ethereum,
Sepolia, and Base follow the existing contract-call capabilities; distribution and iOS gates stay
closed. Preparation keeps its thirty-second RPC deadline; native review is bounded by the existing exact
evidence expiry rather than that preparation timer. WalletConnect transaction handlers pass the
required single-element wallet-call parameter array to both ordinary and fee-edit execution.
The route retains the durable operation ID before submission so a subsequent error still opens
that exact Activity recovery record. It cancels stale reads on account/network/focus changes and preserves the return
surface while the native presenter owns device authentication.

Type-2 fee editing and replacement are separate narrow contracts, not generic transaction signing.
Fee editing prepares a user-selected, bounded fee proof from fresh transaction evidence; replacement
reanalyzes one signed parent and a same-nonce type-2 speed-up or self-cancel candidate set before
native signing. Both retain immutable lineage/outbox evidence and reject changed signer, chain,
nonce, calldata relationship, or fee floor. They are admitted-only qualification seams: no product
route or generic native coordinator reaches them directly. The qualification product runtime may
compose them only after both the static qualification identity and exact live native capability agree.
Send exposes native/ERC-20 fee control; WalletConnect admits only a complete max/priority fee pair;
Activity exposes pending Ethereum, Sepolia, and Base Speed Up and cancellation attempts with
explicit uncertainty recovery. Each Base observation calls the code-pinned GasPriceOracle for the
exact fingerprint-ordered parent/candidate set and replacement bytes at one canonical configured-RPC
anchor. Intent fingerprint v2 durably binds those values to the already persisted exact envelopes;
funding includes the replacement L1 data fee, and Android native review validates the exact byte set
before showing both the L1 fee and maximum network fee. Ordinary distribution and iOS capability
gates remain closed.

Sweep is a fixed, at-most-four-call recipient consolidation plan. Each native/ERC-20 transfer is
freshly preflighted, reviewed, signed, persisted, and submitted in order; it is explicitly
non-atomic and never auto-runs a remaining call. Native continuation session state can carry only
the immediately reviewed sequence, while durable recovery records receipts and terminal states but
never quotes, signs, resubmits, or starts the next call. The native Sweep capability and recovery
monitor are qualification seams, not a user-facing product flow.

## WalletConnect request path

1. WalletKit receives a proposal or request and identifies the session topic and peer metadata.
2. The transport adapter validates shape, expiry, namespace, chain, account, and allowed method.
3. Before any review effect, a bounded durable journal records the request fingerprint as reviewing.
   Restored reviewing state is treated as indeterminate and never relaunches native approval.
4. The application normalizes the request into a Wren domain request with a stable local identity.
5. The selected RPC supplies bounded, untrusted evidence such as fees, balances, code, traces, and
   simulation results.
6. The application freezes the exact review snapshot and presents it to the UI.
7. On approval, the application rechecks session, account, chain, method, expiry, lifecycle, and
   snapshot identity before invoking the vault.
8. The vault signs the exact reviewed bytes. Before transport delivery, the application durably
   records the terminal JSON-RPC response. Duplicate or restored delivery retries that response
   without repeating native review; successful delivery records a settled tombstone until expiry.

Session proposals grant and display only the intersection of dapp requests, exact live native
capabilities, and Wren-supported EIP-155 chains, methods, events, and accounts. The isolated
qualification metadata, package, and redirect are distinct from ordinary Wren, and its Reown
project ID is required at build time but never treated as a secret or written to artifact reports.
`wallet_switchEthereumChain` requires a wallet-owned confirmation and can select only an already
enabled configured network; arbitrary dapp RPC metadata is not network authority. Peer metadata is
a label and risk signal, not authenticated identity
unless independently verified. Session topics are opaque identifiers and must never appear in
production logs. Local revocation tombstones are persisted before WalletKit disconnect and remain
authoritative across restart until SDK session removal is confirmed. Response delivery may retry
the same terminal JSON-RPC value; the guarantee is no repeated wallet review/signing effect, not
distributed exactly-once relay delivery.

Session guardrails and WalletConnect safe-method handling scope durable rules and EIP-2255-style
permissions to one live session. They recheck authority at request, queued-change, and
immediately-before-native phases, and revoke local authority before remote settlement. The
qualification runtime advertises a safe method only when the provider owns the route-independent
review/warning presenter and the configured-chain, custom-token, permission, guardrail, revocation,
and cached-asset ports are all composed. Ordinary builds and partial compositions remain
unadvertised; there is no permissive or no-op presenter fallback.

Safe-method reviews and guardrail warnings share one bounded FIFO, so only one authority surface can
exist at a time and lifecycle withdrawal terminally rejects every queued or settling request before
topic journals are cleared. Every review carries sanitized requester, exact account and chain, full
bounded authority facts, and a complete fingerprint. Add-chain review shows every persisted RPC and
currency/explorer fact. Its database notification carries one opaque commit origin: only that exact
settling add-chain review survives its own synchronous registry refresh; absent or unrelated origins
remain fail-closed.

The provider exposes one revisioned account snapshot for proposal display and approval. Transport
captures that revision plus a monotonic authority epoch, rechecks both after WalletKit approval, and
durably fences/disconnects a returned stale topic. Account/chain registry refresh synchronously
suspends new admission but retains the last ready transport identity; the refreshed snapshot resumes
atomically and disconnects only sessions that are actually incompatible. True provider unmount
withdraws the account and all handlers from the process-global transport.

WalletConnect pairing is a Wallet-owned sheet. Its Expo Camera preview mounts only while the sheet
is focused and the application is active, requests only QR decoding from the back camera, and
unmounts on blur, background, error, or settlement. Wren length-checks and validates an exact v2
pairing URI before WalletKit, processes only one scan at a time, and retains no scanned URI in logs
or persistence; bounded secure paste remains the fallback. Successful pairing moves to a waiting
state until WalletKit supplies a separate proposal, whose account/chain/method authority is still
reviewed through the request path above.

Pairing waits at most 45 seconds for the matching proposal topic. Timeout, relay authentication,
subscription, offline, and expired-or-duplicate failures collapse to bounded user-safe categories;
closing, blurring, or backgrounding cancels the exact pairing generation. A failed shared WalletKit
initialization is evicted so Scan again or Paste URI can create a fresh transport attempt.

Active-session presentation is derived from one bounded EIP-155-only projection. Networks include
canonical chains carried by CAIP-10 account grants even when WalletKit omits the optional `chains`
array; methods from foreign namespaces never appear as EVM grants. Oversized, malformed, or partial
permission inventories withdraw all permission facts as not reported rather than showing a
truncated grant. The sheet displays the exact unambiguous account or an explicit multiple/missing
state, configured network names or raw CAIP IDs, granted method names, and expiry. Session topics
remain local transport identifiers and are never rendered.

Receive is a wallet-owned presentation surface, not payment authority. It always presents the full
checksummed address and permits direct copy. When the selected EVM network is valid, it may
also render and share `ethereum:<checksummed-address>@<decimal-chain-id>`. An optional user-entered
native amount is parsed without floating-point arithmetic and adds only
`?value=<canonical-base-unit-integer>`. There are no token, function, memo, expiry, or arbitrary
query fields. URI construction failure degrades only the QR and URI controls; the independently
validated address remains available.

Send reuses the camera lifecycle shell but not the WalletConnect parser. Recipient scanning accepts
only a bounded bare EVM address or an address-only `ethereum:<address>@<chain-id>` URI. Amounts,
functions, query parameters, zero addresses, malformed chains, and WalletConnect payloads fail
closed; a wrong-chain URI never exposes its address to recipient state. Each scanner opening owns a
generation, and closing, blurring, or backgrounding invalidates queued native callbacks before the
preview unmount completes.

Manual recipients may be an exact address or normalized ENS name. ENS resolution uses only the
enabled, configured Ethereum mainnet RPC and one canonical block-hash selector; CCIP-read is not
supported. The resulting full address is the only authority and remains visible and copyable.
Name-to-address evidence is re-resolved to the same address and configuration before review, final
preflight, and execution. Contacts remain immutable-address local labels rather than name-service
authority.

The chain registry distinguishes the active chain from the enabled WalletConnect capability set.
Wallet opens on a route-local All-networks view and can select any enabled chain; the last view is a
public presentation preference. Enabling an additional chain preserves compatible sessions. Disabling a
chain immediately selects an enabled fallback when needed, publishes the committed configuration,
and durably revokes only sessions whose
same-namespace chain/account/method grant is no longer satisfiable.

RPC configuration is public but privacy-sensitive. The adapter accepts one to five canonical HTTPS
endpoints without URL credentials, uses bounded JSON-RPC requests and streamed responses, rejects
redirects, and applies a five-second timeout. A custom endpoint must return the configured
`eth_chainId` before its configuration is admitted. Endpoint URLs, paths, query values, and remote
error text are not logged or exposed as diagnostics; latency and health are process-local evidence.
The Networks UI projects only coarse, exact-configuration router outcomes for five minutes. It
does not probe merely to paint a status, identify an endpoint before a verified response, or expose
endpoint URLs, latency, or remote error detail.

Native and token balances are bound to a canonical block observation for the active network.
Schema v12 retains bounded public presentation observations keyed by exact account ID/address,
chain, asset, decimals, and ordered RPC configuration fingerprint. A matching value may remain
visible across backgrounding or process restart as explicitly last-known evidence while a fresh
foreground read runs. Account, chain, or RPC authority changes synchronously withdraw it, and no
send, review, signing, or broadcast path accepts cached balance or price evidence. An unavailable or
malformed RPC response is never represented as a zero balance.

Within one mounted product stack, Home and Assets share exact-authority presentation evidence. A
fresh bounded page may be reused for 30 seconds on route revisit without a visible reload; explicit
refresh always performs and presents new network work. Page merges distinguish successfully
observed—including exact zero—assets from scheduled failures and unrequested rows. Successful zero
coverage retires the prior observation in memory and SQLite for only the exact account, chain, and
RPC fingerprint; retained uncovered evidence is labeled stale, and refresh failure remains visible.

Schema v16 adds presentation-only balance privacy: one app-wide visible/hidden preference and at
most 500 exact selected-account, chain, and ERC-20 hide scopes. Until that preference is validated,
account-derived values stay masked. Native assets cannot be hidden; hidden ERC-20s remain
recoverable from Manage Tokens even after a custom definition is removed. Removing a custom token
purges only its exact cached balance and price observations. Wallet, Assets, Send, and Activity
list/detail consume the same global preference and default to masked while it is unresolved.
Privacy and hide state never alter on-chain assets, balance evidence, transaction admission, or
signing authority.

Wallet may separately request DefiLlama's fixed built-in native identifier plus exact locally
admitted token identifiers for current and 24-hour historical USD observations. Only ERC-20s with a
proven nonzero balance are included alongside the adapter's fixed native identifier. Each strict
provider response remains capped at 16 tokens, a
2,048-character URL, one MiB, and ten seconds; the application schedules those responses with global
concurrency two and a 30-second portfolio deadline. The request is account-free and never includes
the wallet address or amount, but multiple batches can still reveal the full nonzero token set and
fingerprint the user's interests; DefiLlama also observes network address and timing. Evidence
is labeled `third-party-unverified`; schema v12 may retain it as account-free presentation data and
marks it last-known until refreshed. Validated batches may progressively fill individual rows, while failed or unfinished batches remain
unavailable rather than becoming zero. Integer microdollar math drives display-only unit price,
24-hour change, per-asset holding value, and a complete portfolio total; an incomplete priced set
never becomes a partial total. Quotes cannot affect balances, inventory, transaction review,
signing, or broadcast authority.

Multi-call RPC evidence must use a bounded read session pinned to one active endpoint. Opening the
session rechecks `eth_chainId` on that exact endpoint; the session permits at most 16 consumer calls
and 30 seconds, applies the normal per-call/body limits, aborts peers on failure, and never fails over
mid-snapshot. Generic requests and pinned sessions first enforce the adapter's explicit read-only
method policy; sessions additionally copy and enforce each consumer's strict, non-empty allowlist.
Neither route can be repurposed for signing or broadcast. An opaque fingerprint binds the session's
exact ordered endpoint configuration to its consumer. A retry on another endpoint starts a wholly
new evidence attempt.

The initial native-asset Send object is a display-only transfer intent, not an unsigned transaction.
Its application builder rereads the admitted signer, selected chain, and exact contact revision from
SQLite, fetches a balance bound to that signer/chain/currency, then rechecks authority before
assembly. The zero address and overspend fail closed. The frozen result is explicitly unpriced and
nonconfirmable and contains no fee, gas, nonce, signature, serialized transaction, or broadcast
shape. The separate pinned-session preflight constructs a new priced evidence review from fresh
authority and coherent RPC evidence; it never promotes this display intent in place.

The first native-transfer preflight is a second, separately constructed evidence object and remains
explicitly nonconfirmable. It rereads signer, selected chain, and exact contact revision; requires an
RPC port whose chain and ordered endpoint fingerprint match that selection; and uses one runtime-
allowlisted pinned session. Balance, nonce, and code reads select the exact anchor hash. Numeric-only
fee history and gas estimation are bracketed by canonical anchor checks, while the exact final
transaction is simulated on the anchor hash and must produce its immediate successor block with a
matching parent. The review binds canonical fees, a capped gas limit, simulated gas use, serialized
unsigned bytes, current and pending balance/nonce, code classifications, a final live chain-ID
check, and a sub-minute lifetime. Ethereum mainnet and Sepolia use the EIP-1559 execution-fee rail.
Base additionally calls the canonical GasPriceOracle at the same block anchor with the exact
unsigned type-2 bytes; that transaction-bound L1 data fee is included in maximum cost and protected
review. Missing, malformed, stale, or byte-mismatched Base evidence fails closed. Other chains remain
unsupported. This stage exposes no confirmation, vault-signing, or broadcast operation.

The gated execution boundary accepts only a fully revalidated instance of that evidence. Rust
independently parses the exact canonical unsigned type-2 envelope, rejects legacy transactions,
contract creation, zero-value transfers, calldata, access lists, and values outside the reviewed gas
and fee profile, and derives the only signing digest. Independently gated Android and iOS native
controllers rerun that analysis after authentication, derive the exact admitted signer, and use Rust
to finalize canonical signed bytes and recover the signer. JavaScript verifies the returned bytes
again before they can enter the durable outbox.

Native Max is short-lived display evidence, not a retained amount shortcut. It starts with a
one-wei fresh preflight, converges at most three times on
`min(canonical balance, pending balance) - maximum fee`, and exposes the reserved worst-case fee and
expiry. Any recipient edit, background transition, expiry, configuration change, or convergence
failure clears the derived amount. Final preflight independently rebuilds the same Max or rejects it
as stale.

ERC-20 transfer preparation has a distinct `erc20-transfer-type2-v1` profile. It admits one selected
persisted token identity, a positive uint256 amount, zero native value, and exactly
`transfer(address,uint256)` calldata; approval, permit, multicall, arbitrary calldata, and generic
contract-call authority have no representation. On Base, this exact transfer rail uses the same
transaction-bound GasPriceOracle evidence as native Send and the separate single-call profile.
Fresh canonical/pending token balances remain separate from native maximum-fee coverage, and the
completed simulation rail is wrapped only after exact token/recipient/amount revalidation. Rust,
the C ABI, JNI, and Swift bridge bind the
signer, chain, RPC configuration, token contract, token-provenance fingerprint, decimals, and public
preflight fingerprint. JavaScript and both platform launchers still reject before database/RPC or
request decoding under independent literal-false gates. The native review helpers and ABI are
therefore testable but intentionally not an enable-ready signing path; flipping a boolean continues
to fail closed until a later device-qualified parser, biometric, and vault-signing integration is
reviewed.

Schema v15 provides the current separate durable, profile-discriminated transaction outbox. Application orchestration rebuilds a
fresh preflight from the minimal transfer intent and commits a native-random operation ID plus exact
unsigned serialization, chain, configuration, preflight, and signer before native work begins.
Signed rows must decode as the same canonical type-2 transaction, recover that signer, and match the
locally computed hash before signed evidence returns to its caller. Rejected/live-error reviews are
terminally interrupted; startup atomically interrupts every process-restored review, which never
reopens or auto-signs. Startup also converts a restored `submitting` row to
`submission-uncertain`. Only old interrupted/submitted history may be pruned.

Generic RPC remains read-only. A separate privileged adapter validates canonical signed type-2
bytes and their local hash, rechecks one endpoint's chain, and makes exactly one
`eth_sendRawTransaction` call without post-dispatch failover. Its application service validates the
enabled persisted chain and exact configuration fingerprint in the same SQLite transaction that
moves the outbox to `submitting`. Exact returned-hash success becomes submitted; every timeout,
remote error, cancellation, malformed or mismatched response, or final persistence ambiguity stays
uncertain. Reconciliation uses only exact receipt/transaction evidence for the local hash, and an
explicit retry can resend only the identical persisted bytes. The Send route uses this runtime only
after a fresh final check and the exact native-transfer or ERC-20 capability. Activity may submit a
durable `signed` row or reconcile/retry a durable uncertain row; neither action creates a new review
or signature.

Public transaction activity is a separate read model, not another outbox state machine. The
production Activity timeline reader
independently reparses each locally persisted signed type-2 transaction and projects only its local
sender, recipient, value, nonce, hash, timestamps, and lifecycle. Canonical ERC-20 transfers are
projected from their exact profile-bound signed calldata as token contract, recipient, and base-unit
amount; mutable catalog metadata never reinterprets history. A refresh may use one pinned
current-chain session for exact receipt, block, and pending-hash evidence; it never trusts remote
transaction details, writes SQLite, retries submission, or calls native signing. The first canonical
receipt becomes `confirmed` or `failed` for immediate feedback; that status is not a chain-finality
claim. Receipt displacement is retained only in process-local evidence. The Activity-screen observer polls only
while the tab and application are active, uses a four-second cadence while a local transaction is
in flight and a fifteen-second settled cadence, prevents overlapping cycles, bounds each cycle to 24
entries with concurrency three, and withdraws retained network evidence when hidden. Interrupted
reviews are explicit local “not sent” events; nonfinal monitoring stops after 30 days without
changing the durable outbox. Explicit row actions are a separate command path: a signed row can
submit its saved bytes, while an uncertain row must check its exact hash before a confirmed retry
of the identical bytes. Schema v23 adds local exact-field search, kind/status/network filters, and
archive markers. Explicit clear removes only settled unassociated local records whose timestamp
still matches, also clears hashed target memory and opted-in recent-recipient presentation, and
skips WalletConnect/Earn-owned or changed rows. Schema v25 adds a deliberately lossy projection of
settled WalletConnect request class/outcome and bounded recent incoming ERC-20 `Transfer` logs. The
incoming reader scans only enabled configured RPCs, a small reviewed/custom token set, recent safe
blocks, and exact selected/account-chain scopes; it anchors and rechecks canonical blocks and
configuration before persistence. Clear removes those presentation rows but preserves cursors so
old logs do not reappear. These observations are neither an indexer nor comprehensive account
history, and native transfers or older/arbitrary tokens can be absent.

The Activity screen is capped to a recent 250-row projection. Its clear action therefore names the
eligible completed transaction rows currently shown, while separately disclosing that every stored
settled WalletConnect and incoming-token presentation row is removed. Older unshown transaction
records, incoming cursors, active/protected transaction families, and Earn state remain. Incoming
scans and recovery actions require focused foreground ownership and are aborted on lifecycle loss;
late UI success is ignored while submission uncertainty remains durable.

Each retained timeline row may open a strictly read-only local detail route. The route parameter is
identity only: the application rereads and revalidates the exact operation, reconstructs bounded
transaction facts without exposing serialized bytes or calldata, and keeps configured-RPC receipt
evidence separate from the durable local record. The inspector shows fee caps, nonce, calldata byte
count and selector, plus profile-bound ERC-20 facts. This read model accepts no pasted input and
performs no ABI, indexer, trace, log, simulation, explorer, signing, submission, retry, persistence,
or sharing work. It polls only while focused and foregrounded, uses the same faster in-flight cadence,
withdraws all detail on blur/background, discards receipt evidence after operation or
chain-configuration drift, and keeps local facts available when a historical network is no longer
configured. Receipt observations and confirmations are never a finality claim. The route composes a
separate command shelf: exact signed/uncertain submission and replacement recovery actions remain on
this operation-bound Activity detail rather than a hash-only success screen.

The separate read-only Inspector accepts bounded pasted transactions, calldata, typed data, and
selected JSON-RPC request shapes. It canonicalizes only locally understood fields, decodes a small
bundled standard ABI set when possible, labels missing context and untrusted configured-RPC evidence,
and never writes state or reaches the vault, review queue, signing, or submission paths. Its only
optional network effect is normalized `eth_estimateGas` through the currently configured chain;
pasted RPC URLs and arbitrary methods never become transport authority. It is not an arbitrary RPC,
ABI, trace, deployment, verification, or transaction-execution tool.

Schema v17 adds one default-off local transaction-notification preference plus at most 1,000 exact
operation/hash/terminal-status delivery reservations. Enabling it explicitly requests OS alert
permission. While the application process can still run in the background, a separate bounded
observer may use configured RPCs to admit only defensible confirmed, failed, reorged, 24-hour
pending, or 30-day monitoring-stopped
Activity evidence whose durable recorded submission timestamp is at or after the latest opt-in
timestamp. It reserves before scheduling generic local copy and deep-links through a validated exact
operation route. Lifecycle is rechecked before reservation and again before posting. There
is no remote push service, background execution guarantee, address or amount in OS
content, foreground alert, sound, badge, or signing/broadcast authority. Revoked OS permission
prevents the background observer from starting.

The production Assets route reads the durable selected account for either the active network or a
route-local All-networks view over enabled chains; All does not change the active chain. Wallet may
show a fiat-only total over available priced balances and explicitly states that native units vary
by network; it never combines unlike native quantities. Native balance and each accepted custom
ERC-20 use block-hash-anchored evidence; a failed
token read stays unavailable rather than becoming zero or poisoning peers. ERC-20 identity is the canonical
chain plus contract, metadata is always local and unverified, and `balanceOf` is executed against an
EIP-1898 block-hash selector in one pinned session. The same session rereads the numbered block and
live chain before returning. A separate account-free observer can read one contract's
standard name, symbol, decimals, total supply, and nonempty runtime code from the configured RPC at
one canonical block. Its immutable evidence is explicitly local-unverified, nonconfirmable, and
bound to the endpoint configuration and observation block; it cannot create inventory or claim
metadata authenticity. A process-local five-minute review capability can persist only the exact
retained observation after a user-facing caller later presents its opaque ID and fingerprint; the
capability is single-use, restart-ephemeral, and the insert atomically rechecks the enabled chain and
endpoint configuration. Schema v8 stores at most 1,000 such accepted definitions with exact
corruption checks, retains them while a chain is disabled, and cascades them only when a custom chain
is deleted. Add-token review observes standard metadata without sending an account, labels it
local-unverified, and admits only its retained single-use capability. Management includes disabled
network records so stale tokens remain removable. Separately, a generated revisioned Wren catalog
contains 67 explicitly allowlisted candidates across Ethereum, Optimism, Polygon, Base, and
Arbitrum, derived from commit-pinned, license- and SHA-256-verified normalized Uniswap token-list
artifacts. Runtime policy permits at most 25 entries per chain, 120 total, and six chains; each
admitted chain has an independently code-hash-pinned Multicall3 deployment. One configured-RPC
read session checks that runtime code, one canonical anchor, and sequential batches of at most 24
calls under 48 KiB calldata, 64 KiB response, and a 30-second deadline. The portfolio reads at most
32 token candidates per chain, prioritizes custom definitions and currently visible known
identities, retains unqueried custom rows as unavailable, and displays catalog entries only after an
exact nonzero `balanceOf` result. The Assets route promotes a bounded viewport page after a stable
viewability delay and exposes an explicit refresh; paging retains only same-authority ready evidence
and never becomes signing input. This is
bounded catalog discovery, not arbitrary-token discovery: there is no indexer, transfer-log scan,
remote inventory, runtime catalog update, artwork fetch, or background scan. Exact contract
identities may select bundled, provenance-reviewed local SVG artwork; identities without admitted
artwork use a deterministic local mark and never a symbol or remote URI. Wallet may quote only
the resulting proven-nonzero inventory through the account-free DefiLlama boundary; quote evidence
never promotes a token into inventory.

Earn begins with local policy rather than remote discovery. The complete curated desktop catalog-v2
semantics are descriptor-snapshotted, validated, and pinned by an independent golden digest. A
separate fixed-purpose Kong adapter sends no account or caller query and may return only bounded,
third-party-unverified observations joined to those local identities. A separate per-vault position
reader derives deposit-asset, share, asset-equivalent, and yvUSD cooldown evidence from catalog-owned
calls at one EIP-1898 block hash, then rereads the block and live chain. Malformed calls fail the
whole snapshot rather than becoming partial zeros. The overview joins the fixed local catalog with
optional account-free Kong observations, and detail reads at most one account/vault position through
its configured chain. Qualification-only actions cover the pinned Ethereum, Base, and Katana
catalog, serialize allowance reset/exact/action steps, bind every step to native review and the
profile-aware outbox, submit at most once, and recover receipts without signing or resubmitting.
Earn uses automatic fees only: Base binds the exact type-2 bytes to its canonical Gas Price Oracle
L1-data-fee result, while Ethereum and Katana require an explicit zero additional fee. Locked yvUSD
may continue through a receipt-bound parent handoff only after a fresh, independently anchored child
quote/preflight atomically claims it; cancellation and terminal recovery retain their distinct
states. Foreground recovery coalesces and bounds receipt polling; blur/background aborts
account-bound work. Ordinary Android and all current iOS Earn execution capabilities remain false.

Wallet, Activity, and Control are Expo Router tab destinations. Account switching and connected-app
review remain Wallet-owned sheets because they share the live account and WalletConnect authority;
Control is the canonical route to Contacts and Networks management. Pushed Assets, Earn, Contacts,
Networks, and Send screens share Wren screen, list, state, input, button, and evidence primitives.

The React Send route exists only when the durable selected account is a validated live secret
signer; Wallet disables Send for a watch account and a direct route without that authority returns
home. The composer can choose a supported enabled native asset or a nonzero discovered ERC-20; an
exact asset deep link switches the active chain before loading its authority. Full addresses precede
explicitly unverified contact labels, zero/overspend and unavailable balances block review, and every
network attempt uses a fresh exact-configuration router. Background or focus loss cancels work,
clears derived evidence, and reloads public authority before continuing. Execution rebuilds
preflight, enters the protected native review, persists exact signed bytes,
and makes at most one submission attempt. Rejection, expiry, interruption, submitted, uncertain,
and signed-not-submitted outcomes remain distinct; recovery continues from Activity without a new
review or signature.

## Vault boundary

The vault is a typed native module with Swift and Kotlin adapters around one reviewed cryptographic
core where practical. JavaScript receives public addresses, capabilities, status, and signatures;
it does not receive seeds or private keys.

Native status schema v8 is an exact-key contract. Alongside fixed implementation, ABI/self-test,
lock, wallet-count, and qualification fields, it carries independent booleans:
`canStoreSecrets`, `canImportKeystore`, `canDeriveSeedAccounts`, `canSignPersonalMessage`,
`canSignEip712V3`, `canSignEip712V4`, `canSignNativeTransfer`, `canEditEip1559Fees`,
`canSignContractCall`, `canTransferErc20`, `canRevokeEip7702`,
`canSignEip1559Replacement`, `canSignSweepCall`, `canExecuteWalletCalls`, and
`canExecuteEarnWorkflow`. Unknown, missing, extra, legacy aggregate, or non-qualification true
status values fail closed. UI, WalletConnect namespace construction, and execution entry points
consume only the capability for their own operation.

Web3 Secret Storage import is native-owned. It accepts only bounded V3 JSON using
PBKDF2-HMAC-SHA256 and AES-128-CTR, authenticates the MAC and declared address before admitting the
private key, and keeps passwords/plaintext out of React state. V1, scrypt, and every other KDF or
cipher are explicit exclusions. Its capability is independently false in ordinary distribution and
false on iOS; Android qualification may exercise it.

Seed/private-key generation, import fields, recovery display, password processing, key derivation, and secret
buffer clearing belong to native-owned views or native calls designed not to copy secrets into
React state. Biometrics authorize access to a device-bound wrapping key; they do not replace the
user's recovery material. Backgrounding, screen lock, capture risk, biometric-set changes, and vault
errors lock or fail closed. Recovery displays warn 30 seconds before closing and clear native UI
state after 60 seconds, extended to 120 seconds while touch exploration is active on Android;
real-device timing and interruption behavior still requires qualification.

The checked-in `WrenVault` Expo surface implements status, lock, reconciliation, staged secret
screens, and independently gated native `personal_sign` and EIP-712 V4 screens. Signing requests
contain only public request/account metadata and exact reviewed bytes—never a caller-supplied
digest, trusted display, or risk verdict. Native code independently decodes and analyzes the bytes,
requires complete disclosure, authenticates, derives the requested canonical account path,
rechecks the address and expiry, signs, and verifies signature recovery before returning canonical
RPC bytes. Both platforms independently derive SIWE claims and risks from personal-sign bytes;
claim-time transitions reset acknowledgments, and final post-auth checks prevent signing against
stale warnings. Each review retains the exact selected signer and reconciliation epoch from launch
and rechecks admission before authentication, after authentication, during coordinator finalization,
and before releasing a result. The EIP-712 flow similarly reruns the Rust analyzer before signing
and requires the fresh result to match the reviewed result exactly. Ordinary distribution constants
reject both launchers before parsing or storage. The Android qualification variant enables only its
exact per-flow capabilities; no legacy aggregate signing flag exists. iOS compilation, real-device
approval/authentication/lifecycle testing, and live WalletConnect relay qualification remain
explicit pre-enablement work.

Native-asset transfer review has its own independent distribution gate and qualification capability.
Its bridge request contains public
signer, chain, contact revision, preflight evidence, expiry, and canonical unsigned bytes, but no
digest, warning verdict, signature, or approval. Native review derives transaction values and the
digest from the fixed 248-byte Rust analysis, binds the review to the current reconciled signer,
selected chain authority, and exact configuration fingerprint, requires each warning acknowledgement,
and repeats analysis, expiry, lifecycle/capture,
derived-account, and recovered-signer checks around the signing primitive. The controllers have no
RPC or broadcast dependency; a canonical signed result must enter the SQLite outbox before it can
return as non-broadcast evidence.

The shared secret-bearing primitives are implemented in `crates/wren-core`; see
[ADR 0001](decisions/0001-native-crypto-core.md). The crate includes the exact EIP-191
`personal_sign` digest over caller-reviewed bytes, signs only a 32-byte digest, and recovers an EVM
address only from a canonical low-S `r || s || yParity` signature. Payload parsing, display
interpretation, approval identity, persistence, and WalletConnect settlement stay outside the
cryptographic core.

`crates/wren-core-ffi` provides an ABI version, public known-answer canary, and bounded caller-owned
operations for generation, import, recovery, derivation, digest signing, explicit buffer wiping,
vault-ID generation, and canonical envelope construction. Mutable secret inputs are wiped on every
validated return path, failure outputs are zero, overlapping ranges are rejected before Rust
references exist, and panics map to a stable generic status. Gradle source-builds and packages
16 KiB-aligned Android libraries for arm64 and x86_64; CocoaPods invokes the corresponding static-
library build for iOS device and simulator architectures. Kotlin uses only public framing and wipe
operations plus internal secret generation/import/derive/sign/recovery calls through exact direct
buffers. Kotlin scopes secret results to one-shot wipe-on-close objects; Swift uses manually
allocated raw buffers with the same one-shot contract and wipes before deallocation. Platform
coordinators expose only typed derive, sign, and recovery operations internally; their generic
plaintext callbacks are private, and lifecycle cancellation disposes any recovery output produced
during the race. Android passes explicit logical derivation-path lengths through JNI so an empty
private-key path never depends on a zero-capacity buffer address. Both platforms now connect those
operations to internal native create/import/reveal screens. Generated private keys come from
Rust-backed OS CSPRNG bytes with secp256k1 scalar rejection/retry, are fully verified inside native
presentation before commit, and return only public account metadata. Ordinary distribution entry points are
hard-disabled and report exact capabilities false; the Android qualification entry point reports
only the exercised capability set. Adapter admission and device testing remain separate gates under
[ADR 0002](decisions/0002-native-core-bridge.md).

The versioned ciphertext and fixed-size secret plaintext are defined in
[ADR 0003](decisions/0003-encrypted-vault-format.md). Platform cryptography owns AES-GCM because
Android Keystore keys must remain non-exportable; Rust owns canonical framing so platform outputs
are byte-compatible and all routing metadata is authenticated. Internal adapters implement Android
Keystore wrapping and iOS Keychain/CryptoKit wrapping, with platform-generated nonces and scoped
plaintext clearing. Per-platform coordinators serialize creation/open operations, cancel pending
authorization on lock, cross an explicit commit point before atomic persistence, and remove a new
envelope before its uncommitted key on failure. Native onboarding derives public metadata from a
wiped plaintext copy and encrypts the original immediately; backup/reveal reopens the committed vault
under a second authentication. A successful public SQLite admission immediately refreshes native
vault-kind and exact `vault ID + account type + address + derivation path` signer snapshots. Reveal
requires matching vault-kind membership; signing requires the complete signer tuple, including each
separately admitted seed child. Neither platform exposes plaintext to JavaScript. Explicit admitted-
vault deletion is likewise serialized and always removes the envelope before its wrapping key.
Android imports expose a native-only Paste action; a dedicated secret field blocks platform context
menus, insertion menus, hardware clipboard shortcuts, autofill, and accessibility clipboard or
selection actions. Private-key reveal alone exposes an explicit secondary native Copy action with
visible and spoken settlement. Its session-labelled sensitive clipboard entry is marked sensitive
and Wren clears it after 60 seconds, settlement, or lifecycle withdrawal only while exact label and
digest ownership can be verified. If Android hides clipboard identity after focus loss, ownership
and the timer survive the dialog and retry on foreground; a newer or unverifiable clip is never
cleared. Copy warnings therefore tell the user that the key may remain and to replace or clear the
system clipboard when finished. Recovery phrases remain non-copyable. A lifecycle or
presentation failure after a new seed commit returns the already-durable public outcome for
admission, while process death leaves the vault discoverable through the recoverable-vault
reconciliation set. Any recoverable vault excludes every new create/import request at both native
and application boundaries. Native create/import admission also requires a successfully published
reconciliation from the current foreground lifecycle epoch; cold start, background, failed work,
and stale publication remain fail-closed instead of treating unknown inventory as empty. If
authenticated recovery proves its exact wrapping key invalidated or
its ciphertext integrity irrecoverable, Wren offers an explicit device-authenticated discard of
that unadmitted artifact; reconciliation never deletes it automatically, and discard retains
envelope-before-key ordering.
The derived-account extension admits only child indexes 0 through 99 for an already-managed
active seed vault, mapping to `m/44'/60'/0'/0/<index>`. Reconciliation now binds the complete public
managed-vault/child inventory, including active empty seed vaults and deleting children, while
operational signer authority remains exactly the non-deleting flattened subset. Both platforms
recheck that inventory before and after device-owner authentication and at derivation, serialize the
flow against every secret/signing/deletion operation, and return only checksummed public metadata.
The UI consumes only the exact derivation capability; ordinary Android and current iOS keep it
false, while qualification can exercise it. See
[ADR 0012](decisions/0012-dormant-derived-seed-account-boundary.md).
The production account and vault detail routes separate removing one non-final seed child from
deleting its entire vault. Vault deletion first acquires the shared native authority lock, then durably withdraws
WalletConnect authority before using a native
warning plus fresh device-owner authentication, an irrevocable SQLite deletion intent, and a
one-use 60-second native authorization. Only a reconciled deleting vault may enter phase two;
native deleted/missing completes before SQLite cascades its public rows. Backgrounding supersedes
the transition, while a coordinator deletion already past its irreversible commit runs to a
terminal envelope-before-key result. Pending intents are listed after focus or restart and may be
retried; SQLite/native restart tests prove that interruption cannot restore signer admission.

## Persistence

| Data                                                  | Store                       | Rule                                                                                  |
| ----------------------------------------------------- | --------------------------- | ------------------------------------------------------------------------------------- |
| Accounts, chains, contacts, activity, operation state | SQLite                      | Public state only; validate on read and migration                                     |
| WalletConnect protocol/session state                  | WalletKit storage adapter   | No wallet seeds, private keys, or vault credentials                                   |
| Encrypted vault and device-bound wrapping material    | Native protected storage    | Non-exportable wrapping key where supported                                           |
| Seed-backup verification marker                       | Native protected storage    | Public ID-bound marker; native write path only                                        |
| Plaintext seed/private key                            | Native transient memory     | Never persisted; clear after use or lock                                              |
| RPC and simulation evidence                           | Bounded public persistence  | Presentation evidence only; never signing authority                                   |
| Balance privacy and ERC-20 hide preferences           | SQLite                      | Presentation only; exact bounded public scopes                                        |
| Signed transaction outbox                             | SQLite                      | Profile-bound public bytes; persist before submit                                     |
| Submitted outbound-target memory                      | SQLite                      | Domain-separated address hashes only; risk context                                    |
| Activity archives, local recents, cover preference    | SQLite                      | Public presentation state; strict bounded schemas                                     |
| Earn receipt handoffs                                 | SQLite                      | Parent receipt correlation only; fresh child quote                                    |
| Settings-only export                                  | SQLite/domain serialization | Plaintext allowlist; never wallet, vault, or secret backup                            |
| Guardrail, safe-permission, Sweep, replacement state  | SQLite                      | Bounded public state; only exact qualification capabilities activate product controls |
| Request and incoming-token Activity observations      | SQLite                      | Bounded lossy public history; never complete history                                  |

SQLite schema v6 introduced a public admitted-vault registry linked to seed/private-key account
metadata. Admission is one exclusive transaction after native commit; reads revalidate address,
stable identity, derivation path, vault kind, and the registry relationship. Watch-only queries are
type-filtered. Partial unique indexes ensure each seed path and private-key vault has unambiguous
signer provenance before the transaction commits; startup transactionally re-establishes both exact
indexes rather than trusting only the schema version or index names. Validated exact signer records
then cross the Expo module; native code aggregates unique vault IDs for storage inventory while
retaining exact tuples for signing authorization. Android inventories `.vault`, `.bak`, and `.new`; iOS uses and
inventories canonical `.vault` files plus deterministic `.vault.stage` files. On both platforms,
reconciliation deletes solely provably unadmitted key-only leftovers after both envelope and key
inventories succeed, while preserving every ciphertext artifact or complete pair. Reconciliation
returns sorted public IDs only for complete unadmitted pairs whose canonical
envelope can actually be opened. A native authenticated interrupted-setup flow identifies the secret
kind, derives the initial public address, and lets SQLite retry admission without exporting the
secret or creating another vault. A nullable positive deletion timestamp is the irrevocable public
deletion queue: pending vaults are excluded from operational signer reads immediately but remain in
the native maintenance inventory until deletion is confirmed. One shared authority-transition
coordinator fences lifecycle refreshes across removal, intent, native deletion, public finalization,
and reconciliation; native reconciliation epochs independently prevent late/background work from
repopulating cleared caches. The registry contains no secret or ciphertext and does not itself
enable signing.

Schema v10 adds one strict `account_settings` row whose selected account is nullable only when no
live account exists. Migration backfills the canonical first live account, preferring watch-only
records before non-deletion-pending secret records, and rejects malformed schemas, triggers,
dangling selections, or contradictory nullability. First admission selects atomically; removing a
selected account or requesting deletion of its vault atomically chooses a live fallback before the
row can leave authority. Account switching is a serialized compare-and-set: it locks native review,
requires account-bound durable WalletConnect local-denial evidence, commits SQLite, reconciles the
complete vault inventory plus a separate exact `selectedSigner`, and only then publishes a refresh
signal. Wallet, Assets, Earn, Send, WalletConnect, and every native signing admission reread this
single authority; selecting a watch account preserves vault maintenance inventory while denying
signing.

Schema v4 also stores validated built-in/custom EVM chains, ordered RPC endpoints, and a singleton
Home-network selection. Migration verifies the table, index, foreign-key, and check-constraint
shapes instead of trusting `user_version` or object names, and decodes existing data through the
domain constructors. Registry reads decode every chain and selection in one exclusive snapshot;
invalid, missing, disabled, or partial state fails closed. Only committed application mutations
notify mounted consumers, which then reread the database-authoritative snapshot.

Schema v5 adds public, on-device EVM contacts. Each contact has a stable random local identifier,
one immutable checksummed address, a bounded unique label, an optional bounded note, and monotonic
edit timestamps. Contacts are chain-agnostic conveniences, never verified recipient identity or
proof of support on the selected network. Migration and repository reads validate the entire book;
writes are exclusive, enforce a 1,000-contact cap and deterministic address/label uniqueness, and
use optimistic timestamps so a stale editor cannot overwrite a newer edit. New addresses are shown
in full canonical form for confirmation before persistence. Stable IDs use Expo Crypto's
asynchronous native random-byte API and fail closed if it is unavailable; they do not rely on the
development debugger's synchronous randomness fallback.

Schema v18 adds an optional outside-Wren-check timestamp as a user attestation only. First
persistence or a newly enabled check records the same current monotonic edit timestamp; later edits
may retain that exact timestamp or explicitly remove it, but cannot backdate or rewrite it. The
address stays immutable. UI copy always identifies labels as local and states that Wren does not
verify the address; Send continues to revalidate the exact full address and contact revision as its
only contact authority.

Schema v23 adds no broader contact authority. Search is an in-memory bounded projection over the
validated book. Wren contact archives are strict version-1 JSON capped at one MiB and 1,000 entries;
import validates the complete file before an all-or-nothing confirmed merge, and export discloses
that addresses, labels, and notes are plaintext before creating a short-lived cache file. Archives
never transfer local IDs, timestamps, or outside-Wren attestations.

Contact import also carries a route-owned abort/generation lease through every awaited SQLite step
and the final pre-commit boundary. Blur, background, cancellation, or a newer attempt expires that
lease and rolls the transaction back; an old preview cannot regain mutation authority.

The same schema stores a default-off recent-recipient preference and at most 50 confirmed native or
ERC-20 recipients globally, scoped by selected local account and chain, retained for at most 365
days. The shared Activity observer writes only after a fresh successful receipt for a submission
made after opt-in. WalletConnect, contract, Earn, incoming, failed, and pre-opt-in activity cannot
enter this picker. Disabling or explicitly clearing local Activity removes the plaintext recents.

Schema v26 adds bounded public Phase-1 persistence for session guardrails, WalletConnect safe-method
permissions, sequential Sweep operations/calls, and EIP-1559 replacement lineages/attempts. Session
topics are transformed to one-way local scopes; no raw topic, secret, or broad RPC authority is
stored. Replacement startup recovery interrupts unfinished review, requires explicit resolution for
signed-but-unsubmitted bytes, and marks an in-flight submission uncertain; it never automatically
resends. Schema v27 rebuilds Earn workflow persistence to retain the current fixed-catalog workflow,
including receipt-bound locked-exit continuation, cancellation, and terminal recovery state.

Schema v28 adds one public-only pending account-activation intent. Watch, native-secret, and derived
account admission persist the exact account ID in the same exclusive transaction that admits the
account. While present it fences another admission or conflicting selection and is cancelled
atomically if that account, seed child, or complete vault is explicitly removed. A returning-product
monitor waits for WalletConnect and lifecycle readiness, then settles WalletConnect denial, SQLite
selection, and the locked native selected-signer snapshot before clearing the intent. This makes
activation restart-safe without persisting secret material or rerunning account creation.

The settings export is a deterministic, size-bounded plaintext v1 interchange with preview and
stale-target protection. It carries only balance/privacy-cover/notification preferences and enabled
plus selected built-in chain IDs. It never exports accounts, contacts, activity, custom chains, RPC
endpoints, WalletConnect state, vault material, or secrets; restore merges or replaces built-in
enablement atomically after a preview. Confirmation carries the exact preview target revision into
the write seam, rejects drift with zero writes, and retains adapter CAS on that same revision.

Schema v23 retains the historical default-off presentation-cover preference for settings
import/export compatibility. Returning wallets now require authenticated entry regardless of that
preference. On cold launch and genuine background return, native authority is locked and an opaque
accessibility-modal cover remains until fresh device authentication succeeds in the foreground.
Native protected presentations hold a lifecycle lease to avoid recursive entry prompts. This is
defense-in-depth presentation privacy, not secret-vault authentication or a guarantee that every
platform screenshot is impossible.

Diagnostics are constructed from a deliberately narrow input: app/runtime version, schema health,
capability states, notification setting, chain IDs, enabled/source state, and endpoint counts. The
copyable text excludes addresses, balances, contacts, transaction IDs/hashes, RPC URLs or
fingerprints, remote errors, secrets, and WalletConnect topics.

Admitted seed vaults are backup-pending unless native storage contains a strict vault-ID-bound
verification marker. Reconciliation exposes only the sorted pending IDs; JavaScript cannot write
the marker. The native backup flow reveals for at most 60 seconds, wipes the vault-derived phrase
before rendering verification, and performs a second authenticated open to compare words entered
from the user's written copy. Success is accepted only after durable marker write and a fresh
reconciliation. See [ADR 0005](decisions/0005-native-backup-verification.md).

The home screen renders a non-dismissible backup-pending warning whenever reconciliation reports
pending seed vaults and launches native verification one vault at a time. The final Send review
keeps backup status explicit; each action remains unavailable unless its exact native capability is
present, and ordinary distribution capabilities remain false.

Schema v15 also adds bounded outbound-target memory keyed by account, chain, transaction profile,
and a domain-separated address hash. It stores no plaintext recipient and is written best-effort
only after the durable outbox has reached `submitted`; a failed memory write cannot revise the
network/submission result. It is additive “new recipient” risk context, never identity or trust.
Reads and writes reject malformed or over-cap live storage, and account/chain deletion cascades the
rows.

## Physical-device qualification

Ordinary Android distribution constants and all current iOS secret/signing capabilities remain
independently false. The separately packaged, labeled, signed Android qualification variant may set
only its exact schema-v8 capabilities so the rows below can be exercised; that does not qualify or
enable an ordinary distribution. Emulator and host checks are necessary but insufficient. iOS source
parity is dormant and uncompiled/untested on the required Apple toolchain, so it is a risk rather
than qualification evidence.

| Capability                        | Required retained evidence                                                                                                                                                                                                                                                                      | Status                                         |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| Android secret lifecycle          | API 30+ physical devices; strong biometric and device credential; create/import/recover/reveal/backup/delete/derived child; capture, rotation, background, lock, biometric-set change, process death, storage artifacts, duplicate paths, and accessibility timeout                             | Pending; qualification-only capability         |
| Android personal-sign and EIP-712 | SIWE time transitions, permit deadlines, full disclosure, biometric cancellation/retry, selected-account or reconciliation mutation during authentication, WalletConnect disconnect/expiry, TalkBack and large text                                                                             | Pending; qualification-only capabilities       |
| Android native transfer           | Ethereum mainnet/Sepolia execution fees plus Base exact L1 data-fee evidence; selected chain/config mutation during authentication; exact outbox persistence/restart; offline, timeout, wrong hash, reconcile, and identical-byte retry                                                         | Pending; qualification-only capability         |
| Android ERC-20 transfer           | Exact token provenance/decimals/calldata; token and native-fee balances including Base L1 data fee; signer/chain/config mutation; biometric cancellation; outbox/restart/submission; TalkBack and large text                                                                                    | Pending; qualification-only capability         |
| Android contract/wallet calls     | Mainnet/Sepolia execution fees plus Base exact L1 data-fee evidence; full calldata/code and non-atomic bundle review; configured-RPC advisory labeling; signer/chain/config mutation; auth cancellation; exact signed-byte persistence, ordered settlement, and uncertain recovery              | Pending; qualification-only capabilities       |
| Android fixed-policy Earn         | Approval reset/exact/action ordering, locked receipt handoff, lifecycle cancellation, restart recovery, one-shot submission, TalkBack and large text                                                                                                                                            | Pending; qualification-only capability         |
| Android release                   | Signed qualification install and cold start; backup-exclusion/restore behavior; no secrets in logs, screenshots, recents, or JavaScript; native-only private-key clipboard disclosure/sensitive marking/owned-entry clearing; recovery phrases remain non-copyable; supported API/device matrix | Pending; distribution gates stay false         |
| iOS shared boundaries             | Xcode/CocoaPods compile plus device Keychain/LocalAuthentication, lifecycle/capture, VoiceOver, storage, signing-admission, and transaction tests                                                                                                                                               | Deferred to the macOS/device lane; gates false |

## External signer boundary

Future hardware signing is a separate external-signer profile, never an extension of the native
vault. The Trezor-first design uses one serialized, application-owned Suite handoff adapter; its
deep-link ID is correlation only, SDK cancellation is global, and every callback is filtered through
one bounded exact route before the SDK sees it. A hardware account is a public address/path record
without a vault ID, envelope, wrapping key, or backup-pending semantics. Each operation revalidates
its own wallet-owned or WalletConnect authority, and Wren independently reconstructs signed bytes
and recovers the signer before profile-aware outbox persistence. Suite transport success, device
labels, callback payloads, and any assumed device/passphrase binding are never authority. No SDK,
schema, account type, capability, or gate is implemented; see
[Trezor signer design](TREZOR_SIGNER_DESIGN.md).

## Platform boundary

Shared TypeScript implements product behavior. `.ios.ts` and `.android.ts` files or native modules
are reserved for lifecycle, secure input/display, biometrics, protected storage, deep links, backup,
and other genuinely different platform behavior. iOS and Android retain separate signing, build,
store submission, and real-device qualification pipelines.
