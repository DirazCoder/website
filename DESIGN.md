# DESIGN.md — the AETHER flat UI system

This documents the app's real look: the plain, flat style of the **Settings** dialog.
Every new surface (sidebar, library, projects, plugins, cards, menus) follows this file.
The tokens below are defined once in `index.html` on `:root` and must be used via
`var(--app-*)`; do not hard-code hex values in new UI.

## Principles

- Plain and flat. No neon, no glow, no gradients, no scanlines, no emojis, no all-caps
  labels, no decorative animations. Existing chat messages keep their current style.
- 1px borders, small radii, muted grays; one blue accent for interactive states and
  one orange accent (the brand `#d97757`) for the send button / brand marks only.
- Real system fonts: `Inter, ui-sans-serif, system-ui, sans-serif`. Never the old
  cyberpunk display fonts for new UI.
- Text is sentence case. Buttons are verbs ("Rename", "Add to project"). Destructive
  actions are red text only, never a red button.
- Focus is always visible: `outline: 2px solid var(--app-accent); outline-offset: 2px`.
- Works at any width: rows wrap, tabs become a horizontal scroll row under 640px,
  dialogs are `min(1040px, 100vw - 32px)` wide and `min(720px, 100dvh - 32px)` tall.

## Tokens (shared CSS variables)

| Token | Value | Use |
|---|---|---|
| `--app-bg` | `#191919` | Page and header background |
| `--app-surface` | `#222222` | Cards, dialogs, panels |
| `--app-surface-2` | `#2c2c2c` | Inputs, default buttons |
| `--app-surface-hover` | `#383838` | Button hover |
| `--app-border` | `#3b3b3b` | Card / dialog border |
| `--app-border-input` | `#454545` | Input and button border |
| `--app-border-soft` | `#333333` | Divider lines inside panels |
| `--app-text` | `#f2f2f2` | Headings |
| `--app-text-2` | `#eeeeee` | Body and control text |
| `--app-muted` | `#a3a3a3` | Secondary text, descriptions |
| `--app-accent` | `#3b82f6` | Selection, checked switches, focus ring |
| `--app-accent-2` | `#d97757` | Brand orange (send button, logo) |
| `--app-danger` | `#f87171` | Destructive text |
| `--app-radius` | `8px` | Buttons, inputs, small cards |
| `--app-radius-md` | `10px` | Selects, tab buttons, text inputs |
| `--app-radius-lg` | `16px` | Dialogs and large cards |
| `--app-font` | `Inter, ui-sans-serif, system-ui, sans-serif` | All new UI text |

## Components

### Dialogs and panels
`background: var(--app-surface)`, `border: 1px solid var(--app-border)`,
`border-radius: var(--app-radius-lg)`, no shadow (menus may use `box-shadow: 0 16px 40px rgba(0,0,0,.5)`),
backdrop `rgba(0,0,0,.65)`. A `.settings-bar` style header: 14px 20px padding,
18px/600 title, 32px close button, `border-bottom: 1px solid var(--app-border-soft)`.

### Buttons
13px text, `padding: 8px 14px`, `background: var(--app-surface-2)`,
`border: 1px solid var(--app-border-input)`, `border-radius: var(--app-radius)`,
color `var(--app-text-2)`, hover `background: var(--app-surface-hover)`.
No text-shadow, no clip-path, no transform. Destructive buttons: same shape,
`color: var(--app-danger)`.

### Inputs, selects, textareas
`background: var(--app-surface-2)`, `border: 1px solid var(--app-border-input)`,
`border-radius: var(--app-radius-md)`, color `var(--app-text-2)`, `padding: 10px 12px`.

### Switch (checkbox)
40x22 pill, background `#555`, checked `var(--app-accent)`, 18px white round knob
that slides 18px. Use a native `<input type="checkbox">` styled this way.

### Tabs
Left rail 220px (top scroll row under 640px). Transparent buttons, 14px,
`padding: 10px 14px`, `border-radius: var(--app-radius-md)`; the current tab gets
`background: #343434; color: #fff` via `aria-current="true"`.

### List rows
`min-height: 72px`, `padding: 12px 0`, `border-bottom: 1px solid var(--app-border-soft)`,
14px text, labels `var(--app-muted)`. Controls right-aligned, wrap on narrow screens.

### Menus and dropdowns
`background: #303030`, `border: 1px solid var(--app-border-input)`,
`border-radius: 12px`, `padding: 6px`, full-width left-aligned items with
`border-radius: var(--app-radius)`, hover `#3d3d3d`. Keyboard shortcuts shown right,
muted. Destructive item in `var(--app-danger)`.

### Toasts
Bottom-center, `var(--app-surface)` background, 1px `var(--app-border)` border,
13px text, auto-dismiss.

## Rules for new chat-adjacent UI

- Cards rendered **inside the chat history** must match existing chat message cards
  (`.chat-ai` styling); only surfaces outside the chat stream follow this file.
- Untrusted content (web results, file names, MCP/plugin data) is always escaped
  before it reaches the DOM; never inject it as HTML.
- Never restyle existing chat messages. New features extend, they do not repaint.
