# Wren confluence study

One non-production Wallet, Earn, and Control study combining:

- Quiet Ledger proportions, typography, and privacy restraint
- Pixel's sunken containment and tactile construction
- Dusk's dark-green atmosphere and grain
- Shelf's compact live-state presentation
- The photo studies' environmental world-building

The artwork is richest in Earn, quieter in Wallet, and deliberately secondary in Control. Product
behavior and production routes are unchanged.

Balances, daily changes, counts, and activity rows in these static screens are demo content. The
production app may use their composition only when it has truthful bounded evidence; it must not
fabricate a performance delta or create another polling/data owner merely to populate the mock.

The refinement pass keeps only three material levels: flat editorial canvas, sunken collections, and
raised actions. Wallet uses a shallow grounded horizon, Earn separates selection from execution and
keeps its position summary flat, and Control presents capability state inline instead of duplicating it
across dashboard tiles.

## Production material contract

- **Flat** is the default for page canvas, heroes, summaries, notices, explanatory copy, and navigation.
- **Sunken** is reserved for one bounded repeated collection or one editable/data-display field. Do not
  wrap a sunken collection in another frame. Small icon wells may sit inside a collection, but gain depth
  through contrast rather than thick borders.
- **Raised** is reserved for controls that can be pressed. A persistent selection is inset rather than
  raised. Never use tactile treatment on passive cards or status copy.
- Earn's chain selector is one shallow well containing raised choices; the position summary remains flat.

## Production interaction contract

- A raised control depresses by 2 px over 90 ms and inverts its bevel. Selected controls remain inset.
- Keyboard focus uses a visible gold outline. Native touch targets remain at least 44 pt/dp, and text
  scaling must not be disabled.
- Reduced-motion mode removes positional press motion while preserving immediate color and state feedback.
- Use Expo Haptics sparingly: selection feedback for an actual selector change, a light impact for a
  deliberate tactile action, and notification feedback only for completed success, warning, or error
  outcomes. Never use haptics for scrolling, ordinary row navigation, or as the only feedback channel.
- Reference: <https://docs.expo.dev/versions/v57.0.0/sdk/haptics/>.

Render with:

```sh
node docs/design-mocks/wren-confluence-2026-08-23/capture.mjs
```
