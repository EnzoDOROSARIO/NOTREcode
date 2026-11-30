# QA report — the setup app, macOS and phone (A30 `imp-a30-quality-setup`)

2026-11-30. Surface: the setup app (`mao setup --web`, `apps/setup`), driven at **1280×800** and **390×844**, light and
dark, twice (a home with no CLI login, a home with one), plus a keyboard-only pass and the one-liner's hand-off.
Build under test: this worktree, **`ga30-quality-setup` @ `64a7fcc7`** (ahead of `origin/main` `48f3f875`), built with
`node --run docs:build`, `node apps/setup/src/build.ts` and `node apps/cli/build.ts --no-binaries`.

**Host: macOS (Darwin 25.5.0, arm64), not the Linux box the order names.** No Linux host is reachable from this
worktree (`~/.ssh/config` has `m1-perso` and `m4-pro` only, neither is the CI `worker-a`), so the session ran where the
worktree lives. Nothing in findings 1–13 depends on the OS: the setup app is one bundled page served on loopback, and
every measurement below is from the browser, not from a platform API. The host is recorded here rather than papered
over.

Scratch state: `MAOCODE_HOME=$HOME/qa-a30/home-*`, `HOME=$HOME/qa-a30/fakehome-*` (one empty, one with an empty
`.claude`), project `$HOME/qa-a30/proj`, every server on `--port 0` (52117, 52188, 52207, 52239, 52360, 52402, 52433),
release prefix `$HOME/qa-a30/prefix`. Isolation: `~/.maocode` listed before and after (unchanged mtimes), never opened;
the two pre-existing `mao.mjs serve` PIDs (35801, 90022) were never touched; every server started here is recorded by
PID. The pasted key was a fake value from `MAOCODE_SECRET_QA`; it never appears in this report, and the scratch secret
stores were removed at the end (`mao secrets remove anthropic --yes` per home; the store was `file` there, because this
login keychain is locked, `secrets backends` → `writeTo: "file"`).

Driven by Playwright 1.65.1 chromium (one context, `setViewportSize` + `emulateMedia({colorScheme})` per cell, so the
bootstrap token is exchanged once and the four cells are comparable), collecting `console` errors/warnings, `pageerror`,
`requestfailed` and responses ≥ 400 on every state. The one-liner hand-off was driven with the published release
(`0.0.2`, `SHA256 ok`) installed into a scratch prefix.

## Blockers / Major

| #   | Step | What happened (verbatim, trimmed) | What a user expects | Severity | Status |
| --- | ---- | --------------------------------- | ------------------- | -------- | ------ |
| 1 | `--web` → `start` → Built-in plugins (main, 88 entries) | every switch row is one long description with its button: `What happened recently in this installation: runs, guard decisions, traces, …` `turn off` / `Ask a second model for a review or an opinion on a thread: …` `turn on`. The plugin's name is nowhere in the row (it exists only as `data-plugin`), and the filter matches on the id text (`browser` → `agent-browser, invites, web, web-app, webmcp`) that the list does not print | The row says which plugin the switch turns off | high | open — `apps/setup/src/wizard.ts:302` |
| 2 | picker → click a built-in's name (`#plugin-activity`) | nothing on screen changes. Measured: detail article top **6032 px** at 1280×800 and **12390 px** at 390×844, `scrollY` 0, `document.getElementById('plugin-activity') === null` — the fragment is a dead anchor and the article is painted after the 88-row panel (`scrollHeight` 14608). Focus stays on `BODY` | The detail page I just opened appears | high | open — `apps/setup/src/wizard.ts:render`, `apps/setup/src/main.ts` hashchange |
| 3 | walk to Done → Apply → Finish, then `mao setup --json` on the same `MAOCODE_HOME` | the page says `Applied. The config operation is the same one mao config import runs…` / `Next: run mao serve for the web UI, or mao chat in a terminal.` — while the CLI still owes three steps: `"id": "model-source" … "status": "todo" … "observed": {"operation": "models.recommend", "path": "usable", "value": false}`, `"id": "default-model" … "status": "todo" … "command": "mao config set agent-loop.defaultModel offline/default"`, `"id": "approvals" … "status": "todo"` | The last step says what is still owed, or the walk offers those steps | high | open — `apps/setup/src/wizard.ts:stepsOf/appliedPanel`, `apps/cli/src/commands/setup-bridge.ts` |
| 4 | key step → paste the key + alias, `store the key` | the key is stored (`mao secrets` on that home: `anthropic               set      MAOCODE_SECRET_ANTHROPIC`) and then used by nothing: the reviewed change is only `mao config set activity.enabled false`, and after Apply `models.recommend.usable` is still `false`. The flow's prose promises "lets you paste a key into the local secret store, and applies the exact change you review" | The key I pasted is the model the installation runs on | high | open — `apps/setup/src/wizard.ts:keyPanel/reviewPanel` |

