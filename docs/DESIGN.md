# Wren mobile design system

This adapts Wren's visual system for mobile. Follow the current user decision first.
Read this document alongside Desktop's `DESIGN.md`, an out-of-repo reference. Then use the
checked-in design tokens and reviewed assets as implementation evidence.

## Product character

Design a warm, calm, mature self-custody wallet for a phone. Use restrained pixel art for
onboarding, empty states, and selected education. Keep signing, recovery material, deletion,
and other high-risk decisions opaque, compact, factual, and art-free.

The production composition follows the desktop-feel refinement. The `mock.html` and
`screenshots/all.png` references live in the out-of-repo
`wendy-playground/wren-mobile-desktop-refine` checkout.

- Use one warm near-black canvas with restrained global grain and top atmosphere.
- Group continuous flat rows in one translucent card per collection.
- Use small contrast chips for identity marks and bounded cards for summaries, forms,
  reviews, and positions.
- Raise only controls that can be pressed.

Study balances, daily changes, counts, and activity rows are illustrative. Show them in production
only with truthful bounded evidence owned by Wren. Do not add duplicate polling or storage owners.

Use familiar wallet language. Use Wallet, Accounts, Assets, Activity, Contacts, Networks,
Vaults, Send, Receive, and Review. Express character through atmosphere and tactile detail.
Use plain language for risk and authority.

## Phone layout

- Design portrait-first with safe areas on every edge. One surface owns scroll.
  A short horizontal choice strip may scroll when its options cannot reflow without losing
  meaning. Keep the vertical scroll owner.
- Keep route headers compact. Use one visible title hierarchy and a short subtitle when
  needed to explain a consequence. Routine route and review titles are text-only.
  Reserve bird artwork for onboarding, empty states, and selected education.
- Use one quiet translucent card for each repeated collection. Keep rows flat and continuous.
  Add one low-alpha hairline between adjacent rows. Never turn each row into a card or give
  passive collections raised or sunken control depth.
- Use sheets only for short, reversible choices. Size to content, isolate accessibility
  focus, and restore launcher focus. Keep authority-bearing decisions out of sheets.
- Use one full-screen review at a time for consequential app decisions. Lead with consequence
  and exact evidence. Cancel on background. Restore focus to the initiating control or its
  documented editor fallback. Native flows retain secret, signature, transaction, and
  WalletCall review.
- Preserve 48 dp commit actions and 52 dp fields. Dense treatment must preserve the semantic target.
- Let large text reflow rows vertically. Never truncate addresses, amounts, warnings,
  or decisions to preserve a horizontal layout.

## Type, color, and marks

The canonical roles live in `src/design/wren.ts`. Use Recursive for human UI text.
Use Fira Code only for addresses, hashes, paths, URLs, exact quantities, and bounded
technical data. Keep functional text at or above 12 px.

Generated identity glyphs inside asset marks may use 10 px as artwork. Give each mark an
accessible asset name. Keep the readable row label separate.

Use 7 dp radius for fields and filter chips, 9 dp for identity chips and compact tactile
selectors, and 10 dp for primary controls and bounded cards or sheets. Use the quiet 29 px
`balance` role for Wallet's sensitive balance. Reserve the 32 px display role for other content.

Use the warm near-black `#070907` canvas. Avoid absolute black. Populated views use warm
`#F2EFE8` primary, `#D6D2C8` secondary, `#97917F` tertiary or muted, and `#6D7568` disabled text.
Quiet cards use translucent `rgba(10, 15, 12, 0.38)` over the shared atmosphere. Green-alpha
hairlines preserve row rhythm.

Direct actions use the shared square-edged two-pixel bevel. Invert it while pressed.
Keep page heroes, summaries, notices, account identity, and ordinary navigation rows flat.
Omit decorative counts such as “3 assets,” “2 vaults,” and “4 available”. Show numbers for
balances, limits, transaction evidence, and actionable live state.

Use gold for action and focus. Use moss and mist for supporting information, straw for warnings,
and clay for failure or danger. Color never carries state alone. Select token and network marks
only by canonical identity. Unknown assets use a deterministic local mark and an unverified label.

Use compact tactile filters. Preserve pressable depth when selection adds the full low-contrast
gold inset and stronger gold label weight. Account and network selectors in sheets use flat
radio rows with canonical marks and a whole-row selected surface. Omit leading and side accents,
checks, approval or safety marks, pills, and explanatory state labels. Keep a 48 dp semantic
target without reserving icon space in filters.

