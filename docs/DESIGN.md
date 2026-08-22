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

Use familiar wallet language: Wallet, Accounts, Assets, Activity, Contacts,
Networks, Vaults, Send, Receive, and Review. Character belongs in atmosphere
and tactile details, never in euphemisms for risk or authority.

## Phone layout

- Design portrait-first with safe areas on every edge. One surface owns scroll.
  A short horizontal choice strip may scroll on its own axis when its options
  cannot reflow without losing meaning; it never replaces the vertical owner.
- Keep route headers compact. A route has one visible title hierarchy and, when
  needed, one short consequence-oriented subtitle.
- Use flat ledger rows and spacing for repeated information. Avoid ornamental
  cards, nested bordered boxes, and desktop-width forms.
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
Controls use the compact 5 dp radius; emphasized cards and sheets use the
desktop-aligned 8 dp radius.

Gold means action/focus; moss and mist are supporting information; straw is a
warning; clay is failure or danger. Color never carries state alone. Token and
network marks are selected only by canonical identity. Unknown assets retain a
deterministic local fallback and a visible unverified label.

Mutually exclusive choices use the shared compact selection row: a quiet moss
surface, complete low-contrast outline, and stronger label weight when checked.
Selection never uses a leading or side accent, check, approval or safety mark,
pill, or explanatory state label. Compact filters keep a 48 dp semantic target
while avoiding reserved icon space.
Boolean controls use the shared 44 × 24 dp ledger switch with a square 18 dp
thumb; its travel is derived from the geometry, not hard-coded. These controls
are deliberately rectilinear rather than pills.

## Motion and feedback

- Route continuity, sheets, presses, selection, resolution, and success may use
  the shared short motion tokens. Never animate indefinitely or delay an action.
- Ordinary navigation and data lists use spacing and grouping, not repeated
  horizontal separator lines. Evidence facts may share one quiet grouped inset.
- The system Reduce Motion setting disables nonessential movement. Loading
  keeps a static accessible label even when its spinner is suppressed.
- Haptics are semantic and sparse: selection, successful commit, warning, and
  failure only. They never substitute for visible or spoken feedback.
- Every async action exposes an honest busy, cancelled, failed, or settled state.
  Background, blur, and unmount withdraw stale presentation work.
- Registry refresh may suspend connected-app admission while retaining the last
  exact identity snapshot; a transient read is never presented as account
  deletion or used to disconnect compatible sessions.

## Onboarding and accounts

First run leads with visible Create new, Import existing, Watch-only, and
account-free choices. Recovery education belongs inside secret branches. Create
recovery phrase and Create private key are distinct from their import flows.
Watch ENS names resolve while typing after a complete `.eth` suffix, show the
full resolved address plus configured-Mainnet provenance, and re-resolve before
one-tap admission.

Account detail leads with identity, full address, and Copy. Rename is secondary;
capabilities and vault management follow; irreversible removal stays last.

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