## Minor

| #   | Step | What happened (verbatim, trimmed) | What a user expects | Severity | Status |
| --- | ---- | --------------------------------- | ------------------- | -------- | ------ |
| 5 | release `0.0.2` → `mao setup --web` (the command the installer prints) → `start` | `this build carries no catalog` / `run node --run docs:build, then rebuild the setup app`; `404 http://127.0.0.1:52402/catalog.json`; the picker reads `no built-in matches ` with an empty filter, `0` switches and `0` cards | A release user walks the page it shipped with | high | open — re-drive of K20 #3 (still reproduces); `.github/workflows/release-cli.yml`, `apps/setup/src/wizard.ts:200` |
| 6 | the command from #5 | `node --run docs:build` → `[ERROR] [starlight-links-validator] Links validation failed` … `╭─ reference/operations.md` … `9720 \| http://127.0.0.1:7340` … `Found 1 invalid link in 1 file.` `EXIT=1` (the projection is written first, so the app builds anyway) | The one command the page names works | medium | open — the `webmcp.page` `origin` description (`plugins/webmcp/src/contracts.ts`) reaches `docs/…/reference/operations.md:9720` |
| 7 | review step, then applied step | the friendly list is followed by the bridge's raw envelope, hint included: `"hint": "Nothing was written. 1 change would apply: re-run with apply and confirm (\`mao config import <file> --apply --yes\`)."` — printed while the `apply` button sits below it; the applied panel nests `{"applied": {"applied": true, …`. `review the exact change` re-renders the same envelope | A person reads what changes, not a JSON envelope naming a file that was never written | medium | open — re-drive of K20 #8; `apps/setup/src/wizard.ts:420,437` |
| 8 | keyboard-only: 6 tabs to the first switch, `Space` | `aria-pressed` flips `true`→`false` as it should, and `document.activeElement` becomes `BODY`: the whole `#setup` host is replaced (`host.replaceChildren`, `paint.ts:45`), so the next Tab starts again at the top of an 88-row page. Only the filter input restores its caret (`main.ts` `input` listener) | After acting on a control, the next Tab continues from there | medium | open — `apps/setup/src/main.ts:dispatch/draw`, `apps/setup/src/paint.ts:45` |
| 9 | key step → `store the key` | no confirmation at all: `[data-tone]` is empty when the panel changes, because `SecretSaved` moves the step in the same action and the "stored …" notice only exists inside the key panel. The line `the key you stored: secret:anthropic` first appears on the review, one step later | The key was stored: say so where I pasted it | medium | open — `apps/setup/src/wizard.ts` `SecretSaved`/`afterKey` |
| 10 | keyboard-only: open one built-in, then go back | the "back to the plugins" link is **182 Tab presses** away (detail is the last child, after 88 switch rows and the folded `what each built-in is` list); with #2, a keyboard user cannot see or leave what they opened | Opening and leaving a detail page costs a handful of tabs | medium | open — `apps/setup/src/wizard.ts:render` (placement) |
| 11 | key step, on a machine whose login keychain is locked | the key lands in **a plain file**, and the page says neither where nor that it fell back: `secrets backends` → `"writeTo": "file"`, `{"id": "keychain", "state": "locked", "next": "Unlock the login keychain: \`security unlock-keychain …\`"}`, `{"id": "file", "location": "…/secrets/store.json (plain text, 0600)"}`. The bridge answers `{alias, reference, store}` and `SetupBridge.storedLine` (the line that would say `… in <store>`) is defined, unit-tested and **called by nothing** | Tell me my key is in a plain file, with the command that makes the keychain usable | medium | open — `apps/setup/src/wizard.ts:keyPanel`, `apps/setup/src/bridge-client.ts:105` |
| 12 | 390, welcome and picker | `summary` disclosures measure `h: 21` px (`what this installation sets now`, `what each built-in is`) | 44 px touch targets on a phone | low | open — `apps/setup/src/wizard.ts` `styles.note` on `summary` |
| 13 | welcome, fresh home | the first screen's only measurement is raw JSON: `what this installation sets now` → `{ "groups": [], "count": 0, "stale": [] }` | A sentence ("nothing is set yet") before the shape of a diff | low | open — `apps/setup/src/wizard.ts:196` |
| 14 | logins step on a home whose `.claude` is an empty directory | `These official CLIs are already signed in on this machine.` / `1 login is waiting to be adopted` — detection only checks that the directory exists, so a signed-out CLI reads as signed in; adopting then answers `Adopted as claude-default; check the sign-in with accounts.status.` | Copy that says what was checked (a profile directory exists) | low | open — `apps/setup/src/wizard.ts:loginsPanel` |
| 15 | `mao secrets remove anthropic --yes` on a home that never stored it (the recovery path a person reaches after the key step) | `error: nothing stores anthropic` / `hint: Run \`mao secrets list\` for every alias this installation knows…` — and `mao secrets list` answers `error: Unknown subcommand "list" for "mao secrets"` / `hint: Run \`mao secrets --help\` …` | A hint names a command that runs | low | open — `plugins/secret-stores/src/plugin.ts:295` |