For booleans, use the shared 44 × 24 dp ledger switch with a square 18 dp thumb.
Derive thumb travel from the geometry. Keep the switch rectangular.

## Motion and feedback

- Route continuity, sheets, presses, selection, resolution, and success may use the shared
  short motion tokens. Never animate indefinitely or delay an action.
- Fade a sheet's static backdrop independently. Translate only the sheet. Keep the dimming
  layer and its perceived shadow in place.
- Switch bottom tabs immediately. Use one short native fade for pushed routes. Avoid
  translating two texture-rich screens across the viewport. Keep inactive screens live so
  protected native flows unwind without stale Fabric work. Reduced Motion removes the fade.
  Use the same dark wallet color for the native root, splash, scene, and React canvas.
- Keep route-sized canvases solid and cheap to composite. Use one static low-opacity grain
  tile and a shallow top fade. Cards and rows need no animated texture uploads. Start
  focus-scoped database and network refresh after presentation settles unless the user
  explicitly refreshes.
- Animate only selection inset opacity on the native driver. Keep color interpolation
  away from input and route work on the JS thread.
- Ordinary navigation and data lists may use one low-alpha hairline between rows. Skip
  ornamental page-wide rules and the rule after the final row.
- Reduce Motion disables nonessential movement. Keep a static accessible loading label
  even when the spinner is suppressed.
- Use a light haptic for deliberate tactile action or changed selection. Use commit,
  warning, and failure haptics sparingly. Ordinary rows and passive surfaces never vibrate.
  Keep visible or spoken feedback.
- Expose a busy, cancelled, failed, or settled state for every async action. Withdraw private
  presentation work on background and unmount. A tab may keep a foreground-only memory
  snapshot while polling is paused. Revalidate it without replacing useful content with
  a loading screen.
- Registry refresh may suspend connected-app admission and keep the last exact identity
  snapshot. A transient read cannot justify displaying account deletion or disconnecting
  compatible sessions.

## Onboarding and accounts

First run has two stages. Welcome leads with **Set up Wren** and **Watch an address**.
Setup shows Create new, Import existing, and account-free choices. Keep recovery education
inside secret branches. Give creation and import distinct flows for recovery phrase and
private key.

Resolve Watch ENS while typing after a complete `.eth` suffix. Show the full resolved
address and configured Mainnet provenance. Re-resolve before one-tap admission.

Account detail leads with identity, full address, and Copy. Rename is secondary.
Capabilities and vault management follow. Keep irreversible removal last.

For created phrases, show pending backup only beside **Recovery phrase** in Account detail.
Skip repeated backup prompts for imported secrets. Keep Wallet free of a resident backup warning.

## Wallet and Receive

On a new installation, Wallet opens on **All networks**. Restore the last All or single-network
scope as a public presentation preference. Selecting one network also makes it active for
chain-specific operations.

Show at most six complete asset rows. When more exist, finish the frame with
**More assets / View all** to open Assets.

Receive inherits Wallet's scope. **All networks** shows the shared EVM address as a chain-neutral
QR without an amount option. An enabled single network shows its exact chain-bound EIP-681
request with optional native amount. Explicit invalid or disabled routes fail closed.
Never substitute Ethereum or another network.

## Native secure screens

Keep secrets in native code. Use charcoal, inset, feather-gold, and clay on native create,
import, reveal, backup, and transaction review screens. Preserve numbered word grids, large
text that can scroll, 48 dp actions, and TalkBack and VoiceOver labels.

Preserve protected windows and capture handling, device-owner authentication, lifecycle
cancellation, bounded reveal time, and buffer clearing. System animation settings and
accessibility timeouts take precedence over decoration.

## Review checklist

- Compare with adjacent Wren routes and current Desktop behavior.
- Check default and maximum text size, narrow portrait width, keyboard, back, focus return,
  screen reader labels and order, reduced motion, and inactive state.
- Verify errors explain what changed and what did not change.
- Verify public labels, ENS, RPC, token, and WalletConnect metadata never grant signing authority.
- Reuse one component per recurring concept. Use visible non-color selection cues.
  Keep functional text at least 12 px, actions at least 48 dp, and fields at least 52 dp.
- Keep physical Android and iOS qualification separate from visual source review.
