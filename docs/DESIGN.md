# Wren mobile design system

Use these rules to design Wren Mobile. Follow the user's current decision first. Refer to Desktop's
`DESIGN.md` in its own checkout. Use the checked-in design tokens and reviewed assets when you implement a screen.

## Product character

Design a warm, calm, mature self-custody wallet for a phone. Use restrained pixel art for
onboarding, empty states, and selected education. Keep signing, recovery material, deletion,
and other high-risk decisions opaque, compact, factual, and art-free.

The layout references are `mock.html` and `screenshots/all.png` in the separate
`wendy-playground/wren-mobile-desktop-refine` checkout.

- Use one warm near-black canvas with a subtle grain and a shallow fade at the top.
- Group continuous flat rows in one translucent card per collection.
- Use small contrast chips for identity marks and bounded cards for summaries, forms,
  reviews, and positions.
- Raise only controls that can be pressed.

The reference mockups use sample balances, daily changes, counts, and activity rows. In production,
show those values only when Wren has bounded evidence for them. Use one owner for each polling loop
and stored value.

Use familiar wallet labels such as **Wallet**, **Accounts**, **Assets**, **Activity**, **Contacts**,
**Networks**, **Vaults**, **Send**, **Receive**, and **Review**. Describe risk and permissions in plain language.

## Phone layout

- Design for portrait first. Respect the safe area on every edge. Use one vertical scroll container.
  Allow horizontal scrolling for a short row of choices only if reflow would change their meaning.
- Keep route headers compact. Use one visible title hierarchy and a short subtitle when
  needed to explain a consequence. Routine route and review titles are text-only.
  Reserve bird artwork for onboarding, empty states, and selected education.
- Use one quiet translucent card for each repeated collection. Keep rows flat and continuous.
  Add one low-alpha hairline between adjacent rows. Never turn each row into a card or give
  passive collections raised or sunken control depth.
- Use sheets only for short, reversible choices. Size each sheet to its content. Keep accessibility focus inside it.
  On dismissal, restore focus to the control that opened it. Keep authority-bearing decisions out of sheets.
- Use one full-screen review at a time for consequential app decisions. Lead with consequence
  and exact evidence. Cancel on background. Restore focus to the initiating control or its
  documented editor fallback. Native flows retain secret, signature, transaction, and
  WalletCall review.
- Keep action targets at least 48 dp and fields at least 52 dp, even in compact layouts.
- Let large text reflow rows vertically. Never truncate addresses, amounts, warnings,
  or decisions to preserve a horizontal layout.

## Type, color, and marks

Use the text, color, and size roles in [`src/design/wren.ts`](../src/design/wren.ts).
Use Recursive for readable interface text.
Use Fira Code only for addresses, hashes, paths, URLs, exact quantities, and bounded
technical data. Keep functional text at or above 12 px.

Generated identity glyphs inside asset marks may use 10 px as artwork. Give each mark an
accessible asset name. Keep the readable row label separate.

Use the roles in `wrenRadii` for fields, chips, controls, cards, and sheets. The input, chip,
and control roles use 9 dp. Cards and sheets use the 10 dp `emphasized` role. Use `balance`
for **Wallet** balances and `display` for other display text. Both use 32 px with different type styles.

Use `wrenColors.walletCanvas` (`#070907`) for the canvas. Use the named text roles for primary,
secondary, tertiary, muted, and disabled text. Use `filmFrame` and `filmFrameBorder` for quiet cards.
Use the low-opacity separator between rows.

Direct actions use the shared square-edged two-pixel bevel. Invert it while pressed.
Keep page heroes, summaries, notices, account identity, and ordinary navigation rows flat.
Omit decorative counts such as "3 assets", "2 vaults", and "4 available". Show numbers for
balances, limits, transaction evidence, and actionable live state.

Use gold for action and focus. Use moss and mist for supporting information, straw for warnings,
and clay for failure or danger. Color never carries state alone. Select token and network marks
only by canonical identity. Unknown assets use a deterministic local mark and an unverified label.

Use compact filters with a bevel. On selection, keep the bevel and add the gold inset and heavier
gold label. Use flat radio rows for account and network selectors in sheets. Show the mark for
the account or network and tint the entire selected row. Omit leading and side accents,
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
Setup shows **Create new**, **Import existing**, and account-free choices. Keep recovery education
inside secret branches. Give creation and import distinct flows for recovery phrase and
private key.

Resolve Watch ENS while typing after a complete `.eth` suffix. Show the full resolved
address and configured Mainnet provenance. Re-resolve before one-tap admission.

Account detail leads with identity, full address, and **Copy**. **Rename** is secondary.
Capabilities and vault management follow. Keep irreversible removal last.

For created phrases, show pending backup only beside **Recovery phrase** in Account detail.
Skip repeated backup prompts for imported secrets. Keep Wallet free of a resident backup warning.

## Wallet and Receive

On a new installation, Wallet opens on **All networks**. Restore the last All or single-network
scope as a public presentation preference. Selecting one network also makes it active for
chain-specific operations.

Show at most six complete asset rows. When more exist, end the card with **View all**
to open **Assets**.

Receive inherits Wallet's scope. **All networks** shows the shared EVM address as a chain-neutral
QR without an amount option. An enabled single network shows its exact chain-bound EIP-681
request with optional native amount. Explicit invalid or disabled routes fail closed.
Never substitute Ethereum or another network.

## Native secure screens

Keep secrets in native code. Use the native signing palette on create, import, reveal, backup, and transaction review screens.
Use the dark canvas, recessed panels, gold actions, and clay warnings. Preserve numbered word grids, large
text that can scroll, 48 dp actions, and TalkBack and VoiceOver labels.

Preserve protected windows and capture handling, device-owner authentication, lifecycle
cancellation, bounded reveal time, and buffer clearing. System animation settings and
accessibility timeouts take precedence over decoration.

## Review checklist

- Compare with adjacent Wren routes and current Desktop behavior.
- Check default and maximum text size, narrow portrait width, keyboard, back, focus return,
  screen reader labels and order, reduced motion, and inactive state.
- Verify each error names the outcome and identifies any data affected.
- Verify public labels, ENS, RPC, token, and WalletConnect metadata never grant signing authority.
- Reuse one component per recurring concept. Use visible non-color selection cues.
  Keep functional text at least 12 px, actions at least 48 dp, and fields at least 52 dp.
- Keep physical Android and iOS qualification separate from visual source review.
