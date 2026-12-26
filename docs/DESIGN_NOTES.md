# Design notes

What `web/src/styles.css` actually does today. This describes the stylesheet; it does not propose a
redesign. When the CSS changes, update this page.

## Type scale

Tokens on `:root`:

| Token | Value | Use |
| --- | --- | --- |
| `--font-xs` | 0.75rem | Small captions and badges |
| `--font-sm` | 0.85rem | Secondary text |
| `--font-md` | 1rem | Body |
| `--font-lg` | 1.25rem | Section headings |

Many rules still use rem literals instead of the tokens: 0.8rem, 0.85rem, 0.875rem, 0.9rem, 0.95rem,
1.1rem, 1.6rem and 2rem. They are not folded into tokens because several sit between two steps and
changing them would move text. The font family is the system UI stack.

## Semantic colour tokens

All defined on `:root`. Use a token, not a hex literal, in new rules.

| Token | Value | Meaning |
| --- | --- | --- |
| `--fg` | #1f2328 | Body text |
| `--fg-muted` | #59636e | Secondary text (about 5.3:1 on `--bg-muted`) |
| `--border` | #d0d7de | Default borders |
| `--border-strong` | #afb8c1 | Control borders, disabled borders |
| `--bg-subtle` | #f6f8fa | Quiet panels |
| `--bg-muted` | #eaeef2 | Disabled controls, chips |
| `--bg-selected` | #ddf4ff | Selected state |
| `--bg-warn` | #fff8c5 | Warning background |
| `--color-action` | #0b5cd5 | Buttons, focus rings, selected states |
| `--color-link` | #0b5cd5 | Links (same blue as action) |
| `--color-danger` | #a40e26 | Destructive buttons |
| `--color-error` | #b42318 | Bad or high-severity text (header banner, KPI delta, issue severity) |
| `--color-invalid` | #b3261e | Field validation (border, outline, message) |
| `--color-ok` | #1a7f37 | Success |

`--color-error` and `--color-invalid` are separate tokens because the values differ slightly and were
kept as they were; merging them would change pixels. Some palette values remain literals (the dark
header `#0f2a43`, amber and warning shades, `#fff`).

Other tokens: spacing `--space-1` to `--space-5` (0.25, 0.5, 0.75, 1, 1.5rem), `--radius` 6px,
`--shadow-1`, `--control-h` 2.25rem and `--control-radius` shared by button, select and input, and
`--overview-h` 3.25rem for the fixed header.

## Buttons

- A bare `button` is the primary action: filled `--color-action`, white text.
- `button.secondary`: white fill, `--fg` text, `--border-strong` border.
- `button.danger`: white fill, `--color-danger` text and border.
- `button.link`: no border, background or minimum height; underlined action-coloured text, for inline actions.
- `a.button` and `label.button` look like a secondary button; add `.primary` on `a.button` for the filled look.
- Disabled buttons (all variants) use muted colours, not opacity. `aria-busy="true"` plus disabled shows the progress cursor.
- Focus uses one shared `:focus-visible` rule for buttons, inputs, selects, links, summaries and tabindex targets.
- Print hides every button except `.summary-link`.

Icon buttons that set their own size must reset `min-height`, or the shared control height stretches them.

## Breakpoints

Width queries are `max-width`, written after the base rules they override:

| Query | Effect |
| --- | --- |
| 1180px | Hide the saved-state text in the header |
| 980px | Hide secondary header metrics |
| 899px | Narrow layout: menu button, drawer sidebar, single-column grids |
| 800px | Tighter cell padding in the Plans table |
| 640px | Smaller page padding |
| 480px | Phone: narrower metric columns, tighter inputs |

Other media queries: `prefers-reduced-motion: reduce` (stops the spinner) and `print`.
