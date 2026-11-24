# @maocode/verification

The checks that cannot be part of `pnpm test`: they need a real provider key, a real provider CLI with a subscription, a
real LSP server, a browser bundler, a second process, or a cloud account. Each one closes a row of
[plans/17-verification-debt.md](../plans/17-verification-debt.md), which holds every claim this repository makes that no
test proves.

```sh
pnpm run verify:periodic                # run every check that this machine can run
pnpm run verify:periodic --dry          # list them and the reason each would skip; runs nothing, writes nothing
pnpm run verify:periodic --only 'sdk.*,agents/*'
pnpm run verify:periodic --only ai-accounts/codex-quota --json
```

Never part of `pnpm test`, `pnpm run test:system` or `pnpm run test:acceptance`: a run may spend tokens, a subscription
or minutes of machine time.

## How a check works

1. **It declares what it requires** (`verification/src/check.ts`, `Requirement`): environment variables (named, never
   printed), binaries on `PATH` or in `node_modules/.bin`, the platforms it makes sense on, and a note saying what no
   probe can see ("a signed-in CLI", "a second machine").
2. **A missing requirement is a skip with the reason**, not a failure. The reason lands in the report: `DEEPSEEK_API_KEY
   is not set`, `codex is not on PATH`, `runs on darwin only (this is linux)`.
3. **It runs, and asserts on real output**: an exit code, a part in a stream, a `known` quota reading, a test file that
   reported a passing test. No mocks; every check spawns or dials the real thing.
4. **The result is written twice**: `results/<date>.json` (one `Report`, the same shape every run) and
   `results/<date>.md` (the summary table, the evidence, and the skip reasons). A failed check exits non-zero.
5. A **skipped check is not evidence**. It stays in the debt ledger until a machine with the requirement runs it; the
   markdown summary says so.

Results are gitignored: they name a machine and a date, not a decision. The decision is the ledger row and the check.

## Checks

| Check                                   | Needs                                                                                                      | Spends  | Ledger | What it proves                                                                                                                                                                                |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------- | ------- | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `models/deepseek-flash`                 | `DEEPSEEK_API_KEY`                                                                                         | tokens  | M1     | A real DeepSeek V4.1 flash turn streams parts, a tool call and recorded usage (`plugins/models/smoke.ts`)                                                                                     |
| `models/anthropic-haiku`                | `ANTHROPIC_API_KEY`                                                                                        | tokens  | M2     | The same on `anthropic/claude-haiku-4-5`                                                                                                                                                      |
| `clis/claude-probe`                     | `claude` on PATH, signed in                                                                                | tokens  | C1     | `claude -p … --model claude-haiku-4-5` answers `pong`                                                                                                                                         |
| `clis/codex-probe`                      | `codex` on PATH, signed in                                                                                 | tokens  | C2     | `codex exec --sandbox read-only` answers `pong` in a temp directory                                                                                                                           |
| `agent-runtimes/claude-turn`            | `claude` on PATH, signed in                                                                                | tokens  | C3     | A whole thread turn on the real Claude Code CLI reaches `completed` (`plugins/agent-runtimes/smoke.ts`)                                                                                       |
| `ai-accounts/claude-quota`              | `claude`, `MAOCODE_SMOKE_CLAUDE_PROFILE`                                                                   | tokens  | A2     | Claude Code reports real session/weekly windows (`"state": "known"`)                                                                                                                          |
| `ai-accounts/codex-quota`               | `codex`, `MAOCODE_SMOKE_CODEX_PROFILE`                                                                     | tokens  | A3     | Codex's app-server probe reports a real quota reading                                                                                                                                         |
| `agents/remote-events`                  | nothing (the models are scripted)                                                                          | none    | R1     | A remote SDK client receives live `agent.events` for a turn over the WebSocket transport                                                                                                      |
| `code-intel/tsrs`                       | `tsrs` (in `node_modules/.bin`), `pnpm`                                                                    | machine | L1     | A real `tsrs --lsp` server reports a type error introduced by an edit                                                                                                                         |
| `code-intel/typescript-language-server` | `typescript-language-server`, `pnpm`                                                                       | machine | L2     | The same with the reference TypeScript server                                                                                                                                                 |
| `codemode/network-isolation`            | macOS, `sandbox-exec`                                                                                      | machine | E1     | The same loopback connect is `ECONNREFUSED` without the wrapper and `EPERM` under `(deny network*)`                                                                                           |
| `sdk/browser-bundle`                    | nothing (rolldown is a dependency)                                                                         | machine | S1     | `@maocode/sdk/client` bundles for the browser: one chunk, no `node:` builtin, no `process.env`, under the size cap                                                                            |
| `web-tools/brave-search`                | `MAOCODE_SECRET_BRAVE`                                                                                     | tokens  | WT1    | A real Brave query through `web.search` returns normalized hits (`plugins/web-tools`)                                                                                                         |
| `web-tools/fetch-public`                | network                                                                                                    | none    | WT2    | `web.fetch` reads example.com through real DNS and the address guard; `localhost` is refused                                                                                                  |
| `fleet/loopback-two-processes`          | `pnpm`, `jj`, `git`                                                                                        | machine | F1     | Acceptance 9 and 10: two real processes over loopback share a thread and a shard (the stand-in for two machines)                                                                              |
| `compute/docker-real`                   | `docker` daemon, `pnpm`                                                                                    | machine | CP1    | A real container worker joins through host.docker.internal, runs a command and is removed on release                                                                                          |
| `compute/ssh-real`                      | `MAOCODE_VERIFY_SSH_TARGET` or `MULTI_HOST_SSH_TARGET`, `ssh`, `scp`                                       | machine | CP2    | A bundled worker on a real host over ssh joins, runs `fleet.run` there and is removed (the Raspberry Pi: `raspberrypi@raspberrypi.local`)                                                     |
| `compute/hetzner-real`                  | `MAOCODE_VERIFY_SPEND=1`, `MAOCODE_SECRET_HCLOUD_TOKEN`, `MAOCODE_VERIFY_PUBLIC_HOST`                      | machine | CP3    | A real cx23 server boots, enrolls, runs a command and is deleted in a finalizer; spends about €0.01                                                                                           |
| `compute/microvm-lifecycle`             | `MAOCODE_VERIFY_FC_TARGET` (else the CP2 target), `ssh`, `scp`; KVM, Node 22+, user namespaces on the host | machine | CP6    | Gated on ≥1 GB memory, ≥3 GB disk, low load; a rootless Firecracker microVM under `~/.cache/maocode-fc-check` enrolls, runs `fleet.run`, is released; everything removed, 0 leftovers checked |
| `compute/microvm-real`                  | `MAOCODE_VERIFY_MICROVM_HOSTS` (`name=user@host,…`), else the CP2 target and `VPS_DEPLOY_HOST`; `ssh`      | machine | CP5    | Read-only probe of your own hosts: OS, KVM, engines, and the engine/isolation `--provider microvm` would choose; installs and starts nothing                                                  |
| `deploy/cloudflare-plan`                | `CLOUDFLARE_API_TOKEN`, `pnpm`                                                                             | machine | D1     | `alchemy plan` resolves the Worker and Durable Object against the real API (creates nothing)                                                                                                  |
| `deploy/vps-plan`                       | `MAOCODE_VPS_HOST`, `pnpm`                                                                                 | machine | D2     | `alchemy plan` resolves the VPS stack against the real host (creates nothing)                                                                                                                 |

