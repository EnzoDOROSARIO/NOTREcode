# QA report — setup and onboarding, Linux (K20 `gk20-quality-setup`)

2026-11-29. Surface: install → `mao setup` → `mao setup --web` → the web first-run → `mao plugins add`. Host: this
Linux box (x86_64, 16 cores). Two builds, on purpose:

- **what a first-time user gets**: the real `curl -fsSL …/cli/install.sh | sh`, release `mao 0.0.2 (source ca55dffcbb4e)`,
  installed into `$HOME/qa-k20/prefix/bin` (a scratch prefix, never `~/.local/bin`).
- **what main is**: the checkout at `main@origin` `2c03ed4e`, `node apps/cli/build.ts --no-binaries`.

Scratch state: `MAOCODE_HOME=$HOME/qa-k20/home*`, `HOME=$HOME/qa-k20/fakehome*` (empty homes, so no signed-in CLI on
this machine is adopted), project `$HOME/qa-k20/proj*`. Ports 46345/46133/43171 (`setup --web`, ephemeral) and 7396
(`mao serve`) — never 7340. Isolation proof: `~/.maocode` was listed before and after (`artifacts`, `cache`, unchanged
mtimes) and no `mao.mjs serve` for it ever ran; the only processes started are the tmux sessions and PIDs named here, all
stopped. No account was signed in anywhere: every prompt was answered `Skip`/`Later`.

Driven by hand (tmux + `capture-pane` for every terminal surface) and by Playwright 1.65.1 chromium at 1280×900 and
390×844, collecting console errors, page errors, failed requests and responses ≥ 400 on every page.

## Blockers / Major

| #   | Step                                                                            | What happened (verbatim, trimmed)                                                                                                                                                                                                                                                            | What a user expects                                                                    | Severity | Status |
| --- | ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | -------- | ------ |
| 1   | `mao setup` in a tmux PTY, `Skip (stop asking)` on `Pick a default model` + `Choose what agents may do unasked` | `setup complete; 7 recommended steps left (\`mao setup\` on a terminal offers them)` / `EXIT=0` — with `agent-loop.defaultModel` unset and `approvals.mode` unset. Piped: `--skip harness/default-model --skip harness/approvals` then `mao setup` → `◻ harness/model-source  Connect a model` / `EXIT=0` | Skipping a *required* step leaves it owed: the quick start says both modes "exit non-zero while anything required is left" | high     | fixed — `4abcd9a0` |
| 2   | `mao serve` on a fresh home with 5 required steps left, open the printed link    | no `#onboarding` element on the page: `{"card": null, "host": null}`; the landing shows only `Threads / New thread / Commands`. Same at 390.                                                                                                                                                  | The first-run checklist on the empty page (VISION §2.13, `docs/catalog/starters.md` §3) | high     | open — see limits      |
| 3   | `mao setup --web` from the **release** binary (the command the installer prints) | the page says `this build carries no catalog` / `run node --run docs:build, then rebuild the setup app`, and its Built-in plugins step shows `find a built-in` … `no built-in matches` / `Clear the filter to see every built-in again` with nothing typed | A release user walks the page it shipped with; a checkout build command is not their next step | high     | open — see limits      |

## Minor

