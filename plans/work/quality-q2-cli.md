# Quality session — CLI (help tree, everyday commands, piped and `--json`), macOS, `q2-cli`

Date 2026-11-29. Build under test: `7d016e1b6565` (`q2-cli`), `node apps/cli/build.ts --no-binaries` →
`apps/cli/dist/mao.mjs`. Scratch `MAOCODE_HOME=/var/folders/…/qa-cli.iFIjixFOlC`, scratch projects under
`/var/folders/…/qa-*`, ports 7398 only. Driven as `node <bundle> …` by absolute path, from `docs/start/quick-start.md`
and `mao --help`, plus one `tmux` TUI session at 100x30 for the screens that landed today.
Isolation: `~/.maocode` byte-identical before and after (mtime 11:27, no new files), the live 7340 server never contacted,
`mao doctor` named the scratch home's own keychain service.

## Major

| # | Step | What happened (verbatim, trimmed) | What a user expects | Severity | Status |
| - | ---- | --------------------------------- | ------------------- | -------- | ------ |
| 1 | In a project directory no command has run in yet: `mao goals --help`, `mao help goals` | `error: unknown command "goals"` / `hint: To send it as a prompt: mao -- goals …` / `EXIT=2`, for **all 29** generated groups (`accounts`, `profiles`, `keep-awake`, `presence`, `reviews`, …) while the same screen's `mao --help` GROUPS line and `--help --all` list them | The group help `mao --help` promised me | high | fixed — `4b1ba464` |
| 2 | Default `mao tui` (daemon channel), type `/federation`, Enter | `commands 0` / `nothing matches`, then `unknown command /federation: type / for the list, or // to send a message starting with /` | The Federation screen `/federation` landed today (`462efa26`); at worst, why it is not here and how to turn it on | high | fixed — `98182d64` |
| 3 | `pnpm exec vitest run --project unit apps/tui/test` on the branch head | `6 failed | 365 passed` — palette and launcher baselines predate the Federation row, plugins count 75 → 76, starters print `ctrl+1`, `/goal` gained `|complete`; `sandbox.test.ts` hard-codes `8 screens · 5 scenes` | A landing branch whose own suite is green | high | fixed — `80a5ce5a` |
| 4 | `mao tui`, `/goals.pause` (the row the palette offers for the goal commands) | overlay `goals.pause failed` → `OperationFailed → Pass id or threadId, or call it from an agent turn of the goal's thread.` | The operation's own words and the argument it needs, or the command to run instead (`mao goals pause <id>`); `OperationFailed` names nothing a person can act on | high | open |
| 5 | `mao compute providers` | `error: this installation has no server token, so a local command cannot reach its server` / `hint: Add a token with \`mao config edit\` (server.tokens) …` / `EXIT=1` | A read-only listing of this machine's compute adapters, or a hint that leads with `mao serve` (which does mint `secret:SERVER_OWNER`) instead of a JSON edit | medium | open |

## Minor

| # | Step | What happened (verbatim, trimmed) | What a user expects | Severity | Status |
| - | ---- | --------------------------------- | ------------------- | -------- | ------ |
| 6 | `mao status --json \| jq .profile` vs `mao profiles list` | `"profile": "local"` against `active: minimal (defaults)` | One answer to "which profile am I on": `profile` is the runtime mode (`local`/`server`/`worker`), the config profile is a different word with the same name | medium | open |
| 7 | `mao goals list` (and bare `mao goals`) | `133203aa	active	1/20	ship the thing` — no header row, `1/20` unlabelled | What `mao runs list` does: a header that names the columns (id, phase, round, objective) | low | open |
| 8 | `mao goals` vs `mao sessions` vs `mao profiles` (bare groups) | `goals`/`profiles`/`keep-awake` run a verb, `sessions`/`threads` print help | One rule for a bare group (golden rule 11 says help) | low | open |
| 9 | `mao memory note hello`; TUI `/memory` row | `n:861047fd-… [project, project] hello`; `◇ hello    project · project · /private/var/…` | Which of the two is the scope and which the kind | low | open |
| 10 | `mao doctor` (secrets row) | `… Unlock the login keychain: \`security unlock-keychain ~/Library/Keychains/login.keychain-db\`..` | One full stop | low | open |
| 11 | `mao tui`, `?` | footer `esc close · ←→ page · c a here, context` | The key line in words (`ctrl+a …`) | low | open |
| 12 | `mao tui`, `/` then `/traces` | the filter offers one row, `› /threads.access`, and Enter opens it (a tier-3 subsequence match) | "nothing matches" for a screen name that does not exist, rather than running an unrelated operation | medium | open |

Ranked worst first. If the list has to shrink: 12 → 10 → 11 are polish; 6 and 5 cost a reader time; 4 is the one worth
fixing next, because it is the only finding where the product asks the user to answer a question the surface cannot ask.

## Checked and NOT a problem

- Every one of the 107 groups in `--help --all` answers `<group> --help` with exit 0 in a warm project; the only failures
  are finding 1's cold-manifest case.
