# Wren mobile design system

This is the mobile adaptation of Wren's selected visual system. The current
user decision has highest authority. Otherwise, read this document together
with the desktop [`DESIGN.md`](../../wren/DESIGN.md), then use the checked-in
design tokens and reviewed assets as implementation evidence.

## Product character

Wren mobile is a warm, calm, mature self-custody wallet—not a web page placed
inside a phone shell. Use restrained pixel art for onboarding, empty states,
and selected education. Keep signing, recovery material, deletion, and other
high-risk decisions opaque, compact, factual, and art-free.

The desktop-feel refinement in
`../../wendy-playground/wren-mobile-desktop-refine/mock.html` and its
`screenshots/all.png` render is the current production composition reference.
Its hierarchy is deliberate:
one warm near-black canvas, a restrained global grain and top atmosphere,
continuous flat rows grouped in one translucent card per collection, small
contrast chips for identity marks, bounded cards for summaries/forms/reviews/positions,
and raised geometry only
for controls that can actually be pressed.
Study balances, daily changes, counts, and activity rows are illustrative, not
product data authority. Production shows them only when Wren owns truthful,
bounded evidence without adding a duplicate polling or persistence owner.

Use familiar wallet language: Wallet, Accounts, Assets, Activity, Contacts,
Networks, Vaults, Send, Receive, and Review. Character belongs in atmosphere
and tactile details, never in euphemisms for risk or authority.

## Phone layout

- Design portrait-first with safe areas on every edge. One surface owns scroll.
  A short horizontal choice strip may scroll on its own axis when its options
  cannot reflow without losing meaning; it never replaces the vertical owner.
- Keep route headers compact. A route has one visible title hierarchy and, when
  needed, one short consequence-oriented subtitle. Routine route and review
  titles are text-only; bird artwork is reserved for onboarding, empty states,
  and selected education.
- Use one quiet translucent card for each repeated collection. Its rows remain
  flat and continuous, with one low-alpha hairline between adjacent rows. Never
  turn each row into a card or give passive collections raised/sunken control depth.
- Use sheets only for short, reversible choices. They size to content, isolate
  accessibility focus, restore launcher focus, and never contain an
  authority-bearing decision.
- Consequential app decisions use one full-screen review at a time. The review
  leads with consequence and exact evidence, cancels on background, restores
  the initiating control or documented editor fallback, and never substitutes
  for native secret, signature, transaction, or WalletCall review.
- Commit actions remain at least 48 dp; fields are at least 52 dp. Dense visual
  treatment must not shrink the semantic target.
- Large text may reflow rows vertically. Never truncate an address, amount,
  warning, or decision solely to preserve a horizontal layout.

## Type, color, and marks

The canonical roles live in `src/design/wren.ts`. Use Recursive for human UI
text and Fira Code only for addresses, hashes, paths, URLs, exact quantities,
and bounded technical data. Functional text stays at or above 12 px.
Generated identity glyphs inside asset marks may use 10 px as artwork geometry;
they are never the row's readable label and retain an accessible asset name.
Fields and filter chips use a 7 dp radius, identity chips and compact tactile
selectors use 9 dp, and primary controls plus bounded cards/sheets use 10 dp.
The privacy-sensitive Wallet balance deliberately uses the quieter 29 px
`balance` role instead of the 32 px display role.

Mobile uses the refinement's warm near-black `#070907` canvas, never absolute
black. Populated views use warm `#F2EFE8` primary, `#D6D2C8` secondary,
`#97917F` tertiary/muted, and `#6D7568` disabled text. Quiet cards use the
desktop-derived translucent `rgba(10, 15, 12, 0.38)` material over the shared
atmosphere; green-alpha hairlines preserve row rhythm. Direct actions use the
shared square-edged two-pixel tactile bevel
and invert that bevel while pressed. Page heroes, summaries, notices, account
identity, and ordinary row navigation remain flat. Decorative inventory counts
such as “3 assets,” “2 vaults,” or “4 available” are omitted; numbers remain
when they are balances, limits, transaction evidence, or actionable live state.

Gold means action/focus; moss and mist are supporting information; straw is a
warning; clay is failure or danger. Color never carries state alone. Token and
network marks are selected only by canonical identity. Unknown assets retain a
deterministic local fallback and a visible unverified label.

Compact filters are small tactile controls; selected state adds a complete
low-contrast gold inset and stronger gold label weight without removing their
pressable depth. Account and network selectors in sheets are flat radio lists
with the canonical identity mark and a whole-row selected surface.
Selection never uses a leading or side accent, check, approval or safety mark,
pill, or explanatory state label. Compact filters keep a 48 dp semantic target
while avoiding reserved icon space.
Boolean controls use the shared 44 × 24 dp ledger switch with a square 18 dp
thumb; its travel is derived from the geometry, not hard-coded. These controls
are deliberately rectilinear rather than pills.

