# Who pays for an agent's model, and where the harnesses live

Two owner asks (2026-12-07):

1. "I need a way to say 'any account for this model', or 'this model with these accounts, in any order, in this order,
   or this one account first then the rest' — with a great UX."
2. "Is there a place to see the harnesses found, like we used to have in agent profiles? It could be in the same panel
   or another, IF there is information and IF there are things to do with it."

Method: `ask-rephrased` (round 1, the need only), `replicate-best`, then `ask-council` (round 2, our default). Seats:
Claude Opus 5.5 (Claude A account), GPT-6.2 Sol (Codex), DeepSeek 4.1 Flash (OpenCode Go, `flash-seat.sh`). Answers
are kept verbatim in [agent-routes-and-harnesses-2026-12-07/](agent-routes-and-harnesses-2026-12-07/).

## 1. Account routing

### References (recall, not re-checked against today's docs)

| Product                             | What it does best                                                                                             | Verdict                                                                   |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Portkey configs                     | A `fallback` or `loadbalance` strategy over targets, nestable: ordered models whose targets are pools of keys | Copy the shape: an ordered route list, each route a set of payers         |
| LiteLLM Router                      | Several deployments under one model name, picked by usage, with cooldowns; cross-model `fallbacks` on top     | Copy "every account of a model before the next model", and skipping spent |
| OpenRouter provider routing         | Default needs no config; `order`, `allow_fallbacks`, `only`/`ignore` only when you want to pin                | Copy "omitted = any, best first"; a named list only when needed           |
| Cursor / Zed model pickers          | One-click model choice                                                                                        | Copy only the one-click add; they have no account routing                 |
| DSH model picker (notrecode's port) | Accounts with their quota beside each model                                                                   | Keep the account names and quota words in the popover rows                |

### What was there

An agent had `model`, one `account` id (or none) and ordered `fallbacks` of `{ model, account? }`; `models.fallbacks`
chains could not name an account. Reproduced on 2026-12-07: the owner's executor (`deepseek-v4.1-flash` paid by
`opencode-go_mathias`, then the same model paid by `opencode-go_alex`) stopped at Mathias when his plan was spent,
because a quota refusal was not "retryable" (`plugins/models/test/account-routes.test.ts`, first case, red before).

### Decision

1. A route's `account` is omitted (any usable account, best first), an id (that one only, so the owner's config reads
   unchanged) or `{ ids, order: listed|best, rest: stop|any }`: these in order, these best first, and then any other.
   The two-field split is Opus's round-2 change: it also covers "Mathias or Alex, then any", which four named modes
   missed.
2. `models.routes` plans the calls: each route expands into one attempt per paying account, each (model, account) pair
   once, every named or known account it skips listed with a short reason and its reset time. `models.payers` is the
   seam: the models plugin reads `models.accounts`, ai-accounts ranks by `accounts.select` (quota left, signed in).
3. The chain moves on from rate limits and outages as before, and from a spent, signed-out or missing account when the
   next call is paid by another account nobody refused yet; a refused account is not asked again in that call.
4. UI: the Models list keeps one row per model; the account chip names the choice ("Any account", "Mathias only",
   "Mathias → Alex", "Mathias or Alex, then any") and opens a popover: Any account, a checklist of the provider's
   accounts (numbered with ↑↓ while "Keep this order" is on) and "Then any other account". A "Likely next" line under
   the list (Sol: a preview, since quotas move) opens on every planned call and each skipped account.
5. CLI: the generated `--agent.account` takes the id or the JSON object; `notre models routes --routes '[…]'` prints the
   plan. No string grammar (`a>b|c>*`): all three seats flagged shell quoting and id delimiters.

| Seat           | Round 1 (need only) | Round 2 (our default) |
| -------------- | ------------------- | --------------------- |
| Claude Opus    | no score            | 8/10                  |
| GPT Sol        | no score            | 8.5/10                |
| DeepSeek Flash | no score            | 8/10                  |

Disagreements kept: Sol wants installation-wide chains to follow an agent's own routes (today an agent's routes win and
the chain is ignored for that call) — deferred. Flash wanted a schema version field — rejected (pre-release rule).

