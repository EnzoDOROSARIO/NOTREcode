> Status (2026-11-27): **Landed with follow-ups**. A–G and I (recovery, setup, demo/quiet, doctor, docs, first-run card, shortcuts and Accounts): ntvntwrn, sulpuupy, lsutnqkq, vqyonsmx, svzrymvk, tozxqlpl, rvoruuny, rwtuotox, unyskmot, rnsszxmo; H candidate.

# Plan: onboarding — a 5-minute Quick Start, a first run that never dead-ends, docs that cannot rot

Planner: p-onboarding, 2026-11-26. Base `main@origin` = `2571eadc`. Executors: DeepSeek Flash, brief
`.agents/skills/plan-and-delegate/references/executor-brief.md`; workspace `node tooling/agent-workspace/main.ts <name>`.
Read AGENTS.md + PRINCIPLES.md. `node --run <script>` (args after `--`), never `pnpm run`. Default test timeout 2 s;
a test that boots `mao` sets its own with a `// reason`. Load average was 38–40 while planning: rerun a timeout alone.
User (2026-11-26): "Is all the how-to-use stuff properly documented? … quick start guide … perfect the onboarding."

## 1. Goal and measured evidence (scratch `MAOCODE_HOME=/tmp/mao-onb-home*`, project `/tmp/mao-onb-proj`, git init)

`M="node apps/cli/src/main.ts"` from the checkout (no global `mao`: the install task owns that). Top frictions:

1. **`mao setup --yes` breaks every light command.** After it, `$M status` → `error: GenerationRejected` + a hint
   "Fix each listed resolution error" that lists none; `$M profiles list` same. `doctor` says `ok config`. Bisect: drop
   `plugins.builtin.agent-runtimes.enabled` from `config.json` → `status` boots again. Real errors (printed with a
   temporary debug line, reverted): `agent.run`, `agents.list`, `agents.get`, `agent.steer`, `agent.interrupt`:
   "contributions target unknown operation", involved `agent-runtimes-claude-code`, `agent-runtimes-codex`.
   Cause: `agent-runtimes` (`apps/cli/src/profile.ts:380`, `requires: ['agent-loop','runs']`) loads from config while
   a light command's capability list (`apps/cli/src/runtime.ts:214-216`) leaves `agent-loop` out. Second cause: the
   CLI renders `GenerationRejected` through `describeTagged` (`apps/cli/src/errors.ts:63`), which drops the `errors` array.
2. **Fresh `mao` → first message → dead end.** REPL: `hello` → `[thread …]` created, then `error: AgentModelMissing
   (agent default)`, hint "set a model … in the agent-loop config" — never names `mao setup`; an empty thread is left.
   `$M -p hi` → same. `models list` meanwhile shows `ready offline/default`.
3. **"setup complete" while nothing can answer.** `setup --yes` → `setup complete`; then `chat new "What does this
   project do?"` → "No model account is set up yet, so this is the offline fallback answering. Run `mao setup` …".
   Loop: setup says done, the answer says run setup. (It had adopted 4 real logins: claude/codex authenticated.)