If the list has to shrink, drop 12–15: they are polish. 1–4 are the ones that make the walk answer the wrong question,
and 5–6 are one chain (the release page names a command that fails).

## Checked and NOT a problem

- **The whole walk, end to end, twice**: welcome → picker (88 built-ins, filter, `turn every built-in on`, `back to the
  defaults`, one switch both ways) → key → review (`mao config set activity.enabled false`) → apply → finish. Four
  evidence streams empty on every state: `console []`, `pageerror []`, `requestfailed []`, `bad []` (no 4xx/5xx) on the
  checkout build.
- **The apply really writes** what the review lists: `$MAOCODE_HOME/config.json` afterwards is
  `{"plugins":{"builtin":{"activity":{"enabled":false}}}}`, and the bridge answers `"hint": "Wrote 1 change; a running
  runtime applies them now."`, `"live": {"generation": 3, …}`.
- **The key really lands in a local store**: `mao secrets` on that home → `anthropic               set
  MAOCODE_SECRET_ANTHROPIC`; the page never reads it back (`valueStillInInput: null`, `valueLeftInDocument: false` —
  the input is cleared before the call returns), the reference `secret:anthropic` it shows is the `secret:ALIAS` form the rest of the
  product uses, and `secrets backends` says which store took it (`writeTo: "file"` here — #11).
- **Finish stops the bridge**: the page becomes `setup finished: the bridge stopped, and this tab can close.` and the
  terminal prints `done     setup finished; the server stopped`; the PID exits.
- **The logins step from data, and adoption**: with an empty `.claude` the step appears (5 steps without it, 6 with it),
  `adopt claude` answers `Adopted as claude-default; check the sign-in with accounts.status.`, the row becomes the
  `Adopted as …` sentence and the notice turns into `every login detected here already backs an account` — no reload.
- **The one-liner's hand-off**: `sh deploy/install/install.sh` piped → `installed mao 0.0.2 at …/prefix/mao (SHA256 ok)`
  and `next: mao setup --web   # serves the setup page and opens it in your browser`; running exactly that line served
  the setup app (5 steps, same page as the checkout). K20 #9's `.profile`/`.bashrc` hunk is still only a release lag.
- **Keyboard-only**: the whole flow completes without a pointer — `start` in 1–2 tabs, the filter in 4 (typing keeps the
  caret and the value: `caret: "plugin-filter", value: "browser"`), the key fields and both buttons 1 tab each, and every
  focused control paints a ring (`outline: solid 2px rgb(47, 91, 216)`).
- **Phone width**: `scrollWidth == clientWidth` (390) on every state; no target under 44 px once past the two
  `<summary>` rows (#12).
- **Dark and light**: all twelve states captured in both schemes; no light-on-light or invisible-border case, and the
  step list's `done`/current distinction survives both.
- **My own isolation mistake, recorded so the next session does not file it**: the first run reported codex and opencode
  logins under `/Users/astahmer/…` with `HOME` pointed at a scratch directory. That was this shell exporting
  `CODEX_HOME` and `XDG_DATA_HOME`; `plugins/ai-accounts/src/detect.ts` honours both variables correctly, and
  `defaultProfiles` reads `HOME`. Unset them (`env -u CODEX_HOME -u XDG_*`) or the scratch home is not isolated.

## What worked (do not regress)

- Install → `next: mao setup --web` → the setup app, in one line, on a scratch prefix, with `SHA256 ok` and no writes
  outside the prefix.
- The picker's filter is honest at both ends: `browser` narrows to 5 rows and keeps focus in the input; `zzzz` says
  `no built-in matches zzzz` / `Clear the filter to see every built-in again.` instead of an empty box.
- The welcome step reads the installation instead of guessing: `config.diff` seeds the switches, and the step list marks
  `done`/current/todo in words, not only in color.
- The review step shows the exact `mao config set` lines before Apply, and Apply is refused until a review exists
  (`applyDisabled: true` before the review).
- Apply → 409 "the configuration changed since you reviewed it" path exists in the bridge (`setup-bridge.ts`), so a
  drifted config cannot be written blind.

## Open question I could not settle

The setup app owns five steps and the CLI's `mao setup` owns nine (`--json` shows `harness/model-source`,
`harness/default-model`, `harness/approvals` still `todo` after the app's Done). Which is the intended product: the app
completing the *installation* and naming the remaining steps, or the app growing those steps? The check that settles it
is one run: a scratch home, `mao setup --web`, finish, then `mao --json setup` — if `complete: false` is acceptable on
the app's Done screen, #3 is a wording fix and the Done panel is the only file that moves.

## Fixes landed

None. This order is report-only (`Own: plans/work/quality-a-setup.md`); each finding names its failing-first test and
owning file above. The cheapest four, in order:

1. **#1** — `apps/setup/test/wizard.test.ts`: render the picker for two entries with long descriptions and assert each
   row's text contains its id. Fix: `wizard.ts:302` prints `entry.id` (or the catalog title) beside the description.
2. **#2** — same file: `SetupFlow.render` with `selected: 'activity'` must contain an element whose `id` is
   `plugin-activity` (the anchor the picker links to). Fix: give the article that id and scroll/focus it in `main.ts`.
3. **#3** — `wizard.test.ts`: a Done panel built from a snapshot with owed required steps must name them. Fix: the
   bridge gains an `onboarding.status` read (`apps/cli/src/commands/setup-bridge.ts`) and the panel prints it.
4. **#7** — `wizard.test.ts`: the review panel's text must not contain `mao config import` (today it comes in through
   `state.preview.preview`). Fix: `wizard.ts:420,437` renders the rows, not the envelope.

## Evidence

Shots (`$HOME/qa-a30/shots/`, machine-local, transcribed above; 171 files, `fullPage`):

| Session | States | Cells | Path |
| ------- | ------ | ----- | ---- |
| `empty-main` (no CLI login) | 01-welcome … 12-finished | 1280/390 × light/dark | `<state>-<width>-<scheme>.png` |
| `cli-main` (a `.claude` exists) | adds 09b-logins, 09c-adopted | same four | same |
| `kb` (keyboard-only) | 01-welcome … 12-finished | same four | same |
| `release-setup` | welcome, picker | 1280 and 390 | `release-*` |

Metadata per cell: viewport 1280×800 / 390×844, `colorScheme` light|dark, seed = the offline fallback (no model account
anywhere), action path as in the step column, waited on `#setup h1` plus the step's own selector (`[data-action="all-on"]`,
`[data-view="detail"]`, `[data-step="applied"][data-state="current"]`), build `64a7fcc7`. Timings: not measured — no
`/usr/bin/time`-equivalent run was made, so this report makes no speed claim.

## Session row (for `.agents/skills/quality-session/references/last-sessions.md`, which this order does not own)

```
2026-11-30 · setup app (desktop + 390) · macOS · plans/work/quality-a-setup.md · report only, no fix
· the picker names no plugin (#1), opening one paints 6 032 px / 12 390 px below the fold (#2), Done is not `setup
complete` (#3) and a pasted key is stored but never wired (#4); the release page still carries no catalog (#5) and the
command it names exits 1 (#6)
```

Row for `plans/work/README.md` (also not in this order's `Own` — the lead applies it):

```
| [quality-a-setup](quality-a-setup.md) | Report; no fix yet | Quality session A30, the setup app on macOS at 1280 and 390, light and dark, with and without a CLI login and once keyboard-only: 13 findings ranked. The plugin picker prints one long description per switch and never the plugin's name, opening a built-in paints its detail 6 032 px (desktop) / 12 390 px (phone) below the fold because the `#plugin-<id>` fragment has no target, the Done step says "Applied" while `mao setup --json` still owes `model-source`, `default-model` and `approvals`, and a pasted key is stored in the local secret store but wired to nothing; the published `0.0.2` setup app still carries no catalog and the `docs:build` command its notice names exits 1. |
```