## Adding a check

1. Create `verification/src/checks/<topic>.ts` exporting a `Check` (`src/check.ts`): `id` (`<topic>/<slug>`), `title`,
   `cost` (`none` | `tokens` | `machine`), `requires`, the `ledger` row it closes, and `run`.
2. `run` gets a `CheckContext` (`repoRoot`, `env`, `platform`) and returns `Effect<CheckResult, CheckFailure, CheckServices>`
   with `FileSystem`, `Path`, a `ChildProcessSpawner` and a `Scope`. Use `runCommand` (`src/command.ts`) for a process,
   `tempDirectory` for scratch space, `passed` / `requireThat` for the assertions, and fail with `CheckFailure` (message,
   optional `hint` and `evidence`).
3. Register it in `verification/src/checks/index.ts` and add the row to the table above and to the ledger.
4. `node verification/src/main.ts --dry --only <id>` must show it as `would run` or with the exact missing requirement;
   then `--only <id>` for real.

A check must not depend on `test/` files unless it names the file and asserts a passing test, and it must never assert on
a fixed sleep: wait on a line, a signal or a reading.

## Files

| File                  | What                                                                                                             |
| --------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `src/main.ts`         | The CLI: `--dry`, `--only`, `--out`, `--timeout-ms`, `--json`; sequential so token spend is predictable          |
| `src/check.ts`        | `Check`, `Requirement`, `CheckResult`, `CheckFailure`, `passed`/`failed`/`skipped`, `requireThat`                |
| `src/command.ts`      | `runCommand` (inherited environment, killed on scope close), `findBinary`, `tempDirectory`, `process.env` access |
| `src/requirements.ts` | Why a check would skip: one line per missing variable, binary or platform                                        |
| `src/report.ts`       | The `Report`, `results/<date>.json` and its markdown summary                                                     |
| `src/checks/*`        | One module per topic; `index.ts` holds the order the report lists                                                |
