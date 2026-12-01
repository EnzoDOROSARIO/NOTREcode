# Quality session — CLI (setup, threads, `chat --detach`, runs, doctor, plugins, help), Linux (vs CLI), `gd3-dogfood-cli`

Date 2026-12-01. Build under test: `96cb667fe1b5` (`gd3-dogfood-cli`), `node apps/cli/build.ts --no-binaries` →
`apps/cli/dist/mao.mjs` (`build mx3zyvny-111837fa`). Scratch `MAOCODE_HOME=/home/astahmer/fleet/tmp/qa-cli-home{,2,3,4}`,
scratch projects `qa-cli-proj{,2,3,4}`, `mao serve --port 0` (bound 34799) and `mao server restart` (42505) only.
Driven as `node apps/cli/dist/mao.mjs …` by absolute path from the scratch project, the same way
`docs/start/quick-start.md` and `mao --help` tell a reader to. Every model turn used `--model offline/default`.
Isolation: `~/.maocode` never written (its config.json still 2026-11-28 18:23), the live `mao serve` on
`100.117.188.61:7340` (pid 148619, up 3 days, `MAOCODE_HOME=~/.maocode`) never contacted — every command here carried
its own `MAOCODE_HOME`, and every server this session started bound `127.0.0.1` on an ephemeral port.

## Blockers / Major