| #   | Step                                                                    | What happened (verbatim, trimmed)                                                                                                                                                    | What a user expects                                            | Severity | Status |
| --- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------- | -------- | ------ |
| 4   | `mao setup` in a PTY, read any step's prose                             | printed unwrapped, so a 100-column terminal breaks mid-word and drops the 2-space indent: `A thre` / `ad or project can tighten it later.`, `MAOCODE_SECRET_<AL` / `IAS>`, `serve o` / `n 127.0.0.1`; a copyable command splits: `… "apiKey":"` / `secret:ANTHROPIC_KEY"}]}'` | The walk wraps its own prose, with a hanging indent, like the rest of the CLI's help output | medium   | open    |
| 5   | end of the walk on a terminal (`Later` on both required steps)          | `error: setup is not complete: 2 required steps left` / `hint: Do the next one: … Run \`mao setup\` on a terminal to be walked through them in order, or \`mao --json setup\` for the whole list.` | A run that just walked the steps says how to continue here     | medium   | fixed — `1c99b7a4` |
| 6   | `mao --json setup` in a fresh `HOME` (no CLI installed)                 | `"id": "adopt-logins", "status": "done", "hint": "Claude Code, Codex, OpenCode or Copilot CLI profiles were found: adopt them as accounts."` — and `✓` for that step, `✓ Turn on the runtime of your signed-in subscription`, `✓ Run turns on your subscription`, on a machine with none | Data that says what it saw; a `✓` that means "nothing to do" says so | medium   | open — see limits      |
| 7   | `? Use this model?` at the `Pick a default model` step                  | the prompt is the action's label; the model under offer (`offline/default`) appears only in the `or:` line above it                                                                    | The prompt names the value it will write                       | low      | open    |
| 8   | `mao setup --web` → Review and apply                                    | the step prints the bridge's raw result: `{"applied": false, "mode": "merge", "changes": [], … "hint": "Nothing was written. 0 changes would apply: re-run with apply and confirm (\`mao config import <file> --apply --yes\`)."}`; `review the exact change` re-renders the same thing              | A person reads what changes, not a JSON envelope naming a file that was never written | low      | open — see limits      |
| 9   | `curl … \| sh` (release installer) vs the checkout's `install.sh`       | published copy prints `>> ~/.profile` for `SHELL=/bin/bash`, where main's prints `>> ~/.bashrc`; `diff` shows only that hunk missing                                                | The hint names a file the shell reads                          | low      | open (release lag)     |
| 10  | `mao doctor`                                                           | `→ Make the keyring usable so keys stop living in a plain file: … then retry..`                                                                                                       | One full stop                                                   | low      | open    |

## Checked and NOT a problem

- The installer itself: real one-liner into a scratch prefix, `SHA256 ok`, refuses nothing it should, re-run is the
  update path (`mao 0.0.2 is already installed … nothing to download`), and it never wrote outside `$MAO_INSTALL_DIR`.
- `mao setup` piped: exit 1 while required steps are left, one step and its copyable action on stdout
  (`next: mao config set agent-loop.defaultModel offline/default`), the error on stderr — the doc's contract.
- `mao setup --yes --json`: completes, creates the first thread, picks profile `minimal`, leaves the recommended steps,
  exit 0; progress on stderr, JSON on stdout.
- `mao setup` with `--skip`/`--unskip` of a name that does not exist: `error: there is no setup step harness/nope` +
  hint, exit 1; a malformed key exits 2.
- `mao -p "…"` with no model account: the offline demo answers and names the fix. `mao accounts list`: empty state with
  the next command. `mao` piped prints its help.
- `mao plugins add <checkout>/docs/guide/hello-plugin` piped: installs `hello 1.0.0`, writes `plugins.lock.json`,
  `config.json` and `generation 3: +hello`; `mao plugins add hello` exits 1 with a hint instead of guessing a registry.
- Web UI, fresh home: send the first message with no model — it answers (`No model account is set up yet, so this is
  the offline fallback answering. Run mao setup to adopt a login…`), no `AgentModelMissing`.
- Web page at 1280 and 390: all four streams empty (`logs []`), `scrollWidth == clientWidth`, no interactive target
  under 44 px.
- `mao setup --web`: the five-step wizard plus the `Logins already here` step once a `$HOME/.claude` exists; 390 px
  clean, no target under 44 px; the one 404 is `/catalog.json` in a checkout built without `docs:build`.
- `mao doctor` on the scratch home: exit 0, `worst: warn`, every warning carries a command.

## What worked (do not regress)

- Install → `mao setup --web` in one line: the installer's printed `next:` command starts a working page (bootstrap
  token traded for an `HttpOnly` session, `410` on a reused token with a clear sentence).
- The wizard walks, resumes, and its step list is honest about optional steps: `◻ Connect a model (optional)`.
- Numbers: wizard first paint 6-8 s to the first prompt on this box (cold, node bundle); `mao setup` piped 1.1 s;
  `mao --json setup` ~1 s; `mao doctor` ~2 s; setup page first paint under 1.5 s; web landing 4 s to `connected`.

