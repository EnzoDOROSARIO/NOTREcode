# QA report — first-run onboarding, CLI, Linux (`gd4-dogfood-setup`)

2026-12-01. Surface: the CLI's first run on a fresh installation — `mao --help`, the guided `mao setup` walk in a PTY,
`mao setup --json`, `mao doctor`, `mao accounts {list,detect,adopt}`, `mao status`, `mao -p`, `mao chat`, `mao threads
list`, `mao models {list,recommend}`.
Build under test: this worktree at **`ab345164c`** (`apps/cli/dist/mao.mjs`, `node apps/cli/build.ts --no-binaries`,
14 s), driven by absolute path.

**Host: Linux (CachyOS, 6.18.65-lts, x86_64), Node 24.21.0, pnpm 12.23.0 in a checkout, 12.9.0 on `PATH`.** The order
named a fresh scratch home; it did not name a host, so this is the host the worktree lives on. No web or TUI pass: the
order scopes the session to `mao setup`, `mao doctor`, accounts, the first project and the first thread.

Scratch state: `MAOCODE_HOME=$HOME/fleet/tmp/qa-setup-2026-12-01/home{,2,3,4,5}`, `HOME=.../fakehome` (empty, except a
`fakehome/.claude` created on purpose for one check), project `.../proj`, offline model `offline/default` everywhere.
**Isolation:** `~/.maocode` listed before and after (mtimes unchanged), never opened; the two live servers on 7340
(pid 148619) and 7397 (pid 3143201) were never contacted; no port was bound by this session.
**One leak, recorded rather than papered over:** this shell exports `XDG_DATA_HOME=/home/astahmer/.local/share` and
`CODEX_HOME=/home/astahmer/.codex`, so `accounts.detect` saw the *real* Codex and OpenCode logins even with
`HOME=fakehome` — correct behaviour (the code honours both variables, `plugins/ai-accounts/src/detect.ts:16`), a wrong
isolation recipe on my side. The scratch homes were deleted at the end; nothing under `~/.codex` or
`~/.local/share/opencode` was written.

## Major