## 2. Harnesses

### What main shows

Settings › Harnesses is a section (not a row): one row per CLI with its version and the latest, the installer chip, a
state chip, Details (path and the update hint) and Update behind a confirmation, plus a block for enrolled machines. The
Agents panel's list ends with one quiet "Harnesses" row naming the installed ones and opening that section. Missing:
which accounts each CLI is signed in to, which profiles run on it, and a way from a row to either.

### References

| Product                               | Taken                                                     | Skipped               |
| ------------------------------------- | --------------------------------------------------------- | --------------------- |
| JetBrains Toolbox                     | Quiet rows, installed → latest, preview before update     | Auto-update, channels |
| Homebrew / Flutter doctor             | One line per tool, the problem in words, the copyable fix | Walls of diagnostics  |
| Tailscale machines                    | Counts and badges only for what differs from normal       | Bulk admin actions    |
| VS Code Extensions (local and remote) | Row with inline detail; per-host context                  | Marketplace browsing  |

### Decision

1. Settings › Harnesses stays the one home. Each row gains "N accounts · N profiles", written as the problem when there
   is one ("1 signed out", "1 spent") — Opus round 2: a tint says nothing.
2. Details gains the accounts signed in through that CLI (name and state) and the profiles that run on it (each opens
   the agent), with "Add an account" opening the AI accounts section.
3. Deferred: rows per machine (Sol, Flash), passive last-turn health (all three: next slice), a token-spending test,
   setting a profile's harness from here (all three: it belongs in the profile editor).

| Seat           | Round 2 |
| -------------- | ------- |
| Claude Opus    | 7.5/10  |
| GPT Sol        | 8/10    |
| DeepSeek Flash | 8/10    |

## 3. Visual council

Blind pairs (ours against a reference, sides shuffled, key in `visual-key.txt`): the routes popover against DSH's model
picker (accounts with their quota beside each model), Settings › Harnesses against JetBrains Toolbox's tool list.
Captures: `apps/web/artifacts/r66-agents/` (sheets `sheet-routes-*.png`, `sheet-harnesses-*.png`). Scores are our side's.

| Cell                    | Round 1 (Opus/Sol/Flash) | Round 2       | Round 3     | Round 4     | Round 5       | Median now |
| ----------------------- | ------------------------ | ------------- | ----------- | ----------- | ------------- | ---------- |
| Routes popover, desktop | 6 / failed / 7           | 6 / 8.5 / 8.5 | —           | —           | —             | 8.5        |
| Routes popover, phone   | 6 / failed / 7.5         | 5 / 8 / 8     | —           | —           | —             | 8          |
| Harnesses list, desktop | 6 / failed / 8           | 6 / 7 / 9     | 6 / 7 / 8   | 6 / 7.5 / 8 | 6.5 / 7 / 8   | 7          |
| Harnesses list, phone   | 5 / failed / 8           | 5 / 6 / 8.5   | 5 / 5.5 / 6 | 5 / 6.5 / 7 | 5.5 / 6.5 / 7 | 6.5        |
| Harnesses, details open | —                        | —             | 6 / 7.5 / 9 | 7 / 8 / 8   | 7.5 / 7.5 / 8 | 7.5        |

Closed after their notes: the next account marked in the popover and each account's quota left or skip reason under its
name; short model names on route rows; account names shortened to what tells them apart on the chip; the dependency line
under each CLI's name; Update on the title line and the redundant state chip dropped on a ready row; Sign in beside a
signed-out or unchecked account; profile chips marked as links; a phone row stacked as name, version, dependencies,
actions. Every seat said it would ship our side for this need (the reference has no dependency view).

Left, with the reason: the Harnesses cells stay at 6.5–7.5. The seats' remaining notes are the Settings page chrome above
the list (title, description, search, Modified: shared by every section), no product icons per CLI, and Update repeated on
every row because every CLI on the capture host had one; the 44 px phone targets are a project rule. Sol's round 1 failed
on an argument-order mistake (prompt after `-i`).