## Open question I could not settle

The first-run card is gated on `served === false` (`empty-actions.ts`, `showsOnboarding`), and every browser visit is
served by `mao serve` — so the card is unreachable in the only way the quick start documents opening the page. Either
the gate is meant for an embedded/desktop viewer that does not exist yet, or it should narrow to a *remote* bind
(`server.host` not loopback). The check that settles it: on a scratch home with setup incomplete, `mao serve` on
127.0.0.1 and count `#onboarding` — one run says which sentence `docs/catalog/starters.md` still wants.

## Fixes landed

| Finding | Change id                                | Commit     | What changed                                                                                                 | Failing-first test                                                                    |
| ------- | ---------------------------------------- | ---------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------- |
| 1       | `gk20-quality-setup` (this branch)       | `4abcd9a0` | `requiredLeft` counts a required step that was skipped, so the run exits 1 and names `mao setup --unskip <key>` (its own command in the hint); `nextStep` names the same action | `apps/cli/test/setup.test.ts` — "a skipped required step still leaves setup incomplete…" |
| 5       | `gk20-quality-setup` (this branch)       | `1c99b7a4` | `incomplete(report, 'terminal' \| 'pipe')`: a terminal is told to run `mao setup` again, a pipe keeps the walk sentence | `apps/cli/test/setup-pty.system.test.ts` (new)                                         |

Gates on this branch: `node --run typecheck` (affected: 4 of 172 packages) · `node --run lint` (0 errors, 1050 warnings
within caps) · `node --run fmt:check` · `node --run regen -- --check` (every generated file current) ·
`node --run features:check` (exit 0, the same 291 pre-existing gaps) ·
`pnpm exec vitest run apps/cli/test/setup.test.ts apps/cli/test/setup-pty.system.test.ts apps/cli/test/setup-web.test.ts`
→ 20 passed, 1 skipped.

## Limits — what this session did not fix, and why

Own for K20 is this report plus fix files that no other K order or open branch holds. Three of the findings above sit
in files that are taken:

1. Finding 2 — `apps/web/src/web/main.ts` and `apps/web/src/web/empty-actions.ts` are held by the Effect UI 3b/4
   branch, and the `served` gate is a decision recorded by the remote session (QA remote #6). Owner: the Effect UI
   branch; the gate needs a plan line before it moves.
2. Finding 3 — `apps/setup/src/wizard.ts:200` (the "carries no catalog" notice) is held by `gi3-setup-accounts`; the
   other half is the release build, `.github/workflows/release-cli.yml`, owned by the CI surface.
3. Finding 6 — `packages/capability-builtins/src/builtins.ts:417` (the `adopt-logins` / `agent-runtimes` hints) is held
   by `a1-thin-fix`, `g1-os-sandbox`, `gf1-protocol-layer` and `gh4-a2-end-to-end`. The fix is one sentence per step,
   chosen from what `accounts.detect` answered.
4. Finding 8 needs `apps/setup/src/main.ts` (also `gi3-setup-accounts`).
5. Finding 4 (unwrapped prose) is inside Own (`apps/cli/src/commands/setup.ts`) but is not a two-line fix: the walk
   needs the terminal width (`Terminal.columns`, already in the CLI runtime) and a hanging-indent wrap for `hint` and
   the closing summary. Left as the next cheap chunk for this file.
6. `.agents/skills/quality-session/references/last-sessions.md` is not in this order's Own, so its session row is not
   added here; the lead applies it with the land (`2026-11-29 · setup/onboarding · Linux · plans/work/quality-k-setup.md
   · 4abcd9a0..1c99b7a4`).
7. Evidence images (`qa-setup-shots/*.png`: `setup-app-1280`, `setup-app-390`, `setup-step-1..5`, `web-firstrun-1280`,
   `web-firstrun-390`, `web-first-message-1280`, `web-first-message-390`) live in the machine-local scratch tree
   `$HOME/qa-k20/shots/`; Own has no image path, so the frames are transcribed into this report instead.