| #   | Step | What happened (verbatim, trimmed) | What a user expects | Severity | Status |
| --- | ---- | --------------------------------- | ------------------- | -------- | ------ |
| 1 | Fresh home, install the guide's plugin, then run the exact step `mao runs inspect` prints: `mao runs inspect <run>` → `mao plugins enable tracing` → any later boot | `enabled tracing` / `… plugins.builtin.tracing.enabled = true` / `generation 3: +tracing`, then every boot prints `[02:14:36.142] WARN (#6): plugin files were not loaded: contributions target unknown operation tools.exposed. Fix the plugin file, or inspect plugins.history and use plugins.revert.`; `mao plugins history` → `#5 … rejected — contributions target unknown operation tools.exposed` (a new one per boot, `#6`, `#7`…), `mao doctor` → `✗ plugins   4 plugin versions failed to load; the current set loads` and `error: mao doctor reported worst fail`, `EXIT=1` | A built-in I turned on with the command the product printed, and a plugin the docs had me install, keep loading: no warning, and `mao doctor` stays green | high | open |
| 2 | With only `mao serve` running on this home: `mao -p "hello detached" --detach` | `error: --detach needs a running shared server, and none answers on this machine` / `hint: Start one with \`mao serve\`, then run the command again; drop --detach to run the turn in this process.` `EXIT=1` — while `mao server status` says `· no shared server for /home/…/qa-cli-home`. Starting `mao serve` again changes nothing: the retry prints the identical refusal. `mao server restart` → `started pid 145560 (mx3zyvny-111837fa) at http://127.0.0.1:42505`, and then `-p … --detach` works (`thread …` / `[detached: the turn runs on the shared server as run …]`) | The starter the refusal names actually provides what `--detach` needs | high | fixed — `b9cfd9fb8` |
| 3 | Complete `mao setup` in a terminal (walk finished: `setup complete; 8 recommended steps left`), then `mao status` | `! needs setup — run mao setup to pick a model`, `EXIT=0`, with `Model & approvals: model offline/default — nothing answers yet`; but `mao setup </dev/null` on the same home says `setup: nothing blocking, 8 recommended, 6 ready` and `mao setup --json` reports the `harness/default-model` step `done` | After setup finishes, `mao status` says so; if a model account is what is missing, the banner names that and the command that adds one | medium | open |
| 4 | `mao chat --detach "hello"` (the walk's own `mao chat new "…"` form is one word from `--detach`) | `error: Unrecognized flag: --detach in command mao chat` / `  Did you mean this?` / `    --attach` / `hint: Run \`mao chat --help\` for its arguments and flags; …`, `EXIT=2` | The sentence the CLI already owns for this mistake (`--detach only applies to a one-shot prompt` / `Run \`mao -p "<prompt>" --detach\``, `apps/cli/src/cli.ts:1186`), which the root command prints and `chat` never reaches | medium | open |

## Minor

| #   | Step | What happened (verbatim, trimmed) | What a user expects | Severity | Status |
| --- | ---- | --------------------------------- | ------------------- | -------- | ------ |
| 5 | `mao runs inspect <run-id>` with tracing on | the report ends with `not joined: decisions.recent: ResolutionError` and `not joined: usage.report: ResolutionError` | Either nothing, or a word a person can act on: which piece is unavailable and the command that turns it on | medium | open |
| 6 | Fresh home, piped: `mao setup </dev/null` | `setup: 2 blocking, 9 recommended, 4 ready` / `blocking    harness/default-model	Pick a default model` / `  next: mao config set agent-loop.defaultModel offline/default` / `  1 more blocking step, in order` / `error: setup is not complete: 2 required steps left`, `EXIT=1` | The second blocking step by name (`harness/approvals	Choose what agents may do unasked`) — `--json` has it, a pipe does not, so a script or a person must guess or re-run | medium | fixed — `d056618fb` |
| 7 | The setup walk on a terminal, answering every step "Later" | 11 prompts in one pass (3 blocking + 8 optional), each with the same three choices, and the title repeats across different steps: `? Adopt logins? ›` for both `ai-accounts/adopt-logins` and `harness/model-source`; then `setup complete; 8 recommended steps left (\`mao setup\` on a terminal offers them)` | One pass that ends when the blocking steps are done, optional ones offered once and skippable as a group; a prompt title that names its own step | low | open |
| 8 | `mao runs show <run-id>` | prints the operation's JSON (`{ "runId": …, "input": {…} }`) with no `--json` flag given, while `mao runs timeline <run-id>` prints a table and `runs --help` documents `--json: RunSummary` | The human form unless `--json` is asked for | low | open |
| 9 | `mao threads tail <thread>` in a pipe (`stdout` captured, stdin a pipe) | prints the messages, then waits until killed: `interrupting… (Ctrl-C again to quit now)` / `stopped; resume with: mao threads tail … --cursor 2` only after `SIGTERM` | Documented as "until Ctrl-C", so this is correct on a terminal; in a pipe with no new messages it never returns, and a script has no `--until-settled` | low | open |

Ranked worst first. If the list has to shrink: 9 → 8 → 7 are polish; 5 and 6 cost a reader time; 3 and 4 cost a
reader a wrong turn; 1 is the one worth fixing next, because it is the only case where the product breaks its own
install with the command it printed.

## Checked and NOT a problem

- **`mao doctor`'s `tools` fail on pnpm is this host, not the product.** `✗ tools pnpm 12.9.0 is below 12.23.0` looks
  like finding-class noise on a scratch home, but `Toolchain.forInstallation` only keeps `pnpm` required when the build
  runs from a checkout (`packages/runtime/src/toolchain.ts:294`), and `runsFromCheckout` walks up from
  `import.meta.url` — which, for a bundle at `apps/cli/dist/mao.mjs`, finds `apps/cli/build.ts`. This machine's pnpm is
  genuinely 12.9.0. An npm-installed `mao` reports `warn` here, not `fail`.
- **did-you-mean works, everywhere I tried it.** `mao threds` → `Did you mean mao threads?`; `mao plugins instal /tmp` →
  `Did you mean mao plugins install?`; `mao runs lst` → `Did you mean mao runs list?`; `mao threads nwe x` lists
  `new`, `n`, `e`. `e` is no typo: `mao threads --help` prints `export, e`, and `mao threads e` opens its help.
- **The guide's plugin installs, greets, disables, enables and updates.** `mao plugins install docs/guide/hello-plugin`
  (untrusted) → `installed hello 1.0.0 (sha256-46f48d3e374a…)` naming the lockfile, the written file and
  `generation 3: +hello`; `mao hello greet Ada` → `Hello Ada`; `disable`/`enable` → `generation 3: -hello` / `+hello`;
  `mao plugins update hello` → `hello: up to date`; `mao plugins remove hello` → `error: removing hello needs a
  confirmation` + `hint: Re-run \`mao plugins remove hello --yes\`.`
- **`--detach` works once a shared server exists.** `mao -p "hello detached for real" --detach` →
  `thread 6b61377d-…` + `[detached: the turn runs on the shared server as run 49da3ae9-…]`, and
  `mao runs list` then shows it `completed` with the thread id — the turn outlived the command, as documented.
- **A first message with no model account answers the offline fallback**, not `AgentModelMissing`: `No model account is
  set up yet, so this is the offline fallback answering. Run \`mao setup\` …`, then `run 09284b7c-…: completed`.
- **`mao runs inspect` refuses cleanly while tracing is off:** `error: the tracing plugin is built in and disabled, so
  mao runs inspect 49da3ae9 is not a command` / `hint: Enable it: mao plugins enable tracing. See what it does: mao
  plugins info tracing.`, `EXIT=2` — a refusal that names the fix (finding 1 is what happens after you take it).
- **`mao serve --port 0` on a project with no `.maocode`** mints `secret:SERVER_OWNER` (`mode 0600; never printed`),
  prints `http://127.0.0.1:34799` and a one-use `#login=` link, and exits 0 from a clean shell.
- **Piped setup exits non-zero while incomplete** (`EXIT=1`, one `next:` line, one hint) and 0 once both blocking steps
  are set, as the Linux session's regression list asks.
- **`mao threads`** bare prints its help with `SUBCOMMANDS` and `GENERATED (exposed operations)` (the 2026-11-29 CLI
  report's finding 8 is still open across groups, but `threads` is on the help side of it, which is the golden-rule-11
  side).

## What worked (do not regress)

- `mao --help` in an empty directory: 11 everyday commands, `TRY`, and the `GROUPS` line naming 107 groups, exit 0.
- The whole first run on a fresh home: `mao setup` walk → trust, runtimes, network, then 8 optional steps, each printing
  its hint and its own `or:` command, ending `setup complete; 8 recommended steps left`.
- `mao chat "hello there" --model offline/default` → offline fallback + `run …: completed`; `mao threads list` then
  shows the thread, `mao threads show <id>` its two messages, `mao threads digest <id>` a full Markdown digest.
- `mao runs list` → `RUN STATE KIND THREAD UPDATED` with a header, then per-run 8-character ids; `mao runs timeline`
  → `+1ms state queued … +195ms state completed`.
- `mao plugins list` on a fresh home: `59 of 89 enabled`, `●`/`○` and `mao plugins info <id>` per row (60 of 90 after
  installing hello).
- `mao doctor` on a fresh home: `✓ 11 checks ok`, 2 warnings, each with a `next:`; `--json` carries `worst`.

## Timings (this Linux box, `node apps/cli/dist/mao.mjs`, three runs each, wall clock including Node startup)

| command | wall | note |
| ------- | ---- | ---- |
| `mao --help` | 0.25 / 0.26 / 0.25 s | the cheapest command, and the one that must stay cheap |
| `mao threads list` | 0.55 / 0.55 / 0.56 s | |
| `mao runs list` | 0.82 / 0.87 / 0.84 s | |
| `mao status` | 0.87 / 0.84 / 0.85 s | the 2026-11-29 macOS session measured 0.38–0.39 s for the same command |
| `mao plugins list` | 1.14 / 1.07 / 1.08 s | |
| `mao doctor` | 1.29 / 1.13 / 1.09 s | spawns four version probes |

The 150 ms budget in `plans/03-harness.md` is about boot, not this process wall time, but nothing measured here is
near it: `mao status`, the screen a person reads first, takes ~0.85 s on this host.

## Open question I could not settle

Finding 1's trigger is precise (enable `tracing` → the next generation of the installed plugin is rejected with
`contributions target unknown operation tools.exposed`), and `mao plugins forget` clears the doctor row. What I could
not decide from the outside: whether the generated plugin file is wrong (it calls `exposeTools` ungated, while every
in-tree builtin wraps it in `whenLoaded(...)` or checks `active.builtin.includes('mcp')`) or whether the host's
generation should keep `tools.exposed` in the child's base. The check that would settle it: build the same home's
`plugins/hello/hello.plugin.ts` with `tracing` off and on, and print the plugin host's `reload` outcome reason together
with the generation's operation ids.

