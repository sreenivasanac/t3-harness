# Harness Console design

A working tool that sits in T3 Code's browser panel. It should read like an instrument panel, not a product page.

## Constraints

- One H1 per view (the view's name). Two type families: the system UI face and the system monospace face. One accent colour. One primary action per view.
- No network requests: no web fonts, no icon fonts, no CDN. Everything is in `console/public/`.
- Vanilla HTML, CSS and JavaScript. No build step.

## Theses

- **Visual:** quiet and dense, neutral greys with a single burnt-orange accent that means "this needs you".
- **Content:** Needs you (the inbox) first; then runs, a new run, harness settings, prompts.
- **Interaction:** no decorative motion. A 120 ms colour change on press and focus; nothing else moves.

## Tokens (`app.css`, `:root`)

| Token | Light | Dark | Used for |
|---|---|---|---|
| `--bg` | `#f4f5f6` | `#101214` | page |
| `--surface` | `#ffffff` | `#171a1d` | inputs, the open question, code |
| `--text` | `#15181c` | `#e9ecef` | body and headings |
| `--muted` | `#5d6570` | `#9aa3ad` | secondary text, labels |
| `--line` | `#dcdfe3` | `#2a2f35` | dividers and input borders |
| `--accent` | `#a8410b` | `#f08c4a` | primary button, the count of open questions, focus ring |
| `--ok` / `--bad` | `#1f6f43` / `#a32020` | `#5fc48d` / `#f07a7a` | run status words only |

Type roles: `h1` 20/28 600; `h2` 15/22 600; body 14/21; caption 12.5/18 muted; mono 13/20 for prompts, paths and ids.
Spacing: 4, 8, 12, 16, 24, 32, 48. Radius: 6 px on inputs and buttons, nothing larger. Controls are at least 36 px tall on desktop, 44 px on touch widths.

## Never here

- Cards as layout. Lists, tables and dividers carry the structure; a border appears only around inputs and the mockup frames.
- Pills, badges, eyebrow labels, gradient anything, shadows, emoji, icons in tiles.
- Status shown by colour alone: the status is always a word.
- Spinners. A list that is loading says "Loading…" in place; an empty one says what would appear there.
