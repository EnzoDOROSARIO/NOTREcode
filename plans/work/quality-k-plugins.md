# QA report — plugin management, Linux (K21 `gk21-quality-plugins`)

2026-11-29. Surface: **plugin management across all three channels** — install from a folder, a git repository and a
local npm tarball; enable, disable, configure, revert and remove from the CLI, web (Settings › Plugins) and the TUI
(`/plugins`); and whether each path says what changed (golden rule 4). Host: this Linux box (WSL2, x86_64, 16 cores).
Build under test: this branch's `main@origin` `13f2579a6`, `node apps/cli/build.ts --no-binaries`.

Scratch state: `MAOCODE_HOME=$HOME/qa-k21/home`, `HOME=$HOME/qa-k21/fakehome` (empty, so no signed-in CLI on this machine
is adopted), project `$HOME/qa-k21/proj`. `mao serve` on **127.0.0.1:7396** — never 7340. Isolation proof: `~/.maocode`
was listed before and after (only `artifacts` and `cache`, unchanged) and no `mao.mjs serve` for it ever ran; the only
processes started are the two `mao serve` boots named here, the tmux session and their PIDs, all stopped.

Sources, all local (the order's trap: no registry): `docs/guide/hello-plugin` copied to `$HOME/qa-k21/sources/hello-plugin`,
the same tree as a git repository (`hello-git`, commit `7bfa7b8f`), and `npm pack` of the copy
(`maocode-plugin-hello-1.0.0.tgz`). Driven by hand in a PTY-less shell (exit codes read out loud), by Playwright 1.65.1
Chromium at 1280×900 and 390×844 collecting console errors/warnings, page errors, failed requests and responses ≥ 400,
and in tmux 100×30 with `capture-pane`.

## Blockers / Major

| #   | Step                                                                   | What happened (verbatim, trimmed)                                                                                                                                                                                                                                                                                            | What a user expects                                                                       | Severity | Status |
| --- | ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | -------- | ------ |
| 1   | Web, Settings › Plugins → `Install`, source `nowhere/at/all`, press `Install` | Nothing changes beside the form. The sentence lands at the end of the section, below 89 plugin rows and the whole `Packs` list, as `PluginOperationFailed: nowhere/at/all is neither a directory, a git URL nor an npm package — Pass a local directory, …` (`#plugin-error`, 2000+ px below the button)                        | The sentence that explains the refusal, next to the field I just typed into, in a person's words | high     | fixed — `fccc8ff9b` |
| 2   | `mao plugins list greeter` on a plugin whose file stopped loading       | `✕ greeter  installed 1.0.0  Greets people …` / `greeter is enabled but not serving` / `0 of 1 enabled; \`mao plugins info <id>\` for details` — while `mao plugins info greeter` reads `installation config: enabled true`                                                                                                  | A count that counts the config it is summing up; the row already says the plugin is enabled | high     | fixed — `6d47be40c` |
| 3   | `mao plugins install /home/emi/qa-k21/sources/hello-plugin` on a loaded host, then `mao plugins info hello` | `WARN (#6): plugin files were not loaded: setup failed for installed-hello/hello.plugin.ts; plugin hello failed to set up and was excluded: Cause([Fail(IsolatedPluginFault: isolated plugin hello: its setup did not answer within 15 seconds. Make hello's setup return sooner.)])`, and `mao plugins history` keeps `#3 rejected — setup failed …` — the next command served it (`status enabled`)                                                     | A fresh install that works, or a message that names a cold start and offers the retry that fixes it | high     | open — finding 3 below |
| 4   | TUI, palette → `Open Plugins`                                          | Header `┌─ Plugins · enabled · 89 ─┐` while five rows are `○` (tracing, budgets, advisor, relay, carrier-lan, carrier-iroh, backlog …); footer `[i] Info  [e] Enable twice  [x] Disable twice  [esc] close`                                                                                                                     | A header count that means what it says, and key hints a person can read                    | medium   | open — `e11` holds the file |

## Minor

| #   | Step                                                          | What happened (verbatim, trimmed)                                                                                                                     | What a user expects                                                          | Severity | Status |
| --- | ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | -------- | ------ |
| 5   | any `mao` command while an installed plugin file is broken    | `[22:36:25.550] WARN (#6): plugin files were not loaded: installed-hello/hello.plugin.ts: broken on purpose. Fix the plugin file, or inspect plugins.history and use plugins.revert.` on stderr before the command's own output — `plugins list` then says the same thing twice in the row below | One sentence, in the command's output, not a log line above it               | low      | open   |
| 6   | `mao plugins history` after four broken-file commands         | `#6 rejected — …` then `#7 rejected — …`: every boot that fails to load writes a new rejected row for the same unchanged file                          | One row per version, not one per boot                                        | low      | open   |
| 7   | `mao plugins forget`                                          | `forgot 5 rejected plugin version(s); 4 version(s) left` while `plugins history` listed three rejects                                                 | A count that matches the list                                                | low      | open   |
| 8   | Web, Settings › Plugins, 390 px                               | The connection state is hidden at phone width (a `<span class="…">connected</span>` that never becomes visible): the phone header never says whether the page is connected | The phone says what the desktop says                                         | low      | open   |
| 9   | Web, Settings › Plugins: `Packs`, `What's new`                | `Packs` exists only as a heading near the bottom of the section (two `Preview` rows, no `Packs` entry in the section list); `What's new` is not on the page at all, though `mao plugins whats-new` and the `ui/whats-new` island ship | One entry point per surface the CLI has                                      | low      | open — K1's surfaces |
| 10  | TUI `/plugins` with 89 rows                                   | No filter, no sort: the only keys are `i`, `e`, `x`, `esc`, so reaching `hello` means scrolling 89 rows                                               | A search, like the thread list has                                           | low      | open — `e11` |

## Checked and NOT a problem

- **All three sources install.** Folder: `installed hello 1.0.0 (sha256-cf13eff2…) · plugins/hello/hello.plugin.ts:
  written · config.json: plugins.installed.hello.enabled = true · generation 3: +hello`. Git:
  `git+file://…/hello-git`, and `plugins info` shows `integrity sha256-cf13… @ 7bfa7b8fe385c6d1523a012619c472bc6b685b19`.
  Local tarball: `npm:/…/maocode-plugin-hello-1.0.0.tgz`, `npm pack` picking the directory up offline, no registry.
- **Every CLI change says what changed**: `disabled hello` / `config.json: plugins.installed.hello.enabled = false` /
  `generation 3: -hello`; `configured hello` / `config = {"greeting":"Howdy"}` / `generation 3 (no plugin changed)`;
  `removed hello` / `plugins.lock.json: hello removed` / `plugins/hello: deleted` / `config.json:
  plugins.installed.hello removed`.
- **Config validation is a real Schema check with a hint**: `{"greeting":""}` → `error: the config of hello is invalid:
  greeting: Expected a value with a length of at least 1` + `hint: mao plugins info hello shows the config Schema; fix
  the reported keys and try again.` (exit 1); an excess key reads `nope: Expected no excess property`.
- **Revert is honest about the disk**: `plugins revert 5` refuses with `RevertUnavailable (id 5, reason
  installed-hello/hello.plugin.ts of version 5 is not loaded in this process and differs on disk; pass restoreFiles:
  true to write it back to disk)`; `plugins revert 5 --restore-files` → `reverted to version 5 (now version 5,
  generation 3): hello`, and `mao hello greet ada` served `Howdy ada` again.
- **Remove is guarded**: `plugins remove hello` → `error: removing hello needs a confirmation` + `Re-run mao plugins
  remove hello --yes.` (exit 1).
- **`plugins update` says a no-op is one**: `hello: up to date`.
- **The web install writes and reports exactly what the CLI does**: `Installed hello 1.0.0 · home/plugins.lock.json:
  hello: sha256-cf13… · hello/hello.plugin.ts: written · home/config.json: plugins.installed.hello.enabled = true ·
  generation 3 +hello` in `#plugin-notice` (`role=status`), and the form closes itself.
- **Web evidence streams are empty**: `{console: [], pageerror: [], requestfailed: [], bad: []}` on the Plugins tab at
  1280 and at 390, `scrollWidth == clientWidth == 390`.
- **Web per-plugin sheet**: `Status Off · Kind builtin · Version — · Source builtin · Exposes discovery.*` plus its
  config Schema with `Save` and `Reset to defaults`, and `Plugin file versions` below.
- **`plugins isolation` on this host**: `{"sandbox":"available","detail":"/usr/bin/unshare --user --map-root-user
  --net","refused":[],"ok":true}` — an untrusted install really does run isolated.
- **TUI**: `/plugins` is in the palette as `Open Plugins /plugins · plugins.list`; the screen paints
  `● threads builtin · 0.3.0 · 23 ops` … `○ tracing builtin · no version · 2 ops` with `[i] Info [e] … [x] …`.

## What worked (do not regress)

- The three-channel seam: one install writes `plugins.lock.json`, `plugins/<id>/`, `config.json` and a generation, and
  the CLI, the web island and the TUI all read the same rows.
- Deleting a plugin's file and running any command names the file, the reason and `plugins revert` — never a stack.
- A plugin that is `enabled` but not serving is reported as such in `plugins list`, `plugins info` and `plugins
  permissions` (with `to run it in-process: mao plugins enable hello --grant trusted`).

## Fixes landed

| Finding | Change id                  | Commit    | What changed                                                                                                                                                | Failing-first test                                                                                    |
| ------- | -------------------------- | --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| 1       | `gk21-quality-plugins`     | `fccc8ff9b` | `plugin-manager-component.ts`: `failureText` drops the error's wire tag (`PluginOperationFailed: …` reads as a sentence + hint), and `errorView` draws the failure inside the install form while it is open, at the top of the list otherwise | `apps/web/test/plugin-manager.effect.test.ts` — "a failed install shows why inside the form it was submitted from", "a failed call reads as its sentence and hint, without the error tag" |
| 2       | `gk21-quality-plugins`     | `6d47be40c` | `apps/cli/src/commands/plugins.ts` counts every plugin that is not `disabled` and adds `· N not serving`; the same expression in the web island's `#plugin-count` | `apps/cli/test/plugins-command-state.test.ts` — "a plugin configured on but not serving counts as enabled, and the summary names it (K21)" |

Red on unchanged code, for each: `expected '✕ greeter installed 1.0.0 …' to include '1 of 1 enabled'` (CLI),
`expected 'PluginOperationFailed: nowhere/at/all…' to equal 'nowhere/at/all…'` and the alert never inside
`#plugin-install` (web). Green after: `pnpm exec vitest run apps/cli/test/plugins-command-state.test.ts
apps/web/test/plugin-manager.effect.test.ts` → 24 passed. Re-driven on the rebuilt app: `mao plugins list` on a broken
plugin prints `59 of 89 enabled · 1 not serving`, `mao plugins list greeter` prints `1 of 1 enabled · 1 not serving`,
and the browser puts the install refusal at `top: 297` of a 900 px viewport, inside the form
(`shots/1280-27-install-error-in-form.png`).

Gates on this branch: `node --run typecheck` (affected set) · `node --run lint` · `node --run fmt:check` ·
`node --run regen -- --check` · `node --run features:check` · the two test files above.

## Limits — what this session did not fix, and why

1. **Finding 3** (the 15 s isolated-setup budget). The timeout covers the isolated child's whole cold start — spawn,
   TypeScript strip, import, `setup` — so on a box with a load average of 60–97 a plugin that installs fine is reported
   `failed` once and serves on the next command. Two things need a decision before a fix: whether a first-load timeout
   is retried once, and whether a failed first load should write a `rejected` history row at all. Both are
   `packages/runtime` / `plugins/plugin-manager` semantics, not this order's seam. Evidence: `plugins history` row `#3
   rejected — setup failed`, then `status enabled` on the next run; the message blames the plugin author
   (`Make hello's setup return sooner.`) for a slow host.
2. **Finding 4 and 10** are in `apps/tui/src/app/screens/plugins.ts`, which `e11` holds: reported, not touched.
3. **Finding 9** is K1's surface (`Packs`, `Discover`, `What's new` on the plugins page); this session read what is
   there and left it alone.
4. **Timings are not comparable on this box.** Load average 61–97 throughout: `mao status` took 16.2 / 20.1 / 21.0 s and
   `mao plugins list` 8.3 / 12.3 / 22.7 s. No claim about plugin boot cost is made from these numbers.
5. **Two of the four screenshot cells.** Light at 1280×900 and 390×844 was captured; the dark pair was not. Nothing on
   the pages carries colour-only meaning, but that is an inference, not a capture.
6. **A real phone was not used**: 390×844 is Chromium emulation. Software-keyboard overlap, IME and touch hit-testing
   are gaps. No interactive target was under 44 px on the Plugins pages except the sheet's 24 px back icon at 390
   (`x=293, y=146`).
7. **No registry**: `npm:` was exercised with a local tarball only. A real `npm view` / scoped-package path is untested.
8. Evidence images live in the machine-local scratch tree `$HOME/qa-k21/shots/` (`1280-03-plugins`, `390-03-plugins`,
   `1280-20-install-form`, `1280-23-install-done`, `1280-25-install-invalid`, `1280-27-install-error-in-form`); `Own`
   has no image path, so the frames are transcribed here.
