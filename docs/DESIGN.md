# Wren Mobile Design Guidelines

Token values, touch targets (`>= 48 dp` actions, `>= 52 dp` inputs), minimum type size (`>= 12 px`),
dark canvas (`#070907`), transparent `filmFrame`, and static `assets/wren-canvas.png` compositing
are defined in [`src/design/wren.ts`](../src/design/wren.ts) and enforced by
[`wrenDesignInvariants.test.ts`](../src/components/wrenDesignInvariants.test.ts) and `eslint.config.mjs`.

Only irreducible visual and interaction judgment belongs here:

## Visual character & copy

- Calm, factual self-custody UI. Reserve Wren bird illustrations for onboarding, lock cover, About, and empty states; keep signing, recovery, and destructive flows opaque, compact, and art-free.
- Omit decorative counts ("3 assets", "2 vaults") and AI filler copy. Show numbers only for balances, limits, transaction evidence, and live state.
- Never truncate addresses, amounts, warnings, or signing decisions to preserve a horizontal layout; let large text reflow vertically.
- Color never carries state alone. Keep visible non-color cues for selection, warnings, and errors.

## Layout & surfaces

- Portrait-first, one vertical scroll container per screen. Respect safe areas via `WrenScreen` / `useSafeAreaInsets()`.
- Group repeated rows in one transparent `WrenFilmFrame` card with uniform low-alpha hairlines between adjacent rows (no trailing rule after the final row, no per-row cards).
- Raise only pressable controls; keep summaries, notices, account identity, and navigation rows flat.
- Use sheets only for short, reversible choices (size to content, trap focus, restore focus on close). Keep authority-bearing or irreversible decisions in full-screen reviews.

## Motion & feedback

- Switch bottom tabs immediately; use a short native fade for pushed routes (disabled under Reduced Motion).
- Fade sheet backdrops independently from sheet translation; never animate indefinitely or delay an action.
- Defer focus-scoped DB/network refreshes until navigation presentation settles unless explicitly triggered by the user.
- Use light haptics sparingly on deliberate actions/selection; never vibrate passive surfaces or ordinary navigation rows.