- `mao --help --all` vs `mao guide commands` vs `mao ops list --json` (357 operations): `guide commands goals` matches the
  group screen; no operation is listed and unreachable.
- Overlays are not transparent (the regression the Linux session filed): `?` and `/memory` paint their own rectangle and no
  frame text shows inside it — the borders visible beside a popup are the panes it does not cover.
- `mao plugins install docs/guide/hello-plugin` untrusted and `--grant trusted`, then `disable` → `enable` → `info`: all
  exit 0, `mao hello greet Ada` prints `Hello Ada`, the lockfile and config lines name the file they changed.
- `mao setup </dev/null` → `EXIT=1` with one `next:` line and one hint; `mao setup --json` → `"complete": false` and the
  whole step list, also exit 1.
- `mao serve --port 7398` on a project with no `.maocode`: no warning, `/nobody-built-this` → `404`, `/` → `200`, and it
  names the shared daemon already serving the same home on its own port.
- A first message with no model account answers the offline fallback (`No model account is set up yet, …`), then
  `run …: completed` — not `AgentModelMissing`.
- `mao goals create`, `goals list`, `pause|resume|complete|extend` exist as typed commands with the same words the TUI
  screen offers; the goal trigger fires (`activity`: `goal: ship the thing fired`) and the round completes on the next boot.
- `mao completions zsh|bash|fish` all emit `__complete --`, so the `--`-less form is not a broken path.
- `--json` failures keep stdout empty and put the envelope on stderr; a not-found goal answers the documented
  `{"goal": null, …}`.

## What worked (do not regress)

- `mao --help` in an empty directory lists everyday commands **and** the 29 generated groups; `--help --all` is 142 lines,
  `guide commands` 1976.
- Fresh home, `mao plugins list` → 58 of 87 enabled, the `○`/`●` vocabulary and the trailing hint agree.
- `mao status` in a scratch home boots in 149–156 ms and shows profile, home, who, project, sqlite, builtins, model,
  approvals, trust, inbox and `Running here` (a live `thread … running · 4 s · mao chat … --follow` seen and then gone).
- `mao doctor` reports 11 rows with `→` fixes and `worst: warn`, exit 0.
- `mao sessions sources` on a fresh home: three sources disabled, each with the command that enables it.
- `tmux` TUI at 100x30: threads sidebar, new-thread pane, starter tasks (`ctrl+1..3`), `/` → `commands 405`, `/memory` and
  `/skills` and `/accounts` screens paint, `/goals.pause` reaches the operation, `esc` closes cleanly.

## Timings (macOS, this Mac, three runs each, `node <bundle>`)

| command | wall | note |
| ------- | ---- | ---- |
| `mao --help` | 0.21 s | 0.21 / 0.21 / 0.21 |
| `mao ops list` | 0.24 s | 0.24 / 0.24 / 0.24 |
| `mao status` | 0.39 s | 0.38 / 0.39 / 0.39, boot 149–156 ms reported inside |

Still above the 150 ms budget in `plans/03-harness.md` (row 3 of the roadmap), and `--help` — the command that should be
cheapest — pays a hand-written table plus a snapshot read.

## Open question I could not settle

Whether finding 2's real fix is the notice I landed or the registry's stated intent ("a local install always lists it, so an
off plugin still has a discoverable screen"): the daemon channel reports `place: local` but `channel: remote`, so the gate
takes the remote branch and hides the screen. A check that would decide it: run `mao tui` with the plugin off on the
in-process channel and on the daemon channel and compare `mao page tools` / the palette rows.

## Fixes landed

| Finding | Commit | What changed |
| ------- | ------ | ------------ |
| 1 | `4b1ba464` `fix(cli)` | The typo guard judges a `--help` request with the shipped snapshot's paths and only refuses words the snapshot does not plan, so `mao goals --help` renders while `golas --help`, `goals lis --help` and `traces --help` still refuse with exit 2. Failing-first: `apps/cli/test/help-no-boot.test.ts` (both spellings, cold project, home stays byte-identical). |
| 2 | `98182d64` `fix(tui)` | `Slash.hiddenScreens` reports declared screens this connection does not offer, and the unknown-command notice names the operation they need and `mao <slash>` to explain it. Failing-first: `apps/tui/test/input.test.ts` (remote-channel model, no tools). |
| 3 | `80a5ce5a` `test(tui)` | Eight stale screen baselines refreshed and the sandbox's hard-coded `8 screens · 5 scenes` read as a header shape. `apps/tui/test` → 58 files, 371 tests passed. |

Gates on the fixed workspace: `pnpm exec vitest run --project unit apps/tui/test` (371 passed),
`pnpm exec vitest run --project unit apps/cli/test/{help-no-boot,help-tiers,obvious-command,obvious,command-boot,plugins-command-state,contract}.test.ts`
(59 passed), plus `typecheck`, `lint`, `fmt:check`, `regen -- --check`, `features:check`.
