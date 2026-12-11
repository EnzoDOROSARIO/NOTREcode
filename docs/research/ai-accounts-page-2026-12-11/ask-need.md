Answer from knowledge only; do not run commands or edit files.

# The need

A developer runs AI coding agents all day. They pay for about 15 AI accounts across several providers: three or four
subscription logins each for Claude, ChatGPT/Codex, an OpenCode plan, GitHub Copilot and Mistral, plus a couple of
pay-per-token API keys. Each subscription has its own usage windows that reset on their own clocks: a 5-hour session
window, a weekly window, sometimes a monthly one, a per-model weekly allowance (e.g. "Weekly · Opus"), and API keys
have a money balance (e.g. "6.13 EUR left of 25.50"). An agent harness routes each turn to an account with quota left.

They open a full page (desktop first, ~1000–1600 px wide, also used on a 390 px phone) to manage these accounts:

1. See at a glance, for all ~15 accounts, which ones have quota left in which window and when each window resets
   (relative "in 1h 53m" and the absolute day/time on demand), which are spent, signed out or turned off.
2. Rename an account, sign it in again, turn it on/off for routing, reorder accounts within a provider (routing
   priority), remove one.
3. Configure one account in depth: which models it offers are shown/hidden/favourited, default reasoning effort,
   context window per model, and whether it may spend pay-as-you-go extra usage.
4. Add a new account (pick provider, sign in through the provider's own CLI or paste an API key).

Constraints: keyboard-reachable, small corner radii (4–8 px), quiet borders, compact density (a power-user tool, like a
developer console). No helper text or taglines. Transient feedback ("Renamed.") must not shift the layout.

What goes wrong in a typical attempt at this page: the list of accounts is a narrow column of tall cards beside a
detail pane, so with 15 accounts the person scrolls a lot and cannot compare quotas side by side; usage rows inside a
narrow card wrap or get clipped ("Limit reached 1h 53m" cut off at the card edge); status ("limit reached", a coloured
dot) competes with the name; a confirmation message replaces the page subtitle.

# Questions

1. Which 2–4 products solve this (or something close enough to adapt) with the best UX? Why those?
2. What exactly to copy from each, and what to skip.
3. The usual way to make this kind of page good, step by step (layout regions, what goes in the list row vs the detail,
   how to show several usage windows per row compactly, how to show reset times, where feedback goes).
4. One idea we would not think of.

Keep it under 600 words, numbered.