4. **Setup order buries the essentials.** Interactive `setup` asks, in order: session-archive sources, import 3
   sessions, adopt logins, profile, own profile, **then** the default model (`plugin-manager/src/manager.ts:995-999`:
   harness lead → every plugin's steps → harness tail). Web card (`apps/web/artifacts/first-view-desktop-light-01.png`)
   opens on "Pick a profile (optional)" with "Pick a default model" 3rd. Choosing "Import 3 sessions" printed nothing
   for ≥4 s (capture stopped there ⚠).
5. **`--model scripted/default` is advertised and fails.** `$M --help` flag text (`apps/cli/src/cli.ts:287`) suggests it;
   `$M -p hi --model scripted/default` → `ResolutionError: no implementation of models.invoke applies`. Scripted needs
   `MAOCODE_SCRIPTED_MODEL=<file>` (`apps/cli/README.md:482-486`); the real no-token path is `offline/default`.
6. **Web UI needs hand-written JSON.** `$M serve` on a fresh home → `server.tokens is empty … Add { "token":
   "secret:CLI_TOKEN", … } under server.tokens and export MAOCODE_SECRET_CLI_TOKEN`. No `mao open`/`mao ui`. (Owned by
   `.tmp/plans/serve-web.md`: login links; this plan only links to it.)
7. **No Quick Start, no concepts page.** Docs "Start" section = Principles + Golden rules (contributor rules);
   `docs/guide/what-you-can-do.md` has no install, no setup, no first turn. README "Use it" says "configure a model in
   ~/.maocode/config.json". `mao guide` has no `start`/`profiles`/`accounts` chapter.
8. **Turn output is noisy.** One offline answer printed 12 diagnostic lines (`[run queued]`, 8× `[run activity step:1:…]`,
   `[run completed]`, `run <id>: completed`) around one line of text (`apps/cli/src/turn-render.ts:22`).
9. **`mao doctor` is green with no usable model**: `ok accounts 0 account(s), every enabled one signed in`; no model
   check; `worst: warn` only from `lkg`.
10. **`mao --help` is a flat list of 60 subcommands**; `setup` is #22; nothing says "start here". Docs tests run no
    doc command: `docs:check` (CI, `.github/workflows/ci.yml:55`; 50.9 s here, exit 0: "4 reference files, 65 catalog
    pages, 161 pages render") checks staleness, catalog pages and links only.

Already good (keep): guided setup with resumable/skippable steps and `--json`; web empty views have one next action
(VISION 1.15 ✓); TUI footer `ctrl+k palette · ctrl+o model · ctrl+n new`; doctor hints; error hints everywhere;
`mao setup --web` profile builder. Gaps in VISION: 1.13 "calm first run" ○, 3.24 "shortcut sheet" ○.

## 2. Research → what we take (sources)

| # | Idea | Who | Ours |
|---|---|---|---|
| 1 | Login prompted on first use, inside the tool; no config file | [Claude Code quickstart](https://code.claude.com/docs/en/quickstart), [Codex CLI](https://learn.chatgpt.com/docs/codex/cli) | First REPL message with no model runs setup's 3 essentials inline (chunk C) |
| 2 | Free models before any provider; "connect for more" | opencode `DialogFreeModels` (`~/.references/opencode/packages/tui/src/component/dialog-model-free.tsx`), [providers](https://opencode.ai/docs/cli/providers/) | `offline/default` answers a fresh install instead of `AgentModelMissing` (Q1) |
| 3 | Command palette taught before any content | [Linear teardown](https://supademo.com/user-flow-examples/linear) | Onboarding card's last row "Press ⌘K: every action is here" (chunk F) |
| 4 | Checklist that teaches by doing, optional steps never gate | Linear (same) | Essentials first, extras folded under "More (optional)" (B, F) |
| 5 | `/init` writes the project memory file | [Claude Code first day](https://support.claude.com/en/articles/14552382-your-first-day-in-claude-code), opencode, Codex | Quick Start step 3 prompt "What does this project do?" → later `/init` CANDIDATE (Q5) |
| 6 | "X in 5 minutes": install → provider → session → prompt → extension → next | [goose quickstart](https://github.com/block/goose) (`~/.references/goose/documentation/docs/quickstart.md`), [Warp quickstart](https://docs.warp.dev/quickstart/) | `docs/start/quick-start.md` (E1) |
| 7 | Tutorials / how-to / reference / explanation kept apart | [Diátaxis](https://diataxis.fr/) | Start = Quick Start + Concepts; Guides; Reference (generated) (E1) |
| 8 | Runnable examples, first success fast, docs as product | [Stripe docs teardown](https://writechoice.io/blog/best-api-documentation-stripe-teardown), [Vercel: first deploy without an account](https://vercel.com/docs/getting-started-with-vercel) | Quick Start commands executed in CI on a scratch home, no tokens (E2) |
| 9 | Rotating one-line tips, keymap-aware | Codex `tui/src/tooltips.rs` + `assets/tooltips.txt` | REPL/TUI start line: one tip from `mao guide` chapters (H, CANDIDATE) |
| 10 | Welcome page with 3 quick actions, import from the tool you came from | [Zed getting started](https://zed.dev/docs/getting-started), [Cursor VS Code import](https://devtoolsreview.com/tutorials/setup-cursor-vscode/), [Raycast manual](https://manual.raycast.com/) | We already import CLI logins + past sessions: lead with them; `?` shortcut sheet (G) |

Harness first runs compared: Claude Code (theme → login → trust folder → tips; `/init`), Codex (sign in with ChatGPT,
trust dir, tooltips), opencode (`/connect` or `opencode auth login`, free models), Aider (env API key, run in a git repo:
[NxCode](https://www.nxcode.io/resources/news/aider-complete-tutorial-guide-install-setup-2026)), Goose (`goose
configure` wizard), t3code (per-provider welcome dialog, `ChatGptWelcomeCoordinator.tsx`). None can adopt several
existing subscriptions at once — our `accounts detect/adopt` is the differentiator; lead with it.

## 3. Target experience

**`mao` with no account and no setup** (REPL, TUI, web): one line, then the composer.
`No model yet — Claude Code and Codex logins found. Use them? [Y/n]` (detect is read-only); `n` or none found →
`Answering with the offline demo; run mao setup to connect a model.` Never an error, never an empty thread.

**Profiles in one sentence each** (Concepts page + `mao guide profiles`): *minimal* is the defaults every installation
runs; *full* also turns on every first-party plugin that makes sense for one person (tracing, budgets, backlog, …);
*your own profile* (`alex`) is your saved settings, stacked `defaults → installation → profile → project → thread`, and
a project can carry each collaborator's as a shared base under their home copy (`plugins/config/README.md:56-82`).

**Quick Start (≤5 min), `docs/start/quick-start.md`:** 1 Install (the install task's one-liner; fallback from a
checkout). 2 `mao setup` (trust → adopt your Claude Code/Codex login or add a key → default model → approvals).
3 First turn: `mao` → "What does this project do?" (or `mao -p`). 4 Web UI: link to serve-web's `mao serve` login link
(until it lands: the `server.tokens` steps verbatim). 5 Invite someone: `mao pair` (phone) / `mao assist` (help a
machine) ⚠ unverified here. 6 Next: Concepts, What you can do, Plugin catalog, Build your profile.

**Concepts in 10 minutes, `docs/start/concepts.md`:** operation (one behavior, every channel), plugin, thread, run
(durable, approvals), agent vs model vs account (subscription through the official CLI, never tokens), workspace (JJ
per thread), profile (3 sentences above), project trust, installation/home, server & peers. Each ≤5 lines + one command.

## 4. Chunks (disjoint files; X = executor)

Do NOT touch (other session / other tasks): `apps/web/src/web/{main,errors,thread-panel}.ts`,
`apps/web/src/web/views/thread-view.ts`, `apps/web/src/dev.ts`, `plugins/webmcp/src/driver.ts`,
`plans/28-goals-queue-todos.md`, `.agents/skills/real-model-ui-qa`, `apps/web/test/dev-session.ts`; serve-web's files
(`plugins/web-app/**`, `packages/runtime/src/{server,profiles,builtins}.ts`, `apps/cli/src/commands/serve.ts`,
`apps/web/src/web/{entry.ts,viewer.ts,login/**}`, `views/thread-list*.ts`); install scripts (install task). Lead-owned:
`README.md`, `VISION.md`, `plans/**`, `docs/reference/**` (regenerate with `node --run docs:build`, never hand-edit).
No new operation is added; the one contract change (B2: an output field) keeps every existing field.

### A — light commands survive `agent-runtimes`; `GenerationRejected` lists its errors (X1)
Files: `apps/cli/src/errors.ts`, `apps/cli/src/profile.ts`, `apps/cli/test/generation-rejected.test.ts` (new).
1. Test first (`it.live`, scratch home from `apps/cli/test/harness.ts`, timeout 20 s `// boots the CLI twice`): write
   `{"plugins":{"builtin":{"agent-runtimes":{"enabled":true}}}}` to `<home>/config.json`; run `status`; assert exit 0
   and stdout starts `maocode local`. Before the fix: `GenerationRejected`. Second case: `mao chat new hi` on the same
   home still boots (exit 0 or a model error, never `GenerationRejected`).
2. Fix in `profile.ts` where `cliRuntimeLayer` builds the enabled built-in list: an entry whose
   `manifest.requires.plugins` names a capability absent from this command's capability set is not loaded (treated
   as its placeholder). Do not add `agent-loop` to light commands (boot budget, plans/03).
3. Test first: `cliErrors.renderError` (or the exported renderer) on a `GenerationRejected` with two
   `ResolutionError`s → message lists `agent.run: contributions target unknown operation agent.run` lines and keeps
   the first error's hint. Fix `messageOf`/`renderWireError` in `errors.ts`: a `GenerationRejected` renders each
   `errors[i]` as `<operationId>: <message>` (max 5, then `… and N more`), hint = first error's hint.
Done: `pnpm exec vitest run apps/cli/test/generation-rejected.test.ts apps/cli/test/doctor.test.ts` green.

### B — setup asks the essentials first and does not call itself complete without a model (X2)
Files: `plugins/plugin-manager/src/{onboarding.ts,manager.ts}`, `plugins/plugin-manager/test/manager.test.ts`,
`plugins/models/src/{models-plugin.ts,contracts.ts}`, `plugins/models/test/recommend.test.ts` (new or the existing
recommend test), `apps/cli/src/commands/setup.ts`, `apps/cli/test/setup.test.ts`.
1. B1 order. In `manager.ts` `onboarding` (L992): after evaluation, stable-sort by an exported
   `essentialOrder = ['harness/trust','ai-accounts/adopt-logins','ai-accounts/agent-runtimes','harness/model-source',
   'harness/default-model','harness/subscription-agent','harness/approvals','harness/first-thread']`; listed keys first
   in that order, the rest after in their current order. Update the expectation at `manager.test.ts:361-372` first
   (fails before), add one case with `ai-accounts` + `sessions` enabled asserting `adopt-logins` precedes
   `session-sources`.
2. B2 usable. `models.recommend` output gains `usable: boolean` = `!fallback || agents.length > 0` (field add,
   `contracts.ts`; compute in `recommend`, L60). Test: no accounts → `usable:false`; a scripted/real model → `true`.
3. B3 new required step in `onboarding.ts` `harnessTail` before `default-model`: `{ id:'model-source', title:'Connect
   a model', hint:'Adopt a Claude Code or Codex login (mao accounts adopt) or add an API key; until then the offline
   demo answers.', check:{operation:'models.recommend', path:'usable', anyOf:[true]}, action:{operation:'accounts.adopt',
   input:{}, label:'Adopt logins'}, command:'mao accounts adopt', unattended:'leave' }` (not optional). Test:
   fresh runtime → `complete:false` with `model-source` `todo`.
4. `setup.ts`: when incomplete only because of `model-source`, the last line reads `setup almost done: connect a
   model (mao accounts adopt, or mao setup on a terminal); the offline demo answers until then`. Recording
   `apps/cli/artifacts/setup-*.txt` refreshed with `MAOCODE_SCREENSHOTS=1` if one exists (check `ls`).
Done: `pnpm exec vitest run plugins/plugin-manager/test/manager.test.ts plugins/models/test apps/cli/test/setup.test.ts`.

### C — the first turn never dead-ends; quieter turns (X3)
Files: `plugins/agent-loop/src/settings.ts`, `plugins/agent-loop/test/settings.test.ts` (or the file testing
`AgentModelMissing`), `apps/cli/src/cli.ts`, `apps/cli/src/turn-render.ts`, `apps/cli/src/commands/repl.ts`,
`apps/cli/test/turn-render.test.ts` (new), `apps/cli/test/repl.test.ts`.
1. `settings.ts:182` hint → `No model is set up yet. Run mao setup (adopts your Claude Code or Codex login, or adds an
   API key), or try it without one: --model offline/default.` Test asserts the hint contains `mao setup`.
2. `cli.ts:287` flag text: `e.g. anthropic/claude-sonnet-4-5, or offline/default to try without an account`.
3. `turn-render.ts`: `run_activity` and the `queued`/`running` run states print only when `--include-partial-messages`
   or stderr is not a TTY (recordings and CI stay byte-identical). Unit test with a fake TTY flag: 0 activity lines on
   TTY, unchanged otherwise. Failures (`failed`, compensation) always print.
4. `repl.ts:637` banner: when `onboarding.status` reports `model-source` todo (B3; until B lands: `models.recommend`
   `fallback:true` and no `agents`), add one line `No model yet: mao setup connects one; the offline demo answers
   meanwhile.` and send turns with `model: 'offline/default'` instead of failing. Test in `repl.test.ts` (line-mode
   Terminal): fresh home, `hello` → output contains `offline demo`, not `AgentModelMissing`.
Done: `pnpm exec vitest run apps/cli/test/turn-render.test.ts apps/cli/test/repl.test.ts plugins/agent-loop/test`
and `pnpm exec vitest run apps/cli/test/artifacts.test.ts apps/cli/test/render-parity.test.ts` unchanged (no rewrite).

### D — `mao doctor` warns without a usable model (X1, after A)
Files: `packages/runtime/src/doctor-plugin.ts` (accounts check near L223), `apps/cli/test/doctor.test.ts`.
1. Test first: fresh home → a `model` row `warn  model  nothing answers but the offline demo` with hint `→ mao setup
   (adopt a login) or mao accounts adopt`. Read `models.recommend` through the kernel; when `models` is not loaded the
   row is `ok model not loaded in this boot` (never a failure). With `MAOCODE_SCRIPTED_MODEL` set → `ok`.
Done: `pnpm exec vitest run apps/cli/test/doctor.test.ts`.

### E1 — Quick Start, Concepts, Start section (X4)
Files: `docs/start/quick-start.md` (new), `docs/start/concepts.md` (new), `docs/src/main.ts` (`start` array L47-71),
`apps/cli/src/commands/guide.ts` (`chapters`: add `start` = the Quick Start's 5 commands, `profiles` = §3 sentences).
1. Pages per §3, ≤120 lines each, every command copy-pasteable, each shell block preceded by `<!-- doc-run -->` or
   `<!-- doc-skip: <reason> -->` (install, `mao serve`, `mao pair` are skip with reason). Steps numbered, no taglines.
2. `main.ts`: routes `start/quick-start` (order 0), `start/concepts` (order 1); Principles → order 5, Golden rules →
   order 6 (contributor pages after user pages).
3. `guide.ts`: `mao guide start`, `mao guide profiles`; `mao guide` (overview) first line names `mao guide start`.
   Test in `apps/cli/test/guide.test.ts` (new if absent): `guide start` prints `mao setup`.
Done: `node --run docs:check` → `docs are current: … pages render` (count +2); `pnpm exec vitest run docs/test/reference.test.ts`.

### E2 — doc commands cannot rot (X4, after E1)
Files: `docs/src/command-mentions.ts` (new), `docs/src/main.ts` (one call next to `Catalog.validate`, L244),
`docs/test/command-mentions.test.ts` (new), `docs/test/quick-start.system.test.ts` (new),
`docs/start/quick-start.transcript.txt` (generated).
1. `command-mentions.ts`: from each page's markdown, collect `` `mao <a> <b>` `` inline code and `mao …` lines in
   shell blocks; first one/two words must be a command in the registry's command table (the same data `commands.md`
   is built from). Unknown → problem `/<page> mentions mao <x>, which is not a command (fix the page or the command)`.
   Unit test: fixture page with `mao setup` (ok) and `mao opne` (problem). Wire into the check failure list.
2. `quick-start.system.test.ts` (timeout 120 s `// boots mao per block`): parse `<!-- doc-run -->` blocks from
   `docs/start/quick-start.md`, run each line through the checkout CLI on one scratch home+project (no tokens, no
   network, `MAOCODE_OPEN=0`, stdin closed), replace ids/paths with the placeholders of
   `apps/cli/artifacts/README.md`, compare to `quick-start.transcript.txt`; `MAOCODE_SCREENSHOTS=1` rewrites it.
   Fails if a block exits ≠ 0. "Before": rename one command in a scratch copy → test red with the block named.
Done: `pnpm exec vitest run docs/test/command-mentions.test.ts docs/test/quick-start.system.test.ts`, `node --run docs:check`.

### F — web first-run card as an Effect UI island (X5)
Files: `apps/web/src/web/views/onboarding-component.ts` (new, Effect UI), `apps/web/src/web/views/onboarding-body.ts`
(mount via `islandMount` like `views/usage-body.ts:10`), `apps/web/test/onboarding.effect.test.ts` (new),
`apps/web/test/first-view.system.test.ts` (assertions + screenshots).
1. Same data (`onboarding.status`, `onboarding.skip`, step actions) and same Foldkit OutMessages as today.
2. Behavior (VISION 1.13): only the first `todo` essential step is expanded; done steps fold into one line
   `✓ 4 done` (expandable); optional non-essential steps under a collapsed `More (optional)`; one prompt at a time;
   last row `⌘K / Ctrl+K opens every action` (static text, platform-aware). 44 px targets; fits 390 px with the
   composer visible.
3. `onboarding.effect.test.ts`: renders a fixed report → 1 expanded step, folded count, `More (optional)` collapsed,
   ⌘K row; skip emits `onboarding.skip`. `first-view.system.test.ts` at 1280 and 390: composer `getBoundingClientRect`
   bottom ≤ viewport height; screenshots `first-view-{desktop,phone}-*` with `MAOCODE_SCREENSHOTS=1`.
Done: `pnpm exec vitest run apps/web/test/onboarding.effect.test.ts apps/web/test/first-view.system.test.ts apps/web/test/empty-states.scene.test.ts`.

### G — `?` keyboard shortcut sheet (X5, after F; lead wires the key)
Files: `apps/web/src/web/views/shortcuts-component.ts` (new, Effect UI), `apps/web/src/web/views/shortcuts.ts` (new:
the list as data — Mod+K palette, Escape, composer Enter/Shift+Enter, panel keys found by `grep -n "keys: '"` in
`main.ts`, read-only), `apps/web/test/shortcuts.effect.test.ts` (new). Sheet: grouped table, searchable, Esc closes,
390 px single column. Lead adds the `?` binding and a palette row in `main.ts`/`shell-actions.ts` after the other
session lands (VISION 3.24 → ◐ until then).

### H — TUI parity (CANDIDATE, X3 after C, only if Q4 = yes)
`apps/tui/src/app/{view,update}.ts`: new-thread pane shows the same one-line "No model yet …" notice; `?` overlay
listing the footer keys. Test in `apps/tui/test` with the existing renderer harness; artifact `apps/tui/artifacts/first-run.txt`.

### I — Accounts in the web UI: Settings › Accounts + the first-run step (lead request 2026-11-26)
User: connecting AI accounts is part of onboarding in the web UI too, not only `mao accounts detect/adopt/add/login`.
Measured on main@origin: the web UI calls **no** `accounts.*` operation (`apps/web/src/web/**` has no use of them); every
operation it needs exists in `plugins/ai-accounts/src/contracts.ts`: `accounts.detect` (dirs only, no token read),
`accounts.adopt {kinds?}`, `accounts.add {kind}` (creates the 0700 profile dir, `accounts.ts:131-136`),
`accounts.login {account, mode:'instructions'}` → `LoginInstructions.shell` (one copyable line), `accounts.status`,
`accounts.quota`, `accounts.list` (stored auth + quota, no CLI run). No new operation, no exposure change: the island
calls the existing ones; they are already `@ui`-reachable like Settings › Plugins (verify in I3 test; if one is not,
stop and report: an exposure change is its own lead commit, rule 2). Found today: `CODEX_HOME=<dir> codex login` fails
when the account was never added (dir missing), so the UI **always adds first, then shows the login line**.
1. I1 (X6) `plugins/ai-accounts/src/accounts.ts` `login`: for an account whose `profileDir` is under the profiles
   root and missing, call `makePrivateDirectory` before building instructions; an adopted external dir that is missing
   → `InvalidAccount` with hint `the CLI profile <dir> is gone: accounts.remove <id>, then accounts.adopt or accounts.add`.
   Test first in `plugins/ai-accounts/test/accounts.test.ts`: add `codex`, delete its dir, `accounts.login` → dir exists,
   mode 0700, `shell` starts `CODEX_HOME=`. Before: dir absent after the call.
2. I2 (X6) `apps/web/src/web/views/accounts-component.ts` (new, Effect UI) + `accounts-body.ts` (new, `islandMount`
   like `usage-body.ts:10`). One list, one row per kind (claude, codex, opencode, copilot; order of `detect.ts:38`):
   1. Detected, not adopted → `Use this login` (`accounts.adopt {kinds:[kind]}`); a header `Use all N` when N > 1.
   2. Account row → state chip from `accounts.list` (`signed in` / `signed out` / `unchecked`) + quota bars from the
      stored `quota` (percent used, reset time); `Check again` = `accounts.status` then `accounts.quota`.
   3. Signed out or new → the `LoginInstructions.shell` line in a code box with `Copy` and `Check again`, plus
      `instructions` text. The browser never runs the CLI (no `interactive` mode from the web).
   4. Not detected → `Add <kind>` = `accounts.add {kind}` → then `accounts.login {mode:'instructions'}` → step 3.
   5. API keys: `Add an API key` → provider + secret alias form → `accounts.add {kind:'api', provider, secret}`;
      shows `export MAOCODE_SECRET_<ALIAS>=…` as text, never asks for the key value (credentials stay env refs).
   6. Every error shows its `hint`; empty state (nothing detected, nothing added) has one action: `Add an account`.
   44 px targets, 390 px single column, keyboard-only (Tab order: row action → Copy → Check again).
3. I3 tests: `apps/web/test/accounts.effect.test.ts` (fixed `detect`/`list` data → rows, adopt emits
   `accounts.adopt`, add→login order asserted, Copy writes the exact `shell`); `apps/web/test/accounts.system.test.ts`
   (Chromium 1280 + 390, scratch `HOME` with a `.codex` dir, `ai-accounts` `clis` override → `plugins/ai-accounts/test/
   fixtures/fake-cli.mjs`): adopt codex → row `signed in`; add claude → login line visible, `Check again` flips state
   after the fake CLI reports signed in. Screenshots `accounts-{desktop,phone}-*` with `MAOCODE_SCREENSHOTS=1`.
4. I4 (X5 inside F) the onboarding card's `ai-accounts/adopt-logins` and `harness/model-source` steps render the same
   accounts island inline (import `accounts-body.ts`) instead of a bare button; the step is done when B2 `usable` is true.
5. Lead: add the `Accounts` row to `settingsSections` (`main.ts:1096-1117`, after the other session lands) and a palette
   action `Connect an AI account`. Another agent fixes "a profile's declared `accounts` block is ignored": I does not touch
   `plugins/config/**` or the runtime's config layering; if that fix lands in `ai-accounts/src/store.ts`, the lead
   integrates I1's `accounts.ts` hunk by hand.
Done: `pnpm exec vitest run plugins/ai-accounts/test/accounts.test.ts apps/web/test/accounts.effect.test.ts apps/web/test/accounts.system.test.ts`.
Later (not this wave): Mistral Vibe as an `AccountKind` (driver: detect dir, status, login argv) — needs its CLI's
status command verified first.

## 5. Done criteria (each chunk its own list above; lead after landing all)

1. Scratch replay, the §1 commands: `status` exits 0 after `setup --yes`; fresh REPL `hello` answers via offline demo;
   `setup --yes` without an account ends `setup almost done`; `doctor` shows `warn model`.
2. `node --run docs:check` exit 0 with the two new pages; `node --run docs:build` regenerates `docs/reference/*`
   (B2 changes `operations.md`): commit it in the lead's integration commit.
3. `node --run typecheck`, `node --run lint`, `pnpm exec oxfmt --check <files>`, `pnpm exec vitest related <files> --run`.
4. Lead: README "Use it" → 3 lines + link to Quick Start; VISION 1.13 ✓ (after F), 3.24 ◐; plans/17 rows for ⚠ items.
5. Web: fresh scratch home with a `.codex` dir → first view shows the Codex row with `Use this login`; after it,
   Settings › Accounts (once wired) shows `signed in` + quota; the Quick Start's step 2 names the web path too.

## 6. Traps

1. A bare `mao` under a pipe prints help, on a TTY opens the REPL: tests use the line-mode Terminal from
   `apps/cli/test/harness.ts`, never a pty.
2. `ai-accounts` detect reads the real `~/.claude`, `~/.codex` even with a scratch `MAOCODE_HOME`: tests must set
   `HOME` (or the detect roots) to a scratch dir, or they adopt the developer's logins.
3. `onboarding.status` steps depend on which capabilities a boot loads (`manager.test.ts:365` comment): assert
   `unavailable` where the bare runtime lacks `config`/`models`.
4. `[run activity …]` lines live in ~10 recorded artifacts: C3 must not change non-TTY output.
5. docs:check takes ~50 s under load; run it once per chunk, not in a loop.

## 7. Questions for the user

1. Q1: fresh install with no model — answer with the offline demo automatically (opencode-style), or ask first?
   Plan default: answer + one-line hint.
2. Q2: `mao setup --yes` adopts every detected login and sets `claude-code` as default agent (spends a subscription
   unasked). Keep, or make `--yes` leave subscription choices to a prompt? Plan default: unchanged.
3. Q3: a `mao demo` scripted tour (read README, ask approval, show a diff) shipped with the CLI — worth it?
4. Q4: TUI parity (H) now or later? 5. Q5: add `/init` (write AGENTS.md from the project) as onboarding step? CANDIDATE.
6. Q6: web `Use all N` adopts every detected login in one click (like `setup --yes`): keep, or per-kind only?

## Lead decisions 2026-11-26 14:45

1. Q1: a fresh install answers with the offline demo plus a one-line hint (opencode-style); never an error.
2. Q2: `setup --yes` keeps adopting every detected login and setting the default agent (the user wants it usable).
3. Q3: `mao demo` scripted tour is CANDIDATE, after chunks A–F.
4. Q4: TUI parity (H) later.
5. Q5: `/init` (write AGENTS.md from the project) becomes an optional onboarding step: CANDIDATE → do it after E.
6. Q6: keep `Use all N` in the web UI.
7. Chunk A overlaps x-accounts-fixes item 1 (agent-runtimes needs agent-loop; GenerationRejected shows its cause): take A from that agent's landed commit, do not redo it.

## Decision 2026-11-30: the first-run card belongs to the machine, not to the transport (DECIDED)

`quality-k-setup.md` #2 left this open: the card was gated on `served === false`, and every browser visit comes from
`mao serve`, so the checklist was unreachable on the one page the installer tells a first-time user to open. The remote
session's rule (QA remote #6) is that a visitor on another machine must not be handed the host's own shell work, so the
gate narrows instead of dropping:

1. **The signal is the served page's origin.** `entry.ts` sets `viewer.remote` from `EmptyActions.remoteView({ served,
   hostname })`: served, and the hostname is not this machine's loopback (`127.0.0.1`, `localhost`, `::1`, `*.localhost`).
   The boot meta (`maocode-served`) still decides `served` alone; no new boot tag, no server change.
2. **`mao serve` on 127.0.0.1 draws the card and the starter tasks.** The link it prints names loopback, and the
   installation the page reads *is* the one the person is setting up.
3. **A remote bind keeps one line:** `Finish setup on the host: mao setup`, on the empty thread page, drawn only while
   the checklist reports something left to finish (`onboarding.visible`) — a finished or dismissed installation says
   nothing. Starters stay hidden there, since they are what the card hands over to.
4. Proof: `apps/web/test/onboarding-served-gate.test.ts` (the gate as data, the loopback truth table, and the scene that
   draws the card on this machine and the sentence on a remote one), plus the narrowed assertions in
   `apps/web/test/empty-states-shell.test.ts`.
