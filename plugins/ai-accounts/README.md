# @maocode/ai-accounts

Several AI accounts per provider, the way t3code and `@dshfiles/ai-accounts` run them: Claude Pro/Max/Team, ChatGPT/Codex
Plus/Pro, OpenCode Go, GitHub Copilot subscriptions and plain API keys, on this machine or on a fleet worker. Each turn
or model call picks an account through a strategy, skips signed-out and exhausted ones, and falls back to the next
account when a provider refuses one for quota.

**Subscriptions are only ever used through the provider's official CLI** (golden rule 7). Every subscription account
is an isolated CLI profile directory, selected by environment variables. maocode never reads, copies or prints the
tokens inside it; status and quota come from the CLI's own commands. API-key accounts store a `secret:ALIAS`
reference, resolved server-side.

## What it provides

| Export                                                                     | What                                                                                                                                                                                                                                                             |
| -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `aiAccountsPlugin(options?)`                                               | The accounts plugin: SQLite tables, the `accounts.*` operations, the built-in strategies, and the `agent.external.account` seam that agent-runtimes calls. Setup needs `SqlClient`, `FileSystem`, `Path`, `ChildProcessSpawner`; `Secrets` (models) is optional. |
| `aiAccountsModelsPlugin()`                                                 | Routes `models.invoke` through API-key accounts: `models.account` selects among them, a quota/credential refusal falls back to the next key, `models.list` marks those providers available. Load next to `modelsPlugin`.                                         |
| `AiAccountsOptions`                                                        | Plugin options (Schema): `profilesRoot`, `strategy`, `probeOnSelect`, `statusTtlMs`, `quotaTtlMs`, `exhaustedCooldownMs`, `cliTimeoutMs`, `loginTimeoutMs`, `cli` (binary override per kind), `agents` (agent id → kind).                                        |
| `accounts*` operations, `Account`, `AuthStatus`, `Quota`, `QuotaWindow`, … | Contracts (also at `@maocode/ai-accounts/contracts`).                                                                                                                                                                                                            |
| `profileEnvironment(kind, dir)`                                            | The variables that select a CLI profile (paths only; `null` removes an inherited credential variable).                                                                                                                                                           |

### Operations

| Operation                                                | Kind             | What                                                                                                                                                                                                                                            |
| -------------------------------------------------------- | ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `accounts.list`                                          | query            | Accounts with their last recorded auth status and quota. Runs no CLI.                                                                                                                                                                           |
| `accounts.add`                                           | mutation         | Adds an account. Subscription kinds get `<profilesRoot>/<kind>/<id>` created with mode 0700, or adopt an existing `profileDir`; remote hosts create it through `fleet.run`.                                                                     |
| `accounts.login`                                         | mutation         | `instructions` (default): the official command, its environment and one copyable shell line. `interactive`: runs it on this terminal, then checks the status.                                                                                   |
| `accounts.status`                                        | query            | Asks the CLI (`claude auth status --json`, `codex login status`, `opencode auth list --standalone`) or resolves the API key's secret. Copilot: `unknown` (no status command).                                                                   |
| `accounts.quota`                                         | query            | Claude: the `get_usage` control request over `claude -p --input-format stream-json` (session, weekly, model-scoped windows, extra usage). Codex: app-server `account/rateLimits/read`. Others: `unknown` with the reason. No prompt, no tokens. |
| `accounts.enable`                                        | mutation         | Routing may use the account again.                                                                                                                                                                                                              |
| `accounts.disable`                                       | mutation         | Routing skips the account; profile, login and history stay.                                                                                                                                                                                     |
| `accounts.remove`                                        | mutation         | Requires `confirm: true`. `deleteProfile: true` deletes a profile maocode created (never an adopted one).                                                                                                                                       |
| `accounts.markRefused`                                   | mutation         | A provider refused the account: `quota` (skipped until the fullest window resets, else the cool-down) or `auth` (skipped until a status check sees it signed in).                                                                               |
| `accounts.select`                                        | query            | Filters (kind, provider, host, labels, exclude), skips disabled/signed-out/exhausted accounts, ranks the rest, records the choice (round-robin, sticky).                                                                                        |
| `accounts.rank`                                          | query            | One `impl` per strategy, matched by name: `priority`, `most-remaining`, `round-robin`, `sticky`. Plugins add strategies with another matched impl.                                                                                              |
| `agent.external.account`, `agent.external.accountFailed` | query / mutation | Registered here, defined by agent-runtimes: the account (and profile environment) a Claude Code / Codex turn runs as, and the refusal report that moves the next attempt to another account.                                                    |