## Fixes landed during this session

| Finding | Change id | Commit | What changed |
| ------- | --------- | ------ | ------------ |
| 2 | `b9cfd9fb8` | `b9cfd9fb8` | `--detach`'s flag description and both of its refusals name `mao server restart` (what publishes a shared-server slot) instead of `mao serve` (the web transport, which publishes `served.json`). Failing first: `apps/cli/test/detach-one-shot.system.test.ts` (the refusal case, asserting the old advice) and a new case in `apps/cli/test/help-tiers.test.ts` for the flag line (`expected '  --detach …' to include 'mao server restart'`). Gates: `node --run typecheck`, `node --run lint`, `node --run fmt:check`, both test files. |
| 6 | `d056618fb` | `d056618fb` | A piped `mao setup` prints every blocking step with its own `next:` action, in walk order, instead of `1 more blocking step, in order`. Failing first: a new case in `apps/cli/test/setup.test.ts` (`expected … to include 'blocking    harness/approvals'`); `apps/cli/artifacts/setup-first-run.txt` re-recorded with `MAOCODE_SCREENSHOTS=1` (and `setup-yes.txt`, stale since the accounts work). Gates: `node --run typecheck`, `node --run lint`, `node --run fmt:check`, `apps/cli/test/setup.test.ts`. |

Findings 1, 3, 4, 5, 7, 8 and 9 stay open, each with the verbatim line above; 1 and 3 want their owner
(`packages/runtime` + `packages/plugin-host` for 1, `apps/cli/src/commands/status.ts` for 3, which needs the setup
report read to tell "no model picked" from "no account" — both answer the same `models.recommend` today).

