# QA report — TUI, macOS (tmux) after batches S and V (quality-a-tui)

Date 2026-11-30, 06:35–06:50 CET. Build under test: this worktree at `64a7fcc7`
(`node apps/cli/build.ts --no-binaries --no-web` → `apps/cli/dist/mao.mjs`, `dist/.source-commit 64a7fcc7c7e3`).
Scratch homes `~/qa-a29/home` (+ `qa-a29-h2`, `qa-a29-h3` for the two plugin sequences), scratch project
`~/qa-a29/proj` (a bare `git init` with no README, then one README with an open TODO), no model account: the only turn
that ran was the offline fallback (`Model offline/default`), so no token was spent. Driven in tmux 3.7c,
`TERM=xterm-256color`, at 80×24, 90×28 and 120×40 with one live resize chain (80 → 120 → 200 → 90 → 120 → 80).

**Host deviation, recorded rather than glossed.** This order was dispatched to `vibe-linux`; from this machine no Linux
host is reachable (`ssh worker-a` / `m4-pro`: `Could not resolve hostname`, no Docker daemon answering within 90 s), so
the session ran on macOS 26.5 (arm64, tmux 3.7c) — the same surface, a different OS. Everything a terminal renderer
decides (widths, truncation, overlay rectangles, key decoding) is host-neutral and is what this report is about; the
Linux-only cells are listed as gaps in Limits, not as passes.

Isolation: every `mao` call, every tmux pane and all four scratch homes carried their own `MAOCODE_HOME`; `ls -ld
~/.maocode` is unchanged (Nov 29 23:11) and the only `mao.mjs serve` on the box is another executor's
(`maocode-l13-OsTNY9`, PID 35801 — not touched, not mine). My own tmux session `qa-a29-tui` is the only one started here.

## Session row (for `quality-session/references/last-sessions.md`)

| Date       | Surface | Host          | Report                      | Top findings                                                                                                                                                                                                                     | Fixes on `main@origin` |
| ---------- | ------- | ------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| 2026-11-30 | TUI     | macOS (tmux)  | `plans/work/quality-a-tui.md` | a bare-CR paste loses every line break (no paste block, one run-on line); `/problems` and `/handoff` open onto `OperationFailed` when no thread is open; a screen's answer is clipped and replaces the footer at every width (80→200); `plugins disable` → `enable` left one `rejected` generation and a `plugin files were not loaded` WARN on a plugin that works | none (report only)     |

## Scope: what this base actually has

The order named 22 screens and the `$VISUAL` key. On `64a7fcc7` **13 of them have no `maocode.tui` row and no `/slash`
row at all** — `/subscriptions`, `/improve`, `/pr`, `/packs`, `/instructions`, `/pools`, `/mcp`, `/plans`, `/hooks`,
`/shares`, `/notify`, `/discover`, `/subagents` (checked against `apps/tui/src/app/screens.gen.ts`, 36 rows, and at
runtime with `/` + Enter: `commands 0`/`nothing matches` and no `›` row) — and `$VISUAL`/`$EDITOR` appears nowhere under
`apps/tui/src` (`grep -rn 'VISUAL\|EDITOR' apps/tui/src` → no match; only `plugins/config` honours it). Those S/V
changes have not landed on this base; driving them is impossible and re-filing them would be noise.

What did land and was driven: the eight S/V screens `starters`, `bestof`, `problems`, `handoff`, `awake`, `runs`,
`browsers`, `holds`, the `?`-on-a-screen page (`be9a5005`), the paste blocks (`apps/tui/src/app/pastes.ts`) and the
transcript find bar (`transcript-find.ts`).

## Blockers / High

