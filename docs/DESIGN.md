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
- Keep route headers compact. A route has one visible title hierarchy and, when
  needed, one short consequence-oriented subtitle.
- Use flat ledger rows and spacing for repeated information. Avoid ornamental
  cards, nested bordered boxes, and desktop-width forms.
- Use sheets only for short, reversible choices. They size to content, have a
  single Close action, isolate accessibility focus, restore launcher focus, and
  never contain the final signing decision.
- Commit actions remain at least 48 dp; fields are at least 52 dp. Dense visual
  treatment must not shrink the semantic target.
- Large text may reflow rows vertically. Never truncate an address, amount,
  warning, or decision solely to preserve a horizontal layout.

## Type, color, and marks

The canonical roles live in `src/design/wren.ts`. Use Recursive for human UI
text and Fira Code only for addresses, hashes, paths, URLs, exact quantities,
and bounded technical data. Functional text stays at or above 12 px.

Gold means action/focus; moss and mist are supporting information; straw is a
warning; clay is failure or danger. Color never carries state alone. Token and
network marks are selected only by canonical identity. Unknown assets retain a
deterministic local fallback and a visible unverified label.

## Motion and feedback

- Route continuity, sheets, presses, selection, resolution, and success may use
  the shared short motion tokens. Never animate indefinitely or delay an action.
- The system Reduce Motion setting disables nonessential movement. Loading
  keeps a static accessible label even when its spinner is suppressed.
- Haptics are semantic and sparse: selection, successful commit, warning, and
  failure only. They never substitute for visible or spoken feedback.
- Every async action exposes an honest busy, cancelled, failed, or settled state.
  Background, blur, and unmount withdraw stale presentation work.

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
- Keep physical Android/iOS qualification separate from visual source review.