## Use

```ts
import { aiAccountsModelsPlugin, aiAccountsPlugin, accountsAdd, accountsLogin, accountsQuota } from '@maocode/ai-accounts'

// plugins: [modelsPlugin(), claudeCodeRuntime(), aiAccountsPlugin({ strategy: 'most-remaining' }), aiAccountsModelsPlugin()]
const work = yield * kernel.invoke(accountsAdd, { kind: 'claude', displayName: 'Claude Max (work)' })
const login = yield * kernel.invoke(accountsLogin, { account: work.id })
// login.shell: env -u ANTHROPIC_API_KEY … CLAUDE_CONFIG_DIR=~/.maocode/ai-accounts/profiles/claude/claude-1 claude auth login
yield * kernel.invoke(accountsQuota, { account: work.id }) // { windows: [Session 37%, Weekly 23%, …], remainingPercent: 63 }
yield * kernel.invoke(accountsAdd, { kind: 'api', provider: 'deepseek', secret: 'secret:DEEPSEEK_KEY' })
// Now every `agent.run` with agent 'claude-code' runs as a selected Claude account, and deepseek/* model calls as a selected key.
```

## How routing works

1. `accounts.select` lists the accounts of the kind on the host (`local` by default: a local CLI turn needs a local
   profile), drops disabled, excluded, signed-out (`auth.state === 'unauthenticated'`) and exhausted ones, and asks
   `accounts.rank` with the configured strategy. `unknown` auth and quota are usable: Copilot has no status command and
   OpenCode/Copilot expose no quota.
2. Status and quota are what `accounts.status`/`accounts.quota` and runtime refusals recorded. `probeOnSelect: true`
   refreshes stale readings (older than `statusTtlMs`/`quotaTtlMs`) on select; it spends CLI process starts, so it is off
   by default.
3. An account is exhausted when a plan window (session, weekly, monthly; never a model-scoped one) is at 100% and the
   user did not allow billed extra usage (`allowExtraUsage`, default false), until that window's reset; or when a runtime
   reported a quota refusal, until the fullest window's reset, else `exhaustedCooldownMs` (15 minutes). It lifts by itself.
4. External turns: agent-runtimes asks `agent.external.account` for a lease (`{ account, environment }`), spawns the CLI
   with that environment, and on a quota or sign-in refusal _before any output_ reports `agent.external.accountFailed`
   and retries with the next account (`accountAttempts`, default 3). A CLI session lives in the profile that created it:
   the session marker records the account, and a turn on another account starts a fresh session. With no account of the
   kind configured the CLI keeps its own default login, as before.
5. Model calls: `aiAccountsModelsPlugin` pins `request.account`; a `quota`/`auth` `ModelError` before the first part
   records the refusal and tries the next key, inside the models fallback chain (every key of a model before another
   model).

## Design decisions

1. **Official CLI only, per-profile environment.** Ported from `@dshfiles/ai-accounts` (private homes per account,
   `claude auth status` with a removed `ANTHROPIC_API_KEY`) and t3code (`CLAUDE_CONFIG_DIR`/`CODEX_HOME` per provider
   instance, Claude `get_usage`, Codex `account/rateLimits/read`). dshfiles' Claude quota read called
   `/api/oauth/usage` with the token from the CLI's files; that path is dropped: the CLI's own `get_usage` control
   request returns the same windows without maocode touching the token (verified against claude 2.1.314).
2. **Inherited credentials are removed, not overridden.** `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`,
   `CLAUDE_CODE_OAUTH_TOKEN`, `COPILOT_GITHUB_TOKEN`, `GH_TOKEN`, `GITHUB_TOKEN` would win over the profile and bill
   something else; the child environment drops them.
3. **OpenCode runs `--standalone`.** OpenCode 2 talks to one shared background service by default, which answers for
   its own state, not the profile's; with `--standalone` and per-profile XDG dirs a fresh profile answers "No
   authenticated integrations" in under a second (measured), without it the call hung past 30 s.
4. **One routing contract, strategies as contributions.** `accounts.rank` is matched by strategy name, so a new strategy
   is one `impl`; an unknown name fails with the list of built-ins.
