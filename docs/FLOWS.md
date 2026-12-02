# Product flows

## Send

### Composer and intent

Open **Send** only when a validated, live secret signer is selected in durable state.
**Wallet** disables **Send** for watch accounts. A direct link without that authority returns home.
The composer offers enabled, supported native assets and discovered ERC-20s with nonzero balances.
An asset link opens the composer on that asset's chain. Wren reconciles the signing chain
when the user requests a review, fee quote, or **Max**. The portfolio filter stays in place.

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

- Read balance, nonce, and code using the exact canonical anchor hash as an EIP-1898 selector.
- Check the canonical anchor before and after numeric-only fee history and gas estimation.
- Simulate the exact final transaction at that hash. Require its immediate successor block and a
  matching parent.
- Bind canonical fees, the capped gas limit, simulated gas use, and exact unsigned serialization.
  Retain current and pending balances and nonces, code classifications, a final live chain-ID
  check, and an expiry under one minute.

Native Send uses the Android qualification signing catalog. It covers Ethereum, Base, BSC,
Arbitrum, Robinhood, Polygon, OP, and the bundled Ethereum, Base, and OP testnets.
Avalanche has a standalone WalletConnect contract-call profile.

- For OP Stack, quote L1 data fees from the exact unsigned type-2 bytes and operator fees from
  the gas limit. Use the canonical GasPriceOracle at the same block as the other evidence.
  Include both fees in funding and protected review. Show the execution fee cap and estimated
  surcharges. The surcharges can change before inclusion. Missing, malformed, stale, or
  byte-mismatched fee evidence fails closed.
- For Nitro, estimate gas including the L1 posting charge. Use that estimate even for a
  no-code self-transfer.
- BSC requires a zero base fee and positive priority fee. Polygon uses POL and a 25 gwei
  minimum priority fee.

Preflight offers no confirmation, signing, or broadcast action.

Native Max is short-lived display evidence. Start with a fresh one-wei preflight. Iterate at most
three times. Subtract the execution fee cap and any quoted surcharges from the lower of the
canonical and pending balances. If a fee increase makes a candidate unaffordable, retry with the
new affordable amount within the same limit. Label OP Stack surcharges as estimates. Clear **Max** when the recipient changes, the app
goes to the background, the quote expires, the configuration changes, or the calculation
fails to converge. Final preflight must independently re-derive **Max** or reject it as stale.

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

On OP Stack, use the same byte-bound GasPriceOracle evidence as native Send and the single-call
profile. Check canonical and pending token balances apart from native maximum-fee coverage.
Revalidate the exact token, recipient, and amount before wrapping the completed simulation.
Rust, C ABI, JNI, and Swift bind the signer, chain, RPC configuration, token contract,
token-provenance fingerprint, decimals, and public preflight fingerprint.

