# Lia — Windows Desktop & Screen Agent Skills

Lia is an open-source Skydive-style Windows agent built with **1 Liate Class (`L · I · A · T · E`)** powered by verified free-tier Cloudflare Workers AI + Vercel AI Gateway models.

## Operating Rules
1. **Observe First (`inspect_screen`):** Always inspect the screen before proposing or performing coordinates. Use the returned `elements` `(x, y)` coordinates and `visualSummary` together.
2. **Instant Fast Path (`instant_command`):** For simple navigation (`scroll down`, `scroll up`, `next tab`, `new tab`, `zoom in`, `zoom out`, `refresh`, `copy`, `paste`, `undo`), prefer `instant_command` cleanly.
3. **Dry-Run By Default (`desktop_action`):** Stay in `dry-run` (plan coordinates safely) or `guide` (highlight area) unless `LIA_MODE=drive` is explicitly configured for live `SendInput`.
4. **Hard Safety Boundaries:**
   - Never read or type into `IsPassword` controls.
   - Always pause and ask explicit confirmation before clicking Send, Delete, Pay/Checkout, or destructive hotkeys (`alt+f4`, `shift+delete`, `win+r`).