## Motion and feedback

- Route continuity, sheets, presses, selection, resolution, and success may use
  the shared short motion tokens. Never animate indefinitely or delay an action.
- A sheet's static backdrop fades independently while only the sheet translates.
  Never slide the dimming layer or its perceived shadow up with the content.
- Bottom-tab changes are immediate. Pushed routes use one short native fade;
  translating two texture-rich screens across the viewport is deliberately
  avoided. Inactive screens remain live so protected native flows can unwind
  without stale Fabric work. Reduced Motion removes the fade. The native root,
  splash, scene, and React canvas use the same dark wallet color so a transition
  cannot expose a light default surface.
- Route-sized canvases stay solid and cheap to composite. One static low-opacity
  grain tile and shallow top fade provide atmosphere; cards and rows do not own
  separate animated texture uploads. Focus-scoped database and network refreshes
  begin after presentation settles unless an explicit user refresh requires
  immediate work.
- Selection transitions animate only the inset surface opacity on the native
  driver; color interpolation never competes with input or route work on the JS
  thread.
- Ordinary navigation and data lists may use the shared low-alpha hairline
  between adjacent rows to preserve scan rhythm. Never add ornamental page-wide
  separators or a rule after the final row.
- The system Reduce Motion setting disables nonessential movement. Loading
  keeps a static accessible label even when its spinner is suppressed.
- Haptics are semantic and sparse: a light response for deliberate tactile
  actions or changed selection, plus successful commit, warning, and failure.
  Ordinary rows and passive surfaces never vibrate. Haptics never substitute
  for visible or spoken feedback.
- Every async action exposes an honest busy, cancelled, failed, or settled state.
  Background and unmount withdraw private presentation work. A tab may retain a
  foreground-only in-memory snapshot while polling is paused, then revalidate it
  without replacing useful content with a loading screen.
- Registry refresh may suspend connected-app admission while retaining the last
  exact identity snapshot; a transient read is never presented as account
  deletion or used to disconnect compatible sessions.

## Onboarding and accounts

First run uses a two-stage funnel. Welcome leads with **Set up Wren** and
**Watch an address**; the next setup screen exposes Create new, Import existing,
and account-free choices. Recovery education belongs inside secret branches.
Create recovery phrase and Create private key are distinct from their import flows.
Watch ENS names resolve while typing after a complete `.eth` suffix, show the
full resolved address plus configured-Mainnet provenance, and re-resolve before
one-tap admission.

Account detail leads with identity, full address, and Copy. Rename is secondary;
capabilities and vault management follow; irreversible removal stays last.
Created recovery phrases expose their pending backup state only beside the
Recovery phrase section on Account detail. Imported secrets do not repeat a
backup prompt, and Wallet never carries a resident backup warning.

## Wallet and Receive

Wallet opens on **All networks** for a new installation, then restores the last
All/single-network scope as a public presentation preference. Choosing a single
network also makes it the active chain for chain-specific operations. The inline asset preview
shows at most six complete rows; when more exist, one final **More assets / View
all** row closes the frame and opens the complete Assets route.

Receive inherits Wallet's scope. **All networks** presents the shared EVM
address as a chain-neutral address QR and does not offer an amount. Choosing one
enabled network produces an exact chain-bound EIP-681 request and exposes the
optional native amount. Explicit invalid or disabled network routes fail closed;
Receive never silently substitutes Ethereum or another network.

## Native secure screens

Secrets never move into React Native. Native create/import/reveal/backup screens
and transaction reviews use the same charcoal, inset, feather-gold, and clay
roles, numbered recovery-word grids, scroll-safe large text, 48 dp actions, and
TalkBack/VoiceOver labels. They preserve protected-window/capture handling,
device-owner authentication, lifecycle cancellation, bounded reveal time, and
explicit buffer clearing. System animation settings and accessibility timeouts
take precedence over decoration.

## Review checklist

- Compare the route with adjacent Wren routes and the current desktop behavior.
- Check default and maximum text size, narrow portrait width, keyboard, back,
  focus return, screen reader labels/order, reduced motion, and inactive state.
- Verify errors explain what changed and what did not change.
- Verify public labels, ENS, RPC, token, and WalletConnect metadata never become
  signing authority through presentation.
- Verify one recurring concept uses one shared component, selected state has a
  visible non-color cue, functional text is at least 12 px, and every action is
  at least 48 dp (52 dp for fields).
- Keep physical Android/iOS qualification separate from visual source review.
