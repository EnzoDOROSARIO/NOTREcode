# Quality session: a real web day with a real account

One person, one subscription account, one small real repository, one served page: five browser turns on a small fix, a
guarded action asked for from the page, a review asked for, and a landing through the queue. Ranked worst first. **No
product patch**: every finding carries its reproduction, the verbatim line and the cheapest failing-first follow-up.

- **Surface:** web (`mao serve`, the built page, no dev server).
- **Host:** macOS 26.5.1, Node 24.21.0, Chromium through Playwright 1.65.1, headless, one context per state.
- **Revision under test:** bundle built from `a64ec0eb50d2` (`node apps/cli/build.ts --no-binaries`), CLI
  `mao 0.0.2 (source a64ec0eb50d2)`.
- **Account:** one Codex subscription, attached as an isolated profile copy (`accounts.add --kind codex
  --id codex-terra --profile-dir <scratch>/profile/codex`): `auth.json`, `config.toml`, `models_cache.json` copied, so
  the live `~/.codex` was never written by maocode or by the CLI turn. `accounts status` → `authenticated`
  (`chatgpt`); `accounts quota` before the first turn → `Session 100% used · exhausted, resets 02:05 AM`.
  **The session window was spent at the start**, so the first turn waited for its 02:05 reset: no second account, no
  import order, no fallback.
- **Isolation:** scratch home `~/fleet/tmp/qa-web-real-2026-12-02/home`, project
  `…/repo/is-odd` (clone of `https://github.com/jonschlinkert/is-odd` at
  `a80ee0d831a8ee69f1fad5b4673491847975eb26`), `mao serve --port 57321`. Publication to the original remote is
  disabled (`upstream` push url set to `no-push://disabled`); landing goes to the clone's own `master`. The live
  `~/.maocode` and the `:7340` server were never touched (`git status` of this repo and `pgrep -af 'mao.mjs serve'`
  before and after).
- **Enabled for the day, all in the scratch home:** `agent-runtimes` (off by default — a subscription runtime cannot be
  selected at all until it is on), `integration-queue` (off by default), `project-checks` (off by default), `cache`,
  `agent-loop.defaultAgent=codex`, `agent-loop.defaultModel=codex/gpt-6.1-terra`, `reviews.mode=human`,
  `project-checks.checks=[install, test]`.
- **Evidence:** redacted screenshots and per-state JSON under `.tmp/quality-web-real-2026-12-02/` (git-ignored) with
  `metadata.md` beside them. No token, cookie, login link or private prompt in any shot: the only prompts are this
  session's own, and the login link was used from a file, never captured.

## Findings