## Work orders for the findings left open

Each is mechanical enough for an executor with its own directory. Own = the package the change lands in;
Failing-first = the test that must be red before the change and green after; Landing = the files that move.

**#1 `mao plugins enable tracing` rejects the installed plugin's next generation — `packages/plugin-host`, `packages/runtime`.**
Own: `packages/plugin-host/src` (the `reload` outcome) and `packages/runtime/src/profiles.ts` (the `Kept` warning at
line 564). Failing-first: `packages/plugin-host/test` — install the guide's plugin into a scratch home, turn `tracing`
on, reload, and assert the outcome is not `Kept` with `contributions target unknown operation tools.exposed`; today the
reload fails and `mao doctor` counts a rejected version. The two candidates the report could not separate: gate the
generated file's `exposeTools` in `whenLoaded` (what every in-tree builtin does) or keep `tools.exposed` in the child's
base (`packages/conformance/src/exposure-base.ts` is the shape). Landing: that decision, one test, and the `mao doctor`
`plugins` row going back to `ok`. Verify with `mao plugins history` showing one `good` version per boot.

**#2 is fixed this session** (`b9cfd9fb8`). Re-drive it with a `mao serve` running and no shared server: the refusal
must name `mao server restart`.

**#3 `mao status` says `needs setup` after `mao setup` says `nothing blocking` — `apps/cli/src/commands/status.ts`.**
Own: `verdictLine` (line 66) and the model row it prints. Failing-first: `apps/cli/test/status.test.ts` — the fresh-home
case at line 71 pins the sentence; add the second case (a home whose only missing piece is a model account) and assert
the banner names the account and `mao accounts adopt`, not "pick a model". The data that decides it: `models.recommend`
answers `usable: false, fallback: true` for both states today, so the banner has to read `onboarding.status` (the read
`mao setup` already makes) or the plugin has to separate "no model chosen" from "no account". Landing: that read, the
new sentence, and the fresh-home assertion updated with it.

**#4 `mao chat --detach` answers `Unrecognized flag` — `apps/cli/src/cli.ts`.** Own: where the parser reports an unknown
flag for a named command (the bespoke sentence at line 1186 never runs on that path). Failing-first:
`apps/cli/test/chat.test.ts` — `mao chat --detach "x"` must print `--detach only applies to a one-shot prompt` and the
`mao -p "<prompt>" --detach` form, exit 2. Landing: the hint for `--detach` on `chat` (and `repl`), or `--detach` as a
declared flag that refuses with that sentence.

**#5 `runs inspect` prints `not joined: decisions.recent: ResolutionError` — `plugins/mcp/src/harness-exposures.ts`.**
Own: the `runs.inspect` render's `{ each: 'missing', … }` line (line 669) and whatever fills `missing`. Failing-first:
`plugins/mcp/test` — with the `decisions` plugin off, the render must say which piece is missing and how to turn it on
(`mao plugins enable decisions`), never an operation id plus an error class. Landing: the missing entry carrying a word
and a command, or the row being dropped when the operation is not in this boot.

**#6 is fixed this session** (`d056618fb`). Re-drive: `mao setup </dev/null` on a fresh home must print both blocking
steps and both commands.

**#7 the setup walk asks 11 prompts with duplicate titles — `apps/cli/src/commands/setup.ts`.** Own: `runSteps` (line
~236) and the prompt titles it takes from `step.action.label`. Failing-first: `apps/cli/test/setup.test.ts` — the walk
must ask at most one question per step, and no two steps may offer a prompt with the same title; add a case driven
through `SetupWalk` or the scripted prompt harness. Landing: `message: \`${step.title}?\`` (or the action label plus the
step's key), and one prompt per step.

**#8 `mao runs show` prints JSON without `--json` — `plugins/runs` or `plugins/mcp` exposures.** Own: the `runs.show`
entry of the exposure table. Failing-first: `apps/cli/test/runs-help.test.ts` — `mao runs show <id>` without `--json`
must print the human form (`runs timeline` is the shape to copy) and keep the JSON behind the flag. Landing: a `render`
for `runs.show` next to `runs.inspect`'s.

**#9 `mao threads tail` never returns in a pipe — `apps/cli/src/commands` (threads tail).** Own: whatever drives the
tail (`threads.tail`). Failing-first: a case that runs `mao threads tail <thread>` with `stdin: 'ignore'` and no new
messages, and asserts it exits when `stdout` is not a terminal — today it waits until killed. Landing: a documented
stop (`--until-settled`, or "a non-terminal stdout tails once and returns"), with the help text saying which.