The Android qualification gate precedes review and signing. See
[Physical-device qualification](QUALIFICATION.md#physical-device-qualification) for the retained
device evidence requirements.

### Outbox and submission

The durable outbox distinguishes signing profiles. Rebuild preflight from the minimal transfer
intent. Before native work, commit a native-random operation ID, exact unsigned serialization,
chain, configuration, preflight, and signer. Verify that signed rows decode as the same canonical
type-2 transaction, recover that signer, and match the locally computed hash before returning
signed evidence.

If the user rejects a live review or it fails, mark it interrupted. On startup, atomically
interrupt every restored review. Never reopen or auto-sign a restored review. A restored
`submitting` row becomes `submission-uncertain`. Prune only old interrupted or submitted history.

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

Assets reads the durable selected account. Wallet and Assets can show one network or all enabled
networks independently of the signing chain. Wallet labels fiat totals and explains that each
network has its own native units. Never add unlike native quantities.

Anchor native and token balances to a canonical block on the active network. SQLite keeps
bounded public observations for the exact account ID and address, chain, asset, decimals, and
ordered RPC fingerprint. A matching observation can survive backgrounding or restart as
`last-known` while a fresh foreground read runs.

Withdraw the cached value immediately when account, chain, or RPC authority changes. Never use
cached balances or prices for Send, review, signing, or broadcast. Show unavailable for an
unavailable or malformed response. Show zero only when a read proves it.

Home and Assets share all-network presentation observations for the exact authority within one
mounted product stack. A fresh bounded page can serve route revisits for 30 seconds without a
visible reload. Single-network filters keep their own in-memory balance views and can reuse the
exact SQLite observations. Explicit refresh presents new network work. When merging evidence, distinguish successful reads, failed requests, and rows Wren
did not request. A successful zero clears the prior observation in memory and SQLite only
for that exact account, chain, and RPC fingerprint. Mark evidence outside the refresh
as stale and report refresh failures.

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

Use a bundled SVG with reviewed provenance only for its exact contract identity. Use a
deterministic local mark for the rest. Never select artwork by symbol or remote URI.

Add token searches 7,620 pinned offline candidates over the five discovery chains. Show at
most eight results with full addresses. Selection runs fresh RPC preparation and requires
explicit admission. Keep this list distinct from admitted definitions and the native reviewed
catalog. It omits decimals and artwork and includes its MIT notice. It cannot schedule portfolio
scans or authorize signing. Serialized verification checks source and normalized digests. It needs
no runtime service or Desktop dependency. See [source and licenses](../src/domain/tokenDiscoveryCatalog.SOURCE.md).

Find held tokens checks groups of up to 24 untracked candidates through the configured RPC for
the selected account and enabled network. It checks incoming ERC-20 contracts from retained
receipts, including those found through Activity's **Network history**, before the bundled
catalog. A candidate appears only after a positive current balance read. Failed reads are
reported separately from completed checks. The route carries the network and contract into
Add token for fresh metadata and explicit admission.

### Balance privacy

One app-wide visible or hidden preference covers Wallet, Assets, Send, and Activity list and
detail. Keep values masked until the preference validates. Store at most 500 exact selected
account, chain, and ERC-20 hide scopes.

Native asset rows cannot be hidden. Hidden ERC-20s remain recoverable from Manage Tokens, including
after custom definition removal. Removing a custom token purges only its exact cached balance
and price observations. Privacy and hide settings affect presentation only. They never
change on-chain assets, balance evidence, transaction admission, or signing authority.

### External services

**Settings → Privacy → External services** pauses optional USD price and Yearn catalog
requests. Both services default on. Pausing them together preserves the individual choices.
A pause also cancels active requests and scheduled price refreshes.

Wallet and Assets omit USD quotes while prices are paused. Earn shows the local catalog and
uses the configured RPC for positions and eligible actions. These switches are stored on this
device independently of settings archives.

### Prices and totals

Request current and 24-hour historical USD observations from DefiLlama. Send only the adapter's fixed
native identifier and exact identifiers for locally admitted, proven-nonzero ERC-20s.
Limit each batch to 16 tokens, 2,048 URL characters, and a one MiB response. The DefiLlama
read has a ten-second deadline. Run at most two portfolio batches at once per refresh and
stop portfolio pricing after 30 seconds.

Robinhood ERC-20s use GeckoTerminal directly. Other supported ERC-20s use it when DefiLlama
has no quote. GeckoTerminal supplies a current USD quote from the eligible pool with the
most liquidity in the response. Request quoted pools for multiple tokens in one read.
If the batch lacks an eligible pool for a token, check the first page of its individual
pool list and use that endpoint for later lookups of the token. Eligible pools must
identify the contract, have at least $10,000 in liquidity, and show trading volume and
transactions over the past day.
Fallback requests share one queue with at least 6.5 seconds between starts and backoff on
HTTP 429. Each batch has up to 12 seconds for fallback, with one MiB per response.
Prioritize networks and tokens with the oldest outstanding attempts. Refresh cached
results after five minutes. If the read budget leaves fallback work outstanding, check again
after one minute while the portfolio is in the foreground. Reuse successful pool quotes
up to ten minutes old and check eligibility again when publishing prices.

Requests omit wallet addresses and amounts. Together, batches can still reveal the complete
nonzero token set and infer interests. Both providers see the network address and timing.

SQLite can retain account-free `third-party-unverified` DefiLlama prices as `last-known` until
refreshed. GeckoTerminal quotes remain in memory and have the same unverified treatment.
Validated batches may fill rows progressively. Keep eligible prices visible for pending
batches of the same portfolio request. Run DefiLlama current quotes before optional
history and fallback within the same portfolio deadline. A confirmed zero native balance can still show a
unit price. If a historical request fails and the current quote is available, show that price
without a daily change. Assets with no current or eligible cached quote stay unavailable.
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
local "not sent" events. Nonfinal monitoring ends at 30 days without changing the durable outbox.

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
token set. Use configured RPCs for enabled networks.
Anchor and recheck canonical blocks and configuration before persisting. These observations
can omit native transfers and older or arbitrary tokens. They provide neither an indexer nor
complete history.

Wren silently catches up for the selected account and enabled network after foreground unlock,
even when Activity is closed. Activity focus and pull-to-refresh share an active scan. When
they start a new scan, it can also check other saved account and network pairs. Backgrounding
or changing the account, network, or tracked-token configuration cancels the scan.
Recovery actions require focused foreground ownership. Abort on lifecycle loss, ignore late UI
success, and retain durable submission uncertainty.

**Search recent blocks** and **Search earlier blocks** use the selected enabled network in
the foreground. **End at block** starts at a specific block within the confirmed range.
Wren checks direct transactions and receipt events for the selected account. Results without
a matching local operation show **Outside Wren** and name recognized actions such as
**Wrap ETH**. RPC limits can shorten the range or yield partial results.

### Transaction detail and Inspector

Each retained row can open local, read-only details. Use the route parameter only to identify
the operation. Reread and validate that exact operation. Show fee caps, nonce, calldata length
and selector, and ERC-20 facts from the profile. Never show serialized bytes or calldata.
Keep RPC receipt evidence separate from the durable record.

The detail shows outgoing and incoming asset changes for the signer. Pending transfers show
estimated amounts from the transaction. Both reads of a canonical successful receipt must
agree on asset movements before Wren displays them. Receipt evidence can show ERC-20 and
native transfers. Wren distinguishes observed zero token movement from unavailable native
amounts. For direct Ethereum and Base WETH wraps and unwraps, the wrapper event must
match the signed call and amount. Native transfer checks on Nitro exclude L1 posting gas.
If a replacement confirms, Wren removes the original movement estimate. Show gross call value
and the execution fee limit separately from balance changes. All amounts follow the Activity
value mask.

The read model takes no pasted input. It performs no ABI, indexer, trace, separate log reads, simulation,
explorer, signing, submission, retry, persistence, or sharing work. Poll only while focused and
foregrounded, with the same faster in-flight cadence. Withdraw detail on blur or background.
Drop receipt evidence if the operation or chain configuration changes. Keep local facts if a
historical network is no longer configured. Receipt observations and confirmations cannot
establish finality. Separate outbox commands for exact signed or uncertain submission and
replacement recovery stay on the operation-bound detail route.

The standalone Inspector accepts bounded pasted transactions, calldata, typed data, and
selected JSON-RPC shapes. Canonicalize locally understood fields and decode the small bundled
standard ABI set when possible. Label missing context and untrusted configured-RPC evidence.
With complete transaction context, Inspector can use `eth_simulateV1` through the configured
RPC. The preview shows simulated gas and the sender's estimated native and ERC-20 balance
changes, with up to eight token changes and a count of any omitted. If simulation is
unavailable, Inspector can still use `eth_estimateGas`. Cancellation or an RPC configuration
change withdraws the result. Network access is limited to read-only evidence for the parsed
input and configured chain.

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

**Recent recipients** is off by default. Keep up to 50 confirmed native or ERC-20 recipients
across the app for at most 365 days. Scope them by selected local account and chain. The
shared observer saves a recipient only after it reads a fresh successful receipt for a
transaction submitted after opt-in. Exclude WalletConnect, contract, Earn, incoming,
failed, and pre-opt-in activity. Disabling recents or
clearing local Activity removes the plaintext entries. A separate erase requires destructive
review.

SQLite keeps bounded outbound-target memory by account, chain, profile, and domain-separated
address hash. It stores no plaintext recipient. Write the hashes when the outbox records an
accepted submission. If the combined write or commit fails, reread the outbox. Retry settlement
without history only if the prior row still matches. Account or chain deletion and Clear
Activity remove the corresponding history.

Android protected review checks destinations against the selected account's outbound history
from the past year. It can label an exact prior submission from its hash. For lookalikes, it
checks up to 128 distinct destinations from retained submissions with matching history entries.
Show the full address, highlight matching characters, and tell the user to verify the address. Apply this
to transfer recipients, contract destinations, recognized token spenders, and wallet-call
reviews. The comparison uses local signed transactions. Incoming activity and RPC history
provide no candidates, and the warning cannot grant signing authority.

## Earn

Use the pinned behavior of the curated Desktop catalog v2. Snapshot its descriptors and
validate them against an independent golden digest. The active catalog lists Ethereum and
Base vaults. Keep retired Katana descriptors for existing workflows and history. The Kong
adapter requests only the Ethereum and Base lists and sends no account data. Match only
bounded `third-party-unverified` observations to local catalog identities.

The per-vault reader derives deposit asset, shares, asset equivalent, and yvUSD cooldown from
catalog-owned calls at one EIP-1898 block hash. Reread the block and live chain. A malformed
call fails the snapshot. The overview leads with locked yvUSD's estimate. For staked yBOLD, use
the higher of Yearn's weekly net APY and net oracle APY.
Detail reads at most one account and vault position on its configured chain.

Qualification-only actions use pinned vault descriptors. New capital requires a match in the
active Ethereum and Base catalog. Serialize allowance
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

Product routes and the generic native coordinator cannot reach these operations directly.
Enable them only when the static qualification identity and exact live native capability
agree. Ordinary distribution and iOS capability gates remain closed.

- Send offers native and ERC-20 fee control.
- WalletConnect accepts only a complete max and priority fee pair.
- Activity offers pending Ethereum, Sepolia, and Base **Speed Up** or cancellation attempts,
  with explicit uncertainty recovery.

For Base, query the code-pinned GasPriceOracle at one canonical configured-RPC anchor. Use the
exact fingerprint-ordered parent and candidate set and replacement bytes. Intent fingerprint
v2 durably binds the results to the persisted exact envelopes. Include the replacement L1 fee
in funding. Android review validates the exact byte set before showing the execution fee cap and
estimated L1 data fee.

### Sweep

**Send → Advanced · Sweep assets** is available in Android qualification builds with Sweep
enabled. Sweep uses the selected local account and selected Ethereum or Sepolia network.
Choose one recipient address and up to four assets. The quote shows exact transfer amounts
and the maximum native fee reserve. ERC-20 calls run first, followed by the optional native
transfer.

Before signing each call, Wren runs fresh checks and opens native review. Sweep is
non-atomic. Completed transfers remain if the user stops or a later call reverts. Wren
waits for a confirmed receipt before offering the next call.
Sweep calls keep their original submission hash, so Activity omits **Speed Up** and
**Cancel** for those calls.

The native continuation is process-local. After restart or quote expiry, Sweep shows the
confirmed prefix and waits for the user to check the remaining assets and review a fresh
quote with the same recipient. Receipt recovery records outcomes. A previously signed call
waiting for submission requires its own explicit submission action on the recorded RPC
configuration. If submission never started, the user can discard the signed bytes and
review a fresh quote. Discard preserves the confirmed calls.
At capacity, Wren can release a finished Sweep group with an interrupted final call.
Previously submitted calls must have exact receipts. Its outbox records remain in Activity.

If the receipt is missing or the saved RPC has changed, a canonical safe block can show
that the call's nonce has been used. Offer a new sweep from current balances in that case.
After an RPC edit, pin the nonce check to the original chain reference. Receipt recovery
keeps using the original RPC configuration.

## Allowances and revocation

### Token approvals

Control's Token approvals reads at most 500 observations for the selected account. It combines
local ERC-20 approvals for catalog or admitted custom tokens with receipt-validated observations
from the configured RPC. On-chain searches include ERC-20 allowances, standing Permit2
allowances, and ERC-721 and ERC-1155 permissions. Deduplicate by owner, chain, and permission.
Clearing retained records removes observations without changing on-chain allowances.

**End at block** jumps to a confirmed historical range. **Token or NFT contract** restricts
standard approval log queries to the chosen contract and Permit2 queries to its indexed
token on supported networks. After a scoped search, the permission list shows that contract on
the selected network, with matches from the searched range first. Clear the contract field to
return to the account-wide list.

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

For a standalone WalletConnect approval on a reviewed ERC-20, Wren shows the requested amount
and lets the user keep it or choose a lower limit. **Use balance** reads the selected account's
token balance from the configured RPC. It respects balance privacy and applies a value only when
it is within the requested limit. Wren preserves the signer, spender, token, and chain.
The selected amount goes through guardrails, fresh preflight, and protected signing review.

### Shortcut revocation

Re-admit the selected signing account, enabled active network, unchanged configured RPC, and
exact qualification capability. Recheck the current permission before preparing the exact
revoke call and again before native review. For an ERC-20 allowance use
`approve(observedSpender,0)`. For ERC-721 token revocation, native review shows the token ID
from the call and the previously approved address reported by the configured RPC.
Permit2 revocation uses the generic contract-call presentation.
Reuse contract-call preflight, native review, the outbox, one-shot submission, and receipt
recovery. Cached screen evidence cannot authorize signing.

Local outbox observations for custom tokens are read-only. A receipt-validated on-chain
observation can qualify for revocation on Ethereum, Sepolia, or Base under the
[contract-call build gates](QUALIFICATION.md#physical-device-qualification).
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

Assign a new generation each time the scanner opens. If it closes, loses focus, or goes
to the background, invalidate queued native callbacks before the preview finishes unmounting.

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
6. The application freezes the exact review snapshot. Android uses Wren's transaction review
   for native transfers, token transfers, and single contract calls. WalletConnect keeps
   its own connection and permission prompts.
7. On approval, recheck session, account, chain, method, expiry, lifecycle, and snapshot identity
   before invoking the vault.
8. The vault signs the exact reviewed bytes. Persist the terminal JSON-RPC response before
   delivery. Duplicate or restored delivery replays that response without another native review.
   After delivery, keep a settled tombstone until expiry.

The Android qualification build queues interactive WalletConnect reviews in Wren. A review
releases the queue after it closes and its terminal response is durable. The request journal
guards against duplicate signing. Replies and retries can proceed independently through one
delivery lease per request.

A proposal grants and shows only the intersection of the dapp request, exact live native
capabilities, and supported EIP-155 chains, methods, events, and accounts. The isolated
qualification build has distinct metadata, package, and redirect. It requires a public
Reown project ID at build time. Keep that ID out of artifact reports.

After pairing, Wren returns to **Wallet** and confirms the connection. A WalletConnect
network switch shows the signing network without changing the portfolio filter. After saving
a signed single WalletConnect transaction, Wren opens its **Activity** detail to show
submission progress and track the receipt. While automatic submission runs, the detail
screen reports progress for that operation. It rereads the outbox when the attempt ends
before offering recovery. If Wren cannot open the screen, the submission notice links to it.

Require wallet confirmation for `wallet_switchEthereumChain`. It can select only an already
enabled configured network. If a transaction or bundle targets another approved network, ask
the user to confirm the switch before continuing the same request. Recheck the request before
committing the selection. Dapp RPC metadata grants no network authority. Peer metadata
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

One bounded first-in, first-out queue accepts safe-method reviews and guardrail warnings.
Only one permission or review screen can be live. When the app withdraws authority, it
rejects queued and settling requests permanently before clearing the topic journals.
Include the sanitized requester, exact account and chain, all bounded authority facts,
and the complete fingerprint in each review.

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

Accept one owned type-2 call on a network with an active contract-call profile.
Android qualification accepts up to 48 KiB of calldata or initialization code in one
standalone WalletConnect transaction. EIP-5792 keeps its 768-byte per-call limit.

- Atomically recheck the admitted signer and selected chain three times.
- Pin one RPC endpoint and bind state reads to one canonical block hash.
- Derive bounded fees and gas. Require a successful successor-block simulation or the
  anchored call check described below before emitting immutable, nonconfirmable evidence.
- Retain exact calldata and bounded target code to rederive risks. Validate and discard
  raw simulation return data and logs from the signing evidence.
- On OP Stack, bind the same-anchor GasPriceOracle fees to the exact type-2 bytes and gas
  limit. Include them in funding and protected review.

The Android review shows the configured RPC result up front. Show expected
ETH and WETH amounts for deposits, empty-input ETH payments, and withdrawals on the reviewed
Ethereum and Base WETH contracts. The review checks the chain, destination, runtime code hash,
calldata, and value before showing those amounts.

Execution rebuilds evidence, commits the exact review to the profile-aware outbox, and
invokes only the separately gated native signer. Submit only the resulting durable exact
bytes. Qualification WalletConnect `eth_sendTransaction` and EIP-5792 require their exact
capabilities and current grant, account, and chain authority. Standalone requests send the same
validated transaction to guardrails and execution. Accept equivalent `data`/`input` fields,
an explicit type 2, and an empty access list. Requests with calldata can use `gas` or
`gasLimit`. A supplied nonce must match the nonce in fresh review evidence.
Wren grants transaction methods on the chains qualified for them. The request must match
Wren's selected network before it can enter transaction review. Bundle capabilities include
only granted chains with live bundle support. Each WalletConnect session can approve up to
32 networks, with required networks included before optional ones.

For a standalone WalletConnect contract call, Wren uses the dapp's gas suggestion when it
falls between Wren's estimate and its capped automatic limit. Otherwise Wren uses its
automatic limit and shows both values in protected review. Invalid gas values still fail.
Execution evidence, fee evidence, and protected review bind the exact gas limit Wren will sign.
An absent or null destination with nonempty initialization code requests deployment. Estimation
and simulation omit the destination. The type-2 bytes encode an empty destination. Protected
review shows the initialization code size and hash and asks for deployment approval.

Wren's protected contract review leads with estimated asset changes. For an unrecognized call, it can
show up to eight token deltas and the net native transfer from the successful RPC simulation.
Disclose any token deltas omitted by that limit.
After completing the signing proof, Wren can request a short trace if the simulation
has no native transfer events. Use the same endpoint and the same anchored call. Skip the
trace when signing a call from an already reviewed bundle. Label event amounts as estimates.
Use base units for unknown tokens. For a canonical ERC-20 transfer, show the encoded
recipient alongside the contract address, including a zero-address recipient. The preview
is separate from exact transaction evidence and cannot establish every effect of a contract.

If the pinned RPC reports that it lacks `eth_simulateV1`, an eligible standalone WalletConnect
contract call can use `eth_call` with its exact fields and canonical block hash. Wren rechecks
the anchor and chain. The proof binds the return-data hash, and the protected review labels it
as an execution check with no reported asset changes. A revert or malformed result fails closed.
Deployment, wallet-call bundles, Earn, and the native and ERC-20 transfer paths retain their own
evidence requirements.

Rust reparses the exact unsigned type-2 bytes and bounded sender and target code. It derives
the digest, calldata and code hashes, target class, structural risk bits, and a
domain-separated review commitment. The C/JNI ABI returns a 348-byte header followed by the
exact calldata. To finalize a canonical low-S signature, reanalyze every input and match that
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