5. **Seams owned by the consumers.** agent-runtimes defines `agent.external.account(Failed)` and models defines
   `models.account`; this package fills them. Without it both behave exactly as before.
6. **CLI output never leaves the runner.** Errors carry the binary, exit code and a hint, never stdout or stderr (they
   can hold e-mail addresses or account ids). Spans carry binary, arg count and worker id only.
7. **Extra usage is read, never toggled.** No CLI offers a sanctioned switch ([plans/09-decisions.md](../../plans/09-decisions.md)).

## Tests

`pnpm exec vitest run plugins/ai-accounts` — no real CLI runs. `test/fixtures/fake-cli.mjs` answers the exact commands
(auth status, login status, auth list, `get_usage`, app-server rate limits) per profile, keyed by the profile directory
it receives through the environment, so a correct answer proves the isolation.

1. `test/drivers.test.ts`: profile environments and shell lines; status parsing for each CLI (including the real
   claude 2.1.314 signed-out shape); `get_usage` and app-server replies to windows, extra usage and honest `unknown`;
   the four strategies.
2. `test/accounts.test.ts`: 0700 profile creation, API-key validation (a pasted key is rejected and never echoed),
   duplicates, enable/disable, `confirm`-gated removal that deletes only owned profiles, every strategy, quota refusal
   lifting with `TestClock`, sign-in refusal, labels/hosts, the agent-runtimes lease and refusal, and no API key in any
   output, error or span.
3. `test/models-routing.test.ts`: a provider refusing one key for quota falls back to the next and records the
   exhaustion; all keys refused gives one `ModelError` with the way out; `models.list` availability; a pinned account.
4. `test/cli.system.test.ts` (real processes): per-profile status for claude, codex, opencode and copilot; quota for
   Claude and Codex; spent windows and `allowExtraUsage`; `probeOnSelect`; login instructions and interactive login;
   a missing binary; a remote account through a stand-in `fleet.run`.

The other half of the seam is covered in `plugins/agent-runtimes/test/accounts.system.test.ts` (a real turn falls back
from an exhausted profile to the next, resumes only within the same account) and `plugins/models/test/models.test.ts`
(`models.account`).

Opt-in smoke against the real CLIs (no prompt is sent, no tokens spent), recorded in [evidence/smoke.txt](evidence/smoke.txt):

```sh
MAOCODE_SMOKE_ACCOUNTS=1 node plugins/ai-accounts/smoke.ts
# optional: MAOCODE_SMOKE_CLAUDE_PROFILE=~/.claude MAOCODE_SMOKE_CODEX_PROFILE=~/.codex
```

## Open

1. **Remote quota and remote turns.** Remote accounts get status and login instructions through `fleet.run`; quota
   reads keep the CLI's stdin open, which `fleet.run` cannot, so they report `unknown`. External turns run locally, so
   `agent.external.account` only leases `local` accounts. Running a CLI turn on the worker that holds the profile needs
   a fleet "run with stdin/stream" operation.
2. **Copilot status and quota.** The Copilot CLI has no non-interactive status or usage command; both stay `unknown`.
   Copilot stores its token in the system keychain, possibly shared across `COPILOT_HOME`s: two Copilot accounts on one
   machine may not be isolated (unverified).
3. **OpenCode quota.** No CLI command exposes OpenCode Go windows; `unknown`.
4. **Device-code login in the background.** `accounts.login` returns the command or runs it on this terminal; capturing
   `codex login --device-auth` / `copilot login --device-code` URLs for a phone UI needs a long-lived login job.
5. **Codex quota against a real login is unverified here.** The app-server framing is verified against codex 0.159.2
   on a fresh profile (it answers `authentication required`); on the signed-in `~/.codex` of the development machine the
   app-server failed to open its state database, independent of maocode.
6. **No `accounts.update`.** Priority, labels, display name and `allowExtraUsage` are set at `accounts.add`; change them
   by removing and re-adding (the profile can be adopted back with `profileDir`).
7. **Process-local leases.** Selection is a read-then-record per call; two processes on one database can pick the same
   account concurrently (no semaphore yet, plans/06 capacity pools).
8. **Refusal classification is textual.** agent-runtimes recognizes quota/sign-in refusals by message patterns
   (`usage limit`, `rate limit`, `not logged in`, …); a CLI that words them differently fails the turn instead of
   falling back.