| #   | Step | What happened (verbatim, trimmed) | What a user expects | Severity | Status |
| --- | ---- | --------------------------------- | ------------------- | -------- | ------ |
| 1 | fresh home, composer focus, paste six lines with `tmux paste-buffer -p` (bracketed paste) | the composer holds `line one of the pasteline twoline threeline fourline fiveline six` — one run-on line, no `[pasted 6 lines]` marker | a pasted block keeps its line breaks, or becomes one `[pasted N lines]` row that expands on demand | **blocker** (a pasted stack trace, patch or code block is silently corrupted) | **open** — `apps/tui/src/input/raw.ts:286` normalizes `\r\n` but not a bare `\r`; proven at the decoder: `makeRawDecoder().push('\u001b[200~a\rb\u001b[201~')` → `"a\rb"`, while `\r\n` and `\n` both give `"a\nb"`. Test to write: `apps/tui/test/paste-cr.test.ts` |
| 2 | fresh home, `/problems` then `Enter`; then `/handoff` | `Problems · 0` / `/ filter` / `nothing yet` / `! OperationFailed → check the id; \`mao threads list --all\` lists every thread, archi…`; `/handoff` the same shape: `! OperationFailed → Check the thread id with threads.list.` | a screen that needs a thread says so, as `/holds` does (`› No thread open open one with mao threads list, then /holds says what …`) | high | **open** — `plugins/code-intel/src/tui/problems.ts`, `plugins/handoff/src/tui/handoff.ts` (`load.input` sends `{ thread: '' }`, and neither declares `when: model => model.selected !== null`). Test: `apps/tui/test/screen-problems-no-thread.test.ts` |
| 3 | fresh home, `?` then `a` (the "keys by context" page) at 80×24, 90×28, 120×40 | every rationale cut mid-word at the same column, with no `…` and no wrap: `move focus; except: commands list (next row), screen`, `close what is on top, then the search or the command`, `/ composer: commands; sidebar: thread search; transcri`, `↑↓ j k … in the compose` | the page whose whole purpose is the *reason* for a key shows the reason | high (the words that carry the reason are never drawn, at any width up to 200) | **open** — `apps/tui/src/app/key-help.ts` (`HelpRow.what` is one long row) + `apps/tui/src/app/view.ts` (draws it in one column). Test: `apps/tui/test/help-overlay-fits.test.ts` |
| 4 | `/runs`, `p` on `○ no runs recorded`; `/budgets` (plugin enabled), `u` on `Budgets · 0` | `/runs`: `! nothing has run here yet: a message in a thread starts a turn, and t…` — the answer takes the footer's row, so `[p] Pause [u] Resume [x] Cancel` vanish; at 200×50 the same line is still clipped (the overlay's width stops at ~88 columns). `/budgets`: pressing `u` changes nothing at all — no answer, no sentence | a key the footer offers either acts, or says why it cannot, in words that fit | high | **open** — `apps/tui/src/app/view.ts` (the answer is a single clipped line in the footer's place) + `apps/tui/src/app/update.ts` (returns early when the row is the placeholder: goals `p`, budgets `u`). Test: `apps/tui/test/screen-answer-readable.test.ts` |
| 5 | fresh home, `mao plugins install docs/guide/hello-plugin` (untrusted), `mao plugins disable hello`, `mao plugins enable hello`, then any command | `[06:47:45.370] WARN (#6): plugin files were not loaded: contributions target unknown operation tools.exposed. Fix the plugin file, or inspect plugins.history and use plugins.revert.` — while `mao plugins info hello` prints `status enabled` and `mao tool hello.greet` answers `{"text":"Hello qa3"}`; `plugins history` ends `#5 … rejected — contributions target unknown operation tools.exposed` next to `#4 … active`, **with the same manifest hash and the same file hash** | enabling a plugin that was disabled and is still installed leaves nothing to fix | high (a warning about a plugin that works, on a command that has nothing to do with plugins) | **open, intermittent**: 1 of 4 untrusted attempts after `disable`→`enable`; 0 of 3 with `--grant trusted`; 0 of 6 on the boot after. As far as I could trace it, a load-order race between the isolated plugin's `tools.exposed` contribution and the plugin that provides that operation (`plugins/artifacts/src/plugin.ts`, `plugins/webmcp`) — `packages/runtime/src/profiles.ts:561` logs the warning, `packages/kernel/src/kernel.ts` records the rejection. Test: `apps/cli/test/plugin-enable-warns-nothing.test.ts` |

**Finding 1 repro, at the decoder, no terminal involved.**

```sh
node -e 'import("/abs/apps/tui/src/input/raw.ts").then(m => {
  for (const sep of ["\r", "\r\n", "\n"])
    console.log(JSON.stringify(sep), JSON.stringify(m.makeRawDecoder().push("\u001b[200~a" + sep + "b\u001b[201~")[0].text))
})'
# "\r"   "a\rb"
# "\r\n" "a\nb"
# "\n"   "a\nb"
```

The composer drops the `\r` as a control character, so the six lines join. tmux `paste-buffer`, iTerm2's paste and most
bracketed-paste senders end lines with a bare CR.

**Finding 2 frame, 80×24 (`/problems`, no thread open).**

```
┌─ threads 0 ──────────┐┌─ new thread ─────────────────────────────────────────┐
│/┌─ Problems · 0 ───────────────────────────────────────────────────────────┐ │
│ │ / filter                                                                 │ │
│ │   nothing yet                                                            │ │
│ │                                                                          │ │
│ │                                                                          │ │
│ │  ! OperationFailed → check the id; `mao threads list --all` lists every… │ │
│ └──────────────────────────────────────────────────────────────────────────┘ │
└──────────────────────┘└──────────────────────────────────────────────────────┘
 local  ● idle  default  pair e5d9d8ec                                esc close
```

The same frame at 200×50 still ends in `archi…`: the overlay's box does not grow past ~88 columns, so an operation's own
advice — the recovery path — is never readable in full.

**Finding 4 frame, 80×24 (`/runs`, `p`).**

```
│ ┌─ Runs · 1 ───────────────────────────────────────────────────────────────┐ │
│ │ › ○ no runs recorded nothing has run here yet: a message in a thread st… │ │
│ │                                                                          │ │
│ │  ! nothing has run here yet: a message in a thread starts a turn, and t… │ │
│ └──────────────────────────────────────────────────────────────────────────┘ │
 local  ● idle  default  pair e5d9d8ec         esc close · ↑↓ move · ⏎ Timeline
```

The `!` line sits where `[⏎] Timeline  [p] Pause  [u] Resume  [x] Cancel twice  [esc] close` was a keystroke earlier.

## Medium

| #   | Step | What happened (verbatim, trimmed) | What a user expects | Severity | Status |
| --- | ---- | --------------------------------- | ------------------- | -------- | ------ |
| 6 | fresh home, `/budgets`, `/bestof`, `/tasks`, `/queue`, `/drops`, `/devices`, `/federation`, `/compute`; and `ctrl+p` + `budgets` | `commands 0` / `nothing matches`, then `unknown command /budgets: type / for the`; the palette has no `Open Budgets` row. `mao plugins enable budgets` makes it appear (`› /budgets  Budgets · budgets.status`) | a screen the same install declares opens, or says its plugin is off and gives the one command | high (each is one undocumented `mao plugins enable` away) | **open** — the P29 root still holds: `apps/tui/src/app/screens/index.ts:30` gates on `model.channel === 'local'` while the thin client runs `channel: 'remote'`, `place: 'local'`. New since P29: the S/V screens are all reachable, so the hole is now exactly the off-by-default plugins. Test: `apps/tui/test/screens-thin-client.test.ts` |
| 7 | 80×24, fresh boot and any screen | status line `enter send · ctrl+j newline · tab focus` — no `? keys` (it appears at 90 and 120); the notice is cut: `unknown command /budgets: type / for the` (the `esc` exit is gone); a screen's footer drops whole groups from its end (`esc close · ↑↓ move` on `/runs`, `⏎ Timeline` only at 90) | the key that opens help and a notice's own exit survive the narrowest supported width | medium | **open** (P29 #8) — `apps/tui/src/app/key-help.ts` + `view.ts` |
| 8 | a thread open, `tab` round the panes | the status line reads `esc composer` on the timeline focus **and** on the sidebar focus; the only difference is the focused pane's border colour (`38;2;124;156;255` vs `38;2;58;58;62`, from `capture-pane -e`) | the status line names the focused pane, or the pane shows a non-colour marker | medium (a `NO_COLOR`/`--color none` user cannot tell where the arrows will go) | **open** — `apps/tui/src/app/key-help.ts` (footer hints), `apps/tui/src/app/view.ts` (pane titles) |
| 9 | fresh home, every screen with a placeholder row | `Runs · 1`, `Awake · 1`, `Best of · 1`, `Holds · 1`, `Browsers · 1`, `Memory · 1`, `Drafts · 1`, `Triggers · enabled · 1`, `Harnesses · 0`, `Mail · 0`, `Problems · 0` — the count counts the row that says there is nothing (and `Harnesses · 0` counts nothing while listing nothing) | the count counts records | medium (six more screens than P29 #10, including three S/V ones) | **open** — `overlay.rows.length` in `apps/tui/src/app/view.ts` |
| 10 | fresh home, `/mail`, `/leftovers`, `/harnesses`, `/budgets` | `nothing yet`, and nothing else (`/mail` adds `[⏎] Read  [r] Answer`, which have nothing to act on) | the sentence names the command or key that fills it, as Skills, Devices, Tasks, Review and Decisions do | medium (P29 #11, now on S/V screens too) | **open** — `plugins/agent-mail/src/tui/mail.ts`, `plugins/leftovers/src/tui/leftovers.ts`, `plugins/ai-accounts/src/tui/harnesses.ts`, `plugins/budgets/src/tui/budgets.ts` |
| 11 | `mao tui --server nope` | `error: Unrecognized flag: --server in command mao tui` — while `mao threads list --server nope` understands it: `error: no server is named nope` | the command every other verb spells `--server <name>` (`mao servers add` made that name) also takes it | medium | **open** — `apps/cli/src` tui flags. Test: `apps/cli/test/tui-server-flag.test.ts` |

**Finding 7, the same frame at two widths (help page `a`).**

```
90×28                                    120×40 (identical columns, 24 empty rows)
… except: commands list (next row), screen  … except: commands list (next row), screen
… then the search or the command            … then the search or the command
… in the compose                            … in the compose
… sidebar: thread search; transcri          … sidebar: thread search; transcri
```

The overlay is 76 columns wide and full-height at every size, so its reason column is lost and its 24 empty rows cover
the panes for nothing.

## Low

| #   | Step | What happened (verbatim, trimmed) | What a user expects | Severity | Status |
| --- | ---- | --------------------------------- | ------------------- | -------- | ------ |
| 12 | type `/traces`, `Enter` | the list shows `commands 2` with `› /threads.access  Who may do what on a thread: …` first, and `Enter` opens an overlay titled `threads.access` with `input › {"thread":""}` | the name I typed runs, or nothing runs | low-high (P29 #5, unchanged) | **open** — `apps/tui/src/app/slash.ts`, `fuzzy.ts` |
| 13 | `/watchtower` at 80×24 | `DSH   never scanned · stale · 0 new com…`, ten harnesses, every detail cut at the same column | the row says enough at 80 to choose one | low (P29 #13) | **open** — `plugins/watchtower/src/tui/watchtower.ts` puts the long detail first |
| 14 | two plugin writes in a fresh home | `generation 3: +hello`, then `generation 3: -hello`, then `generation 3: +hello`, then `generation 3: +budgets` — the number never moves | the line orders two changes, or drops the number | low | **open** — the counter is per boot; the log line promises an order it cannot keep |
| 15 | transcript find, `/` with the timeline focused, then `offline` | `└/ offline  1/2` and both matches marked — by colour only (`capture-pane -e` shows the SGR change around each `offline`), the counter is the only other cue | a monochrome terminal still shows which row matched | low | **open, inferred**: the `NO_COLOR` cell was not driven (see Limits) |

## Checked and NOT a problem

- **`/starters` earns its column.** On a bare project all three rows read `the project-wide fallback` (honest: `git init`
  only, no README, no TODO, no test script); after adding one `README.md` with a `TODO:` the same screen reads
  `› Finish the TODO in README.md   an open TODO`, `Explain this project   its README`, `Map the project   the
  project-wide fallback` — the reason varies, live, with no restart.
- **The §5 TUI re-checks pass where they are this build's**: `?` opens `keys · composer` (and `keys · Starters · this
  screen` on a screen), the overlay paints its own rectangle (the `─┘ ─┐` marks at columns 79–80 are the pane borders
  *outside* the rectangle, measured column by column), `esc` puts the screen back where it stood (`be9a5005`), and
  `capture-pane` never shows a pane's text through the overlay.
- **`/skills` is fixed** (`37994aab`): on this host `mao skills importable` returns the list (`hyperframes`, `media-use`,
  `docs`, …) with per-row reasons (`it holds more than 64 files; import it with mode link instead`) instead of the whole
  scan failing; the screen lists the same rows.
- **§5 CLI re-checks pass**: install untrusted (`installed hello 1.0.0 (sha256-cf13eff26b53…)`, `generation 3: +hello`),
  install `--grant trusted`, `disable`→`enable`→`info` (`● Hello (hello) 1.0.0`, `status enabled`, `hello.greet`
  answers), `mao --help` in an empty directory lists `approve`, `doctor` and `profiles` (inside the group line
  `pair participants plan plans portals presence presets processes profiles`), `mao doctor` exits 1,
  `mao setup </dev/null` exits 1.
- **The offline answer is a recovery path, not a dead end**: `No model account is set up yet, so this is the offline
  fallback answering. Run mao setup to adopt a login or add an API key, then \`mao models recommend\` to see what can
  answer, and ask again.` — wrapped correctly at 80, 90, 100 and 120 columns.
- **Live resize repaints**: 80 → 90 → 120 → 200 → 90 → 120 → 80 redrew the pane split, the overlay rectangle, the find
  bar and the status line with no stale cells. The find bar keeps its query across the resize.
- **The help overlay's paging works**: `?` opens `keys · composer`, `→` turns it into `keys · composer · keys by
  context`, `←` returns, and a second `←` on the first page is a no-op rather than a wrap into a page nobody expected.
- **`/holds` is the shape to copy** for a screen that needs a thread: `No thread open open one with mao threads list,
  then /holds says what …`.

## What worked (do not regress)

- `?` on a screen opens that screen's own page, `esc` returns to the screen at the same row (`be9a5005`), and `c`/`a`
  move between the here/context/all pages.
- The eight S/V screens all draw a title with its count, a footer listing exactly the keys its spec declares, and an
  empty row that names a command: `/browsers` → `\`mao web login\` prints a link…`, `/bestof` → `\`mao best-of start
  --task "…"\``, `/handoff` → `\`mao threads handoff <thread>\` makes one`, `/runs` → `nothing has run here yet: a
  message in a thread starts a turn…`.
- Two presses for the destructive keys (`Enable twice`, `Revoke twice`, `Cancel twice`, `Hand off twice`) — the footer
  says so and the second press is the one that acts.
- The find bar works: `/ offline  1/2`, `enter`/`↓` walk the matches, `esc` gives the reading place back.
- `mao plugins install` → `disable` → `enable` → `info` → `hello.greet` is a working round trip with the file, the
  generation and the config line printed each time.

## Limits

- **macOS, not Linux** (see the host note). `pty` line-discipline differences, `/tmp` tmpfs, Secret Service and the
  Linux tmux build are not covered by a single cell of this report.
- **No failed send was provoked.** With no model account the offline fallback answers instead of failing, and the only
  `mao.mjs serve` on this box belongs to another executor, so killing it to break the thin client's far end was not on
  offer. `apps/tui/src/app/update.ts:1636` (`your draft waits in the thread you typed it in…`) is therefore reported as
  unread, not as passing.
- **`NO_COLOR` was not driven** (finding 16 stays inferred), and neither was `--mouse`, `--hot`, or `mao tui --url`.
- **13 of the order's 22 screens do not exist on this base** (listed in Scope); nothing about them is claimed here.
- Nothing in `apps/tui/src/app/**` was edited: this order's `Own:` list is this file.

## The one thing I could not settle

Whether finding 1 is the TUI's or the terminal's to fix. The decoder accepts `\r\n` and `\n` and keeps a bare `\r`; tmux
`paste-buffer -p` is one sender that emits bare CR, but I did not attach a second sender (iTerm2, a browser clipboard, a
`\e[200~` written by hand) to the same pane. The check that would decide it: feed the same six lines through
`printf '\e[200~a\rb\e[201~'` to the running TUI and through iTerm2's paste, and compare — if both lose the line break,
the decoder owns it, and the shipped fix is one regex (`/[\r\n]+/gu` → `'\n'` once the `\r\n` case is normalised first).