| #   | Step                                                                                     | What happened (verbatim, trimmed)                                                                                                                                                                                                                     | What a user expects                                                                                                      | Severity | Status |
| --- | ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | -------- | ------ |
| 1   | finish `mao setup`, then `mao status`                                                    | first line `! needs setup — run mao setup to pick a model`, and in the block `model     offline/default — nothing answers yet` — while `mao setup --json` says `"complete": true`, the model *was* picked, and `mao -p "What does this project do?"` answered `No model account is set up yet, so this is the offline fallback answering.` | What is actually missing is an account: one sentence naming that, and the one command that adds one                  | high     | fixed — see Fixes |
| 2   | `mao setup` (PTY) → step *Use the CLI logins already on this machine* → **Adopt logins** | `✔ Adopt logins? …  Adopt logins` / `· Adopt logins: no new login: did not take effect (accounts.detect adopted is 0) → mao accounts ad` / `opt` — then the *Connect a model* step asks `? Adopt logins?` again, because both steps' action carries that label, so the run reads as a question that refuses to move on | On a machine with no Claude Code/Codex/OpenCode/Copilot/Vibe login: "no CLI login found; sign in to one, then run `mao setup` again", then the next step asks something a reader can tell apart from the one just answered | high     | fixed on `main@origin` — the wording, from the parallel 2026-12-01 CLI session (F12); see Fixes; the shared label is 2b |
| 3   | `mao accounts adopt --help`, then the command it prints                                   | help says `Calls accounts.adopt (changes state).` and `--json: … (\`mao ops describe accounts.adopt\` has its schema)`; that command answers `error: no operation named accounts.adopt` / `hint: Did you mean accounts.provision.approve, accounts.provision.list, accounts.provision.plan?` `mao ops list` (379 rows) carries no `accounts.*` id at all | A help line that names a command, and that command answers; and an operation the CLI exposes is one an agent can discover | medium   | open — `tooling/plugin-contracts/generate.ts` lists only `@maocode/ai-accounts/provision-contracts` |
| 4   | read any prose line of the walk at 100 columns                                           | `Adopt a Claude Code, Codex, OpenCode, Copilot or Vibe login as an account: maocode runs the offici` / `al CLI on its own profile…`; also `A thre` / `ad or project can tighten it later.` and a copyable command split as `mao accounts ad` / `opt` | Prose wraps at a word boundary with a hanging indent, like the CLI's help                                              | medium   | fixed on `main@origin` (`wrapped`/`prose`, `apps/cli/src/commands/setup.ts`); was recurring (`quality-a-setup.md` #4, 2026-11-30) |
| 5   | `mao setup --json` on a home with no CLI login (`HOME` empty)                             | `ai-accounts/agent-runtimes` → `"status": "done"` with `"hint": "A signed-in Claude Code or Codex login runs turns only through its official CLI…"`, and `harness/subscription-agent` → `done`; the same home reported `agent-runtimes` as `todo` on the next run of the same command | A ✓ means the thing happened: with no login this is "nothing to do" and should say so, once, stably               | medium   | open (recurring: `quality-a-setup.md` #6) |

## Minor

| #   | Step                                            | What happened (verbatim, trimmed)                                                                                                        | What a user expects                                              | Severity | Status |
| --- | ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- | -------- | ------ |
| 6   | end of the walk on a terminal                   | `setup complete; 7 recommended steps left (\`mao setup\` on a terminal offers them)` — printed *by* a terminal run                          | The line knows it is on a terminal and says how to be offered them again | low      | fixed on `main@origin` — see Fixes |
| 7   | *Pick a default model* step                     | the prompt is the action's label (`? Use this model?`); the value it will write (`offline/default`) appears only after the answer         | The question names the value it writes                            | low      | open (recurring: `quality-a-setup.md` #7) |
| 8   | *Start a first thread* step, after **Create thread** | `✓ Create thread: "First thread" (48352715-…)` and the walk moves on: no turn ran, so no answer was ever read                          | The step that says "ask the agent something about this project" asks it, or says the thread is empty until you do | low      | open    |

Ranking note: #3 would be the first to downgrade — the CLI works, only discovery and one help line lie. #7 and #8 are
polish and can wait for a session that touches the setup plugin.

## Checked and NOT a problem

- **`mao doctor` exiting 1 with `✗ tools  pnpm 12.9.0 is below 12.23.0`.** Not a product bug: `pnpm --version` prints
  `12.23.0` *inside a checkout* (pnpm re-executes the pinned `packageManager`) and `12.9.0` from a directory that pins
  nothing, which is what the check deliberately probes (`packages/runtime/src/toolchain.ts:232`, a scratch directory).
  The hint explains exactly that. Measured here from three directories.
- **`accounts.detect` finding the real Codex/OpenCode profiles under `HOME=fakehome`.** The environment's `CODEX_HOME`
  and `XDG_DATA_HOME`, honoured on purpose. Verified by creating `fakehome/.claude`, which then resolved under the fake
  home — so `HOME` itself is honoured.
- **Setup's adopt step adopting nothing is *not* a broken action.** With `fakehome` carrying no CLI login directory the
  walk correctly found none; `mao accounts adopt` in that same home adopts nothing too. Only the wording (#2) is wrong.
- **`mao --help` in an empty directory** lists the generated commands; `mao frobnicate` answers
  `error: unknown command "frobnicate"` + a hint with the three ways to send it as a prompt, `EXIT=2`.
- **`mao chat new "What does this project do?"`** — the exact command the walk prints — runs, titles the thread
  `What does this project do?` and answers; `mao threads list` then shows three rows (`id<TAB>iso-time<TAB>title`).
- **`mao models list` / `mao models recommend`** agree with `status`: one `ready` row (`offline/default`) and
  `"fallback": true, "usable": false`, with the reason naming the next step.

## What worked (do not regress)

- `mao setup` in a PTY, one pass, 15 steps: trust → logins → model → approvals → first thread → sessions → profiles →
  account → serve, each with three answers (`Adopt/Use/Set…`, `Skip (stop asking)`, `Later`), resume-safe, `EXIT=0`.
- A fresh home's first turn answered in ~2 s on the offline fallback and said how to connect a real model; the run id
  and `completed` went to stderr, stdout carried only the answer.
- `mao setup` piped is a different, correct surface: `setup: 2 blocking, 9 recommended, 4 ready`, the one blocking
  step, `EXIT=1`, and a hint that names the terminal walk.
- `mao doctor` before and after setup: exit 1 on `worst: fail`, 11 checks ok, every failing row carrying its own `next:`.

## Open question I could not settle

Does `harness/subscription-agent` (#5) flip `done`→`todo` because of a real state change (adopting a login in another
home? the plugin enable landing?) or is it read-order dependent? The check that would settle it: two `mao setup --json`
runs in the same fresh home with nothing in between, then one after `mao accounts adopt`, comparing the two rows' status.

## Limits

- Linux only; no macOS run, so nothing here is claimed about keychain or `brew`.
- The offline/scripted model only — no provider turn, so no finding about streaming, quota or a real answer.
- No web and no TUI pass (out of scope for this order); the matching surfaces have their own sessions
  (`quality-web-2026-11-30.md`, `quality-p-tui.md`).
- `HOME` was a fake home, but `XDG_DATA_HOME`/`CODEX_HOME` still pointed at the real ones (see the leak note), so
  "no CLI login at all" was reached only by the one tmux run whose environment dropped them.

## Fixes

| Finding | Where it landed | Commit | What changed |
| ------- | --------------- | ------ | ------------ |
| 1 | this branch, `gd4-dogfood-setup` | `fix(cli): status names the missing account, not a setup that already finished` | `models.recommend` already answers `fallback`, so the verdict names the account that is missing and says what answers meanwhile, and the row says the demo answers. Rebased onto the `onboarding.status` read the parallel CLI session added, the two facts split: while a required step is still `todo` the first line keeps `! needs setup — run mao setup to pick a model`, and once none is it reads `! needs an account — the offline demo answers; run mao accounts adopt to add one, or mao setup to pick another`. Failing-first: `apps/cli/test/status.test.ts` (red on the old first line, green after). |
| 2, 3, 4, 6 | `main@origin`, from the parallel 2026-12-01 CLI session | — (the branch's copies were superseded) | The branch also carried its own versions of these — `no CLI login on this machine…`, `still answers`, the surface-aware last line, `wrapped`/`prose`. Main landed the same fixes first and wider (every blocking step named on a pipe, prose wrapped by cells), so the branch's two wording commits came out empty in the rebase and were dropped. What read `· Adopt logins: no new login: did not take effect (accounts.detect adopted is 0) → mao accounts adopt` now reads `No new CLI login to adopt — if none is signed in, sign in, then run mao setup again`. |

Re-driven on the rebuilt bundle (`node apps/cli/build.ts --no-binaries`, built from this branch) on a fresh
scratch home
(`MAOCODE_HOME=/tmp/qa-s/home`):

```
$ mao status            # setup steps still owed
! needs setup — run mao setup to pick a model
…

$ mao config set agent-loop.defaultModel offline/default
$ mao config set approvals.mode ask
$ mao status            # the same home once setup owes nothing: the account is what is missing
! needs an account — the offline demo answers; run mao accounts adopt to add one, or mao setup to pick another
…
Model & approvals
  model     offline/default — the offline demo answers
  approvals ask: a change waits for you

$ mao setup             # the same home, piped
setup: nothing blocking, 9 recommended, 6 ready
recommended ai-accounts/adopt-logins\tUse the CLI logins already on this machine
  next: mao accounts adopt
EXIT=0
```

Gates on each commit: `node --run typecheck` (whole repository, clean), `node --run lint` (clean, no cap
raised), `node --run fmt:check` (clean), the touched test file, and `node verification/src/scratch/main.ts map
--check` (`✓ feature map: 116 features cover all 761 registered operations`). No operation was added, so
`features:check` did not move.

**Residual, from re-driving #2:** the row now says the recovery and *then* the diagnostic, so it reads
`… then run `mao setup` again: the step is still to do — accounts.detect still answers 0; mao accounts adopt` —
two sentences for one fact. A walk that knows its action changed nothing could skip the diagnostic entirely; that
is the next slice if the row is revisited.


## Handed on — work orders

### 2b — two steps ask the same question (medium)

- **Own:** the `Connect a model` step's action label (`harness/model-source` in the plugin that declares the step, read
  through `mao --json setup | jq '.steps[] | select(.id=="model-source").action'`).
- **Failing-first:** with no CLI login and no account, `mao setup --json` must not hand two steps an action labelled
  `Adopt logins`; assert the labels of `ai-accounts/adopt-logins` and `harness/model-source` differ, and that each names
  its own outcome ("Adopt logins" vs "Add a model account").
- **Landing:** relabel the model step's action, or make it the same step offered once. The wording fix above already
  stops the *empty* answer from reading like a refusal; the label is what makes the two questions indistinguishable.

### 3 — an exposed operation is not in the registry (medium)

- **Own:** `tooling/plugin-contracts/generate.ts` (+ `node --run regen -- --only plugin-contracts`).
- **Failing-first:** in `apps/cli/test/ops.test.ts`, assert `mao ops describe accounts.adopt` exits 0 and prints the
  operation's kind and schema, and that `mao ops list --json` carries `accounts.list`. Red today: the id is absent and
  the hint offers only `accounts.provision.*`.
- **Landing:** add `{ package: '@maocode/ai-accounts', subpath: 'contracts' }` to `contractModules`, regen, then fix
  whatever the added ~12 rows move (`ops` count baselines, `node --run features:check`,
  `node verification/src/scratch/main.ts map --check`). If the owner decides `mao ops` should keep offering only the
  provision subset, the alternative landing is to stop printing `mao ops describe <id>` from a command whose operation
  is not listed — one line in the generated `--help` template, and the finding is closed either way.

### 4 — the walk's prose does not wrap (medium, recurring)

- **Own:** the CLI's prose renderer, `apps/cli/src/commands/setup.ts` and whatever prints a step's `hint`/`command`.
- **Failing-first:** render a step whose hint is 140 characters wide in an 80-column output and assert no line ends
  mid-word and every continuation is indented by the two spaces the block uses. Red today at 100 columns
  (`offici` / `al CLI`).
- **Landing:** wrap on the terminal width the run detects, hanging-indent continuations, never split a backticked
  command (queue the whole `` `mao accounts adopt` `` token). `apps/cli/test/render-parity.test.ts` baselines move with
  it: `MAOCODE_RENDER_BASELINE=1`.

### 5 — a ✓ for a subscription that does not exist (medium, recurring)

- **Own:** `plugins/ai-accounts` (`agent-runtimes` step) and `plugins/agent-loop`'s `harness/subscription-agent` step.
- **Failing-first:** with a `HOME` whose `.claude`/`.codex`/`.copilot` do not exist, assert both rows report a status
  that says nothing was done (`skipped` or `done` with a hint that says "no login found"), and that two consecutive
  `onboarding.status` reads in one home agree.
- **Landing:** give the step an `observed` value (`accounts.detect logins`) so the row shows what it saw, and settle the
  `done`→`todo` flip the report's open question names.