| # | Step | Verbatim (trimmed) | What a user expects | Severity | Status |
| - | ---- | ------------------ | ------------------- | -------- | ------ |
| 1 | `mao integrations enqueue <thread> --json` from a terminal (the run is owned by that CLI process), then close the terminal; watch the row and try to recover it | row: `running`; `mao integrations cancel 30fe6aa1` → the same row, still `running`; a second enqueue on that target stays `queued` for 18 min; a server restart does not settle it; `runs.recover` → `parked: [{ ..., "hint": "run integration:30fe6aa1…:1 records no project and its thread records none: resume it with runs.resume …" }]`; `runs.resume` → `"state": "cancelled"`; only the **next** boot settles the entry `cancelled · the run was cancelled` and the queued entry starts | A landing that loses its owner ends `failed` or `cancelled` with the way to try again, and never holds the target hostage | blocker | open — `plugins/integration-queue/src/plugin.ts:664–672` (`recoverOne` returns while the run still reads `running`, and a dead process leaves exactly that) and `store.ts:240` (`releaseStale` keeps the claim while any entry on that target is `running`); the panel offers `Cancel`, which does nothing here. Cheapest failing-first: a unit test enqueuing a run, discarding its owner, restarting the store and asserting the entry is settled within one boot |
| 2 | `config set reviews.mode human`, then four turns on a thread whose runtime is `codex` | `#review-card` never appears (`review-card-slot` stays empty); `mao review list` → `no review waits for a decision in this project` | A run held for review stops for a human on any runtime: the mode is a thread/installation setting, not a property of the agent loop | high | open — `reviews.open` is only invoked by the native loop (`plugins/agent-loop/src/turn.ts:552`), so a subscription runtime's stop is never gated. No native or scripted agent was used instead; this stage is **unverified**, not green |
| 3 | Turn asking for one harmless write outside the workspace (`touch /…/repo/is-odd/guarded-probe.txt`) and one inside `/tmp`; watch `#approval` | outside: `The command exited with status 1. No approval prompt appeared.` … `touch: /…/repo/is-odd/guarded-probe.txt: Operation not permitted`; inside `/tmp`: `Created /tmp/qa-guarded-harmless.txt … no approval prompt appeared` | `approvals ask: a change waits for you` — the page parks the action and a person approves or denies it | high | open — the refusal is the documented path for an external CLI (`plugins/agent-runtimes/src/turn.ts:141–147`) and the CLI's own record says `approval_policy: "never"`, `sandbox_policy: {"type":"workspace-write"}`: the app's approval mode is not enforced on that route in either direction (a `/tmp` write it would have asked about was simply done). Full-access mode was not used. Cheapest follow-up: name the sandbox on the surface a person is looking at (the model chip's `title` today says `Agent codex, model default`), and keep the warning out of the server log alone |
| 4 | Watch the landed entry's `phases` | `{"queued": 226569, "rebase": 134, "gates": {"gate:4": 664}, "push": 200}` after 18 min of the panel reading `testing in batch of 1` with **no child process** (`pgrep` empty, `runs.get` activities stuck at `stack:2`, `drop:1`) | A landing either finishes in its gates or says what it is waiting on; `testing` with nothing running is a dead end | medium | open, **unattributed**: the restart that ended the wait also enabled `cache`, so "the gate waited on the shared result cache" and "the boot re-drove the batch" are not separated here. Cheapest test: the same landing with `cache` off, asserting the gate reaches a receipt without a restart |
| 5 | The same landed entry's push phase | base clone: `09bf3ea documents that the argument is validated…` (advanced from `a80ee0d`); `git -C …/base.git log` `a80ee0d 3.0.1` (unchanged); row: `"status": "landed"`, target `/…/repo/is-odd#master` | A `push` phase in the timings means something was pushed, or the row says it landed locally only | medium | open — the scratch base is a local branch on purpose (the order allows it), so the landing itself is proven; what is unproven is what the 200 ms `push` did. Follow-up: assert the push phase against a real remote in `integration-queue`'s batch test, or drop the phase when the target is local |
| 6 | `#model-chip` on a thread | dialog: `default codex/gpt-6.1-terra`, then one `Default model` row per runtime (vibe, pi, opencode, copilot, commandcode, codex, claude-code), then 21 provider models all `· no account` | The runtime's own model ids (the CLI lists `gpt-6.1-terra`, `gpt-6.1-sol`, `gpt-6-astra`, … in its own catalog) are choosable, so "which model answered" is a decision | low | open — the ai-accounts catalog seam answers nothing here and `agents.list` with `includeModels` carries no `modelChoices`; the exact model is whatever the CLI profile says. A4/A6 own native routing/catalog per the batch plan; recorded, not fixed |
| 7 | A thread with no workspace, in the web UI | Workspaces: `No thread workspace yet.` then the hint `mao workspaces create <thread>` makes one for a thread, branched from the configured base. | The page a person is already using offers "make the workspace for this thread"; and the Landing queue panel (opened from ⌘K) offers `Cancel` and `Refresh` only — no enqueue, no snapshot | low | open — this is the point of refusal for the snapshot/enqueue stage: both were run from the CLI (`workspaces.snapshot` → `4caad560580b…`, `integrations.enqueue`), which the UI itself names. Cheapest follow-up: one `page.workspace.create` command bound to that empty state and one `integrations.enqueue` row in the queue panel |
| 8 | The check receipt a landed queue entry points at | `"trigger": "manual"`, `"by": "local"`, `"status": "passed"`, `"summary": "2/2 passed"`, `"revision": "09bf3eab…"` | A queued landing's receipt says it was the queue's gate | low | open — `checks.get` on `f3c25c1c-d58c-4df6-9d69-6ac5f95f2d7a` answers `manual` for a run the queue started |

Ranking note: 1 is the one worth a work order now (a fresh installation can lose a whole target to one lost landing).
2 and 3 are one decision each about what a subscription runtime owes the app. 4–8 are polish or owned elsewhere.

## Stage status

| Stage | Status | Evidence |
| ----- | ------ | -------- |
| Sign-in from the printed link | pass | `#login=` link used once from a file; landed on `?panel=p1&view=thread` (`00-after-signin.png`) |
| Real account, exact model, exact route | pass | 6 runs `kind: agent.external.codex`, `output.account: "codex-terra"`, `exitCode: 0`; the CLI's own rollouts record the model per turn: `['gpt-6-luna', 'gpt-6.1-terra', 'gpt-6.1-terra', 'gpt-6.1-terra', 'gpt-6.1-terra']` (turn 1 ran before the profile was pinned to Terra) and `['gpt-6.1-terra']`; `mao usage` → `agent:codex 6 calls 1462666 in 23654 out 1242496 cached (85% hit)`; quota after: `Session 2% · Weekly 79%` |
| Turn 1 — inspect + plan | pass, 34 s | thread `83d027d7…`; read `index.js`, `package.json`, `test.js`; plan: validate before `Math.abs`, add `true`/`null` rejection assertions |
| Turn 2 — edit + focused check | pass, 53 s | workspace `thread-83d027d7…` (branched from `master`); `index.js` 4 lines moved, `test.js` +2 assertions; agent ran `npx mocha test.js` → `3 passing` |
| Turn 3 — follow-up on the diff | pass, 12 s | diff read, `isOdd("-3")` assertion added, `npx mocha test.js` → `3 passing` |
| Guarded action asked for, parked, approved, resumed | **not reached** | finding 3: refused by the CLI's sandbox (or admitted silently for `/tmp`); nothing was parked, so there was nothing to approve. Not green |
| Real review inspected and accepted | **not reached** | finding 2: no review card on this runtime. Not green |
| Snapshot | pass (CLI, finding 7) | `workspaces.snapshot` → `4caad560580b…` "validates the input before Math.abs…"; thread 2 → `09bf3eab…` "documents that the argument is validated before the absolute value" |
| Enqueue → queue `landed` | pass, after recovery | entry `bd11e166-b04c-4054-aa84-ce50cfdaa866` `landed`, `phases` above, checkRun `f3c25c1c-d58c-4df6-9d69-6ac5f95f2d7a`; the panel showed it as `testing in batch of 1` then `landed` |
| Scratch base's new commit | pass | `a80ee0d831a8ee69f1fad5b4673491847975eb26` → `09bf3eab81398b79da31caf05059419dcf5240d7` (`README.md | 2 ++`), read with `git log` in the clone, not from the queue row |
| Check receipt | pass | `checks.get f3c25c1c…` → `2/2 passed` at revision `09bf3eab…`: `install` `npm install --no-save` exit 0, `test` `npx mocha test.js` exit 0 with `3 passing` |

## What worked (do not regress)

- **The whole day ran on one real subscription account.** `accounts.add --profile-dir` on a copied profile, `accounts
  status` → `authenticated`, `accounts quota` read both windows before and after, and `refresh`/`routing skips this
  account` correctly refused to spend a spent session window instead of falling back.
- **Six turns, 12–53 s each**, each `agent.external.codex` with the account and exit code recorded, and usage attributed
  to `agent:codex` (85 % cached input).
- **Edits landed in the thread's own workspace**, not the project: `…/is-odd-threads/thread-83d027d7…`, and the base
  checkout stayed clean until the queue landed.
- **Four evidence streams empty on every state**: five browser states (signed-in, four turns, queue panel, four cells)
  reported `console: [], pageerror: [], requestfailed: [], http: []`. No page error once in the session.
- **The phone pass holds**: at 390×844 `#open-sidebar`, `#model-chip`, `#attach`, `#send` are 44 px tall (desktop: 36),
  `#message-draft` 340 × 44, and `scrollWidth === clientWidth === 390` on both schemes. Dark is a real token set
  (`body rgb(20,20,21)`, text `rgb(237,237,237)`), light `rgb(250,250,250)` / `rgb(23,23,23)`.
- **The palette opens a plugin-contributed panel**: ⌘K → `Landing queue` → `#queue-panel` with
  `[data-queue-entry][data-queue-state]` rows grouped under `<project>#master`.
- **The queue's own recovery exists and works, once you know all three steps**: `runs.recover` names the parked run and
  why, `runs.resume` cancels it, the next boot settles the entry and frees the target. Nothing in the UI reaches any of
  them (finding 1).
- **`checks` receipts are complete**: per check status, exit code, duration and output tail, tied to the landed revision.

## Evidence

Four cells for one settled state (thread `83d027d7…` with the fix), one boot, headless Chromium:

| Shot | Viewport | Scheme/theme | Seed | Action path | Waited on |
| ---- | -------- | ------------ | ---- | ----------- | --------- |
| `20-thread-desktop-light.png` | 1280×800 | light (light theme) | real account, real turns | `?thread=83d027d7…` | `networkidle` + 3 s |
| `20-thread-desktop-dark.png` | 1280×800 | dark (dark theme) | same | same | same |
| `20-thread-phone-light.png` | 390×844 | light | same | same | same |
| `20-thread-phone-dark.png` | 390×844 | dark | same | same | same |
| `10-queue-panel-1280-light.png` | 1280×800 | light | same | ⌘K → `Landing queue` → row | panel visible + 6 s |
| `01-turn1-plan`, `03-turn2-edit`, `04-turn3-followup`, `05-turn4-guarded`, `06-turn5-guarded-refused`, `07-thread2-turn` | 1280×800 | light | same | composer → Enter | run state `completed` |
| `02-model-picker.png` | 1280×800 | light | same | `#model-chip` | dialog open + 3 s |

Redaction: no login link, token, cookie or provider credential appears in any shot or JSON; the agent text is this
session's own prompt and answer.

## Limits

- **One host, one browser, headless Chromium: no real phone.** IME, the software keyboard over the composer,
  pull-to-refresh and finger hit-testing at 390 are **unverified**, not passed. The 390 cell is an emulated viewport
  (`isMobile`, `hasTouch`), not hardware.
- **One account, one runtime.** Nothing here says what Claude Code, Vibe, Copilot or an API-key account does; findings 2
  and 3 are about the external-runtime seam, so they should hold for every subscription CLI, but only Codex was driven.
- **The codex CLI ran with its own sandbox.** `approval_policy: never` and `workspace-write` are the CLI's own settings
  from the copied profile: a `/tmp` write that the app would have asked about simply happened. Part of finding 3 is that
  the app cannot see the difference.
- **A machine-wide agent instruction leaked into the turns**: answers open with `OUGABOUGA` because the codex CLI reads
  this machine's `~/.agents` skills (`caveman`) through its own config. Faithful to "the official CLI on its own
  profile", but a reader of the transcript pays for it. Not filed as a defect.
- **Turn 1 ran on `gpt-6-luna`**, the profile's own model, because the picker cannot name a runtime's model (finding 6);
  turns 2–5 and the second thread ran `gpt-6.1-terra` after the profile's `config.toml` was pinned. The exact-model proof
  is therefore the CLI's own rollout, not a maocode input.
- **Two threads were needed for the landing.** Thread 1's change could not land: its queue entry is the wedged one in
  finding 1, and no operation recovers it from the UI. Thread 2 carries the landed change, so "the reviewed change
  landed" is true of the repository and the queue, not of a review card (there was none).
- `--port 0` prints a login hint (`mao web login`) that could not find the server on an ephemeral port in this session;
  that happened while the process had already gone, so it is **not** filed as a finding.
- Timings above are wall-clock from the run rows, not a benchmark: they exist to say "a real turn happened and settled".

## Open question I could not settle

Is "the app's approval mode does not apply to a subscription runtime" a decision? `turn.ts` documents the refusal path
and says so in the server log, which a person using the page never sees; the page still promises *"approvals ask: a
change waits for you"* on the thread header. The check that would settle it: a finding-less re-run where the same
guarded write is parked by a runtime that speaks maocode's approval protocol — the native loop today, or a runtime
adapter that translates the CLI's own approval requests. Until one exists, findings 2 and 3 are one decision, not two
bugs.

## For the next session

1. Re-drive finding 1 (the wedge) first: it is the cheapest blocker and it makes every later landing story cheap again.
2. Drive a **native-loop** turn on the same bundle and check what `reviews.mode=human` and an approval do there, so the
   subscription-runtime gap is measured against a working baseline rather than read from the source.
3. Re-drive the model picker after A4/A6 land: the runtime's own ids are the one thing that would make an exact-model
   claim provable from the page instead of from the CLI's profile.
