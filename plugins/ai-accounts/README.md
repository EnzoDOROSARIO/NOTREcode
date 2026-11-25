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

| Export                                                                     | What                                                                                                                                                                                                                                                                                                                                         |
| -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `aiAccountsPlugin(options?)`                                               | The accounts plugin: SQLite tables, the `accounts.*` operations, the built-in strategies, and the `agent.external.account` seam that agent-runtimes calls. Setup needs `SqlClient`, `FileSystem`, `Path`, `ChildProcessSpawner`; `Secrets` (models) is optional.                                                                             |
| `aiAccountsModelsPlugin()`                                                 | Routes `models.invoke` through API-key accounts: `models.account` selects among them, a quota/credential refusal falls back to the next key, `models.list` marks those providers available. Loaded by the `ai-accounts` built-in next to `aiAccountsPlugin`; without the models plugin it contributes nothing.                               |
| `AiAccountsOptions` (also `@maocode/ai-accounts/options`, Schema only)     | Plugin options (Schema): `profilesRoot`, `strategy`, `probeOnSelect`, `probeDeadlineMs`, `statusTtlMs`, `quotaTtlMs`, `refreshIntervalMs`, `exhaustedCooldownMs`, `cliTimeoutMs`, `loginTimeoutMs`, `cli` (binary override per kind), `agents` (agent id → kind), `remoteTurns` (lease accounts whose profile lives on a fleet worker; off). |
| `accounts*` operations, `Account`, `AuthStatus`, `Quota`, `QuotaWindow`, … | Contracts (also at `@maocode/ai-accounts/contracts`).                                                                                                                                                                                                                                                                                        |
| `profileEnvironment(kind, dir)`                                            | The variables that select a CLI profile (paths only; `null` removes an inherited credential variable).                                                                                                                                                                                                                                       |

### Operations

| Operation                                                | Kind             | What                                                                                                                                                                                                                                                                                                                                                          |
| -------------------------------------------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `accounts.list`                                          | query            | Accounts with their last recorded auth status and quota. Runs no CLI.                                                                                                                                                                                                                                                                                         |
| `accounts.detect`                                        | query            | The official CLI logins already on this machine: each CLI's default profile directory that exists (`CLAUDE_CONFIG_DIR` or `~/.claude`, `CODEX_HOME` or `~/.codex`, `$XDG_DATA_HOME/opencode`, `COPILOT_HOME` or `~/.copilot`), and the account using it. Only existence is checked: no file is opened. The `gh copilot` extension is reported, not adoptable. |
| `accounts.adopt`                                         | mutation         | One account (`<kind>-default`, label `adopted`) per detected login nobody uses yet, on the CLI's own profile; never owned, so `accounts.remove` never deletes it. The `ai-accounts/adopt-logins` step of `mao setup` and the first-run checklist.                                                                                                             |
| `accounts.add`                                           | mutation         | Adds an account. Subscription kinds get `<profilesRoot>/<kind>/<id>` created with mode 0700, or adopt an existing `profileDir`; remote hosts create it through `fleet.run`.                                                                                                                                                                                   |
| `accounts.login`                                         | mutation         | `instructions` (default): the official command, its environment and one copyable shell line. `interactive`: runs it on this terminal, then checks the status.                                                                                                                                                                                                 |
| `accounts.status`                                        | query            | Asks the CLI (`claude auth status --json`, `codex login status`, `opencode auth list --standalone`) or resolves the API key's secret. Copilot: `unknown` (no status command).                                                                                                                                                                                 |
| `accounts.quota`                                         | query            | Claude: the `get_usage` control request over `claude -p --input-format stream-json` (session, weekly, model-scoped windows, extra usage). Codex: app-server `account/rateLimits/read`. Others: `unknown` with the reason. No prompt, no tokens.                                                                                                               |
| `accounts.enable`                                        | mutation         | Routing may use the account again.                                                                                                                                                                                                                                                                                                                            |
| `accounts.disable`                                       | mutation         | Routing skips the account; profile, login and history stay.                                                                                                                                                                                                                                                                                                   |
| `accounts.remove`                                        | mutation         | Requires `confirm: true`. `deleteProfile: true` deletes a profile maocode created (never an adopted one).                                                                                                                                                                                                                                                     |
| `accounts.markRefused`                                   | mutation         | A provider refused the account: `quota` (skipped until the fullest window resets, else the cool-down) or `auth` (skipped until a status check sees it signed in).                                                                                                                                                                                             |
| `accounts.observeRateLimits`                             | mutation         | Windows a CLI reported during a turn, merged into the last reading as a fresh one: a rejected plan window exhausts the account until its reset, an admitted turn lifts a runtime cool-down. No process.                                                                                                                                                       |
| `accounts.refresh`                                       | query            | Re-reads stale accounts (status, quota) through their CLIs, concurrently, one read per account at a time; returns the accounts with their readings.                                                                                                                                                                                                           |
| `accounts.select`                                        | query            | Filters (kind, provider, host, labels, exclude), skips disabled/signed-out/exhausted accounts, ranks the rest, records the choice (round-robin, sticky).                                                                                                                                                                                                      |
| `accounts.rank`                                          | query            | One `impl` per strategy, matched by name: `priority`, `most-remaining`, `round-robin`, `sticky`. Plugins add strategies with another matched impl.                                                                                                                                                                                                            |
| `agent.external.account`, `agent.external.accountFailed` | query / mutation | Registered here, defined by agent-runtimes: the account (and profile environment) a Claude Code / Codex turn runs as, and the refusal report that moves the next attempt to another account.                                                                                                                                                                  |
| `agent.external.rateLimits`                              | mutation         | Registered here, defined by agent-runtimes: a turn's rate-limit report, recorded through `accounts.observeRateLimits`.                                                                                                                                                                                                                                        |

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

## Subscriptions as the default route (`models.recommend`)

A subscription is not a model route: its turns run through the official CLI as an external agent (`claude-code`, `codex`, from `@maocode/agent-runtimes`). A `finalize` on `models.recommend` (`src/subscription-route.ts`) names the agents of enabled subscriptions their CLI reports signed in (a login never checked, such as one just adopted, is checked once with its own status command): `agents` when the runtime is loaded and the agent is not the default yet, `runtimesMissing` when it is not loaded, and why in `reason` (a subscription costs nothing per call, so it is the cheapest usable route). `mao setup` then turns the runtimes on (`ai-accounts/agent-runtimes`, `mao plugins enable agent-runtimes`) and makes the agent the default (`harness/subscription-agent`, `agent-loop.defaultAgent`). OpenCode and Copilot have no runtime, so they are never named. Dogfooding F7 ([plans/21-dogfood.md](../../plans/21-dogfood.md)).

## How routing works

1. `accounts.select` lists the accounts of the kind on the host (`local` by default: a local CLI turn needs a local
   profile), drops disabled, excluded, signed-out (`auth.state === 'unauthenticated'`) and exhausted ones, and asks
   `accounts.rank` with the configured strategy. `unknown` auth and quota are usable: Copilot has no status command and
   OpenCode/Copilot expose no quota.
2. Status and quota are what `accounts.status`/`accounts.quota`, turn reports and runtime refusals recorded; see
   [Keeping quota fresh](#keeping-quota-fresh).
3. An account is exhausted when a plan window (session, weekly, monthly; never a model-scoped one) is at 100% and the
   user did not allow billed extra usage (`allowExtraUsage`, default false), until that window's reset; or when a runtime
   reported a quota refusal, until the fullest window's reset, else `exhaustedCooldownMs` (15 minutes). It lifts by itself.
4. External turns: agent-runtimes asks `agent.external.account` for a lease (`{ account, environment, host }`), spawns
   the CLI with that environment (or streams it on `host` when the account's profile lives on a fleet worker, see
   [Turns on a remote worker](#turns-on-a-remote-worker)), and on a quota or sign-in refusal _before any output_ reports `agent.external.accountFailed`
   and retries with the next account (`accountAttempts`, default 3). A CLI session lives in the profile that created it:
   the session marker records the account, and a turn on another account starts a fresh session. With no account of the
   kind configured the CLI keeps its own default login, as before; so does an external agent the `agents` option does
   not map (a custom `externalAgentPlugin` such as `claude-hang`), through a `default`-strength unkeyed impl the keyed
   ones override (`test/accounts.test.ts`; without it the turn failed with `no implementation of agent.external.account
   applies`, `acceptance/test/08`).
5. Model calls: `aiAccountsModelsPlugin` pins `request.account`; a `quota`/`auth` `ModelError` before the first part
   records the refusal and tries the next key, inside the models fallback chain (every key of a model before another
   model).

## Turns on a remote worker

An account whose CLI profile lives on a fleet worker (`accounts.add { host: 'w1', profileDir }`) can run the turn there:
set `remoteTurns: true`. `agent.external.account` then leases the local accounts first and, when none is usable, asks each
worker host that holds a `kind` account for one; the lease carries `host`, and agent-runtimes streams the CLI on that
worker through `fleet.exec` (by id, so neither plugin imports the other). Nothing changes for an installation that leaves
the option off: a remote account is not leased, and with no local account the CLI keeps its own login.

The worker must be connected (`fleet.workers`) and run a maocode with `fleet.exec`; without the fleet plugin, or with a
worker disconnected, the turn fails with the way out. **The account's quota reading stays local:** `accounts.quota` runs
the CLI with its stdin open, which `fleet.run` cannot do, so a remote account still reports `unknown` (Open items).

## Keeping quota fresh

Cheapest source first ([plans/09-decisions.md](../../plans/09-decisions.md), "Account quota freshness"):

1. **Turn reports, free.** Claude Code prints a `rate_limit_event` on every turn (the binding window, its
   `unifiedWindows`, `allowed` / `allowed_warning` / `rejected`). agent-runtimes forwards it to
   `agent.external.rateLimits`; `accounts.observeRateLimits` merges it into the reading by window id, marks the account
   signed in, exhausts it on a rejected plan window until that reset, and lifts a runtime cool-down once a turn is
   admitted again. An account in active use never needs a probe. `codex exec --json` reports no rate limits, so Codex
   readings come only from the probe and refusals.
2. **Staleness.** A quota reading is stale after `quotaTtlMs` (5 minutes) or as soon as one of its plan windows resets;
   a status after `statusTtlMs` (5 minutes). An exhausted account is never re-read before its reset, and a signed-out
   one gets no quota read.
3. **Probe on select, bounded (`probeOnSelect`, default on).** `accounts.select` starts the reads its stale candidates
   need, concurrently (at most 4 processes), and waits at most `probeDeadlineMs` (2 s). Past it, routing uses the
   recorded readings (an unread account stays usable) and the reads finish in the plugin's scope, so the next select has
   them. Concurrent selects and `accounts.refresh` join the read already running instead of starting another. A usage
   read that answers proves the sign-in: one process per stale account, not two. Measured on macOS arm64 with claude
   2.1.314: `get_usage` answered in 1.5–1.75 s (three runs), `claude auth status` in 0.7 s.
4. **Background refresh (`refreshIntervalMs`, off).** Calls `accounts.refresh` for local accounts every interval, after
   a first full interval (a boot starts no process), so selects rarely wait. Off by default: it spends process starts
   while nobody routes.

Why probing on select is now on by default: it costs at most one CLI start per stale account per TTL and no tokens,
never more than the deadline in latency, and an account used for turns stays fresh for free. Without it, routing after
an idle period or a restart is blind: a spent account is found only by a refused turn, which costs a full CLI start too
and delays the answer. Set `probeOnSelect: false` to route only on recorded readings.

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
7. **An adopted default login keeps its home.** An account whose profile is a CLI's default directory runs the CLI without
   the variable that would move it (`CLAUDE_CONFIG_DIR`, the XDG roots, `CODEX_HOME`, `COPILOT_HOME`): Claude Code keys its
   macOS keychain entry by `CLAUDE_CONFIG_DIR`, so setting it, even to `~/.claude`, would look signed out, and OpenCode's
   default spans three XDG roots. Credential variables are still removed. Detection checks directory existence only
   (`src/detect.ts`), so adoption never reads a token.
8. **Extra usage is read, never toggled.** No CLI offers a sanctioned switch ([plans/09-decisions.md](../../plans/09-decisions.md)).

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
   output, error or span. Freshness: a turn report becomes the reading and the next select reads no CLI; merge by
   window; a rejected plan window exhausts until its reset (a model window never does) and an admitted turn lifts a
   cool-down; select re-reads only never-read, past-TTL or past-reset accounts, never exhausted ones;
   `probeOnSelect: false` and `accounts.refresh`; the background refresher is off by default and reads on its interval.
   The harness points every CLI at a missing binary, so no test can start a real one.
3. `test/detect.test.ts`: a temp `HOME` with fake `.claude`, `.codex`, `.local/share/opencode` (each holding a token
   file no output may echo) is detected, adopted once (`<kind>-default`), settled; the adopted Claude profile runs without
   `CLAUDE_CONFIG_DIR` but still unsets `ANTHROPIC_API_KEY`, OpenCode's default gets no XDG override, a private profile
   still moves its home; removal never deletes the CLI's profile; `CLAUDE_CONFIG_DIR` moves detection; the `gh copilot`
   extension is reported and skipped; an empty `HOME` is settled.
4. `test/models-routing.test.ts`: a provider refusing one key for quota falls back to the next and records the
   exhaustion; all keys refused gives one `ModelError` with the way out; `models.list` availability; a pinned account.
5. `test/cli.system.test.ts` (real processes): per-profile status for claude, codex, opencode and copilot; quota for
   Claude and Codex; spent windows and `allowExtraUsage`; `probeOnSelect`; one process per stale signed-in account and
   none within the TTL; a usage read slower than the deadline (the select routes on the recorded reading, the read lands
   later and a concurrent `accounts.refresh` joins it); login instructions and interactive login; a missing binary; a
   remote account through a stand-in `fleet.run`.

`test/accounts.test.ts` also covers remote turns: `remoteTurns` off (a remote-only account is not leased) and on (the
lease names the account, its profile environment and `host: 'w1'`; a local account still wins), and a refusal that names
every skipped account from every host.

The other half of the seam is covered in `plugins/agent-runtimes/test/accounts.system.test.ts` (a real turn falls back
from an exhausted profile to the next, resumes only within the same account, and each attempt's `rate_limit_event`
reaches `agent.external.rateLimits` for its account), `plugins/agent-runtimes/test/protocols.test.ts` (the recorded
event shape) and `plugins/models/test/models.test.ts` (`models.account`).

Opt-in smoke against the real CLIs (no prompt is sent, no tokens spent), recorded in [evidence/smoke.txt](evidence/smoke.txt):

```sh
MAOCODE_SMOKE_ACCOUNTS=1 node plugins/ai-accounts/smoke.ts
# optional: MAOCODE_SMOKE_CLAUDE_PROFILE=~/.claude MAOCODE_SMOKE_CODEX_PROFILE=~/.codex
```

## Open

1. **Remote quota reads.** Remote accounts get status and login instructions through `fleet.run`; quota reads keep the
   CLI's stdin open, which `fleet.run` cannot, so they report `unknown`. External turns do run on the worker that holds
   the profile (opt-in `remoteTurns`, through `fleet.exec`, which does stream and feed stdin); the quota exchange itself
   still goes through `fleet.run` and stays `unknown` until the CLI runner moves onto `fleet.exec` too.
2. **Copilot status and quota.** The Copilot CLI has no non-interactive status or usage command; both stay `unknown`.
   Copilot stores its token in the system keychain, possibly shared across `COPILOT_HOME`s: two Copilot accounts on one
   machine may not be isolated (unverified).
3. **OpenCode quota.** No CLI command exposes OpenCode Go windows; `unknown`.
4. **Device-code login in the background.** `accounts.login` returns the command or runs it on this terminal; capturing
   `codex login --device-auth` / `copilot login --device-code` URLs for a phone UI needs a long-lived login job.
5. **Codex readings are probe-only.** `codex exec --json` carries no rate limits (its `ThreadEvent`s have none); the
   app-server's `account/rateLimits/updated` notification would, if turns ran through `codex app-server`.
6. **Codex quota against a real login is unverified here.** The app-server framing is verified against codex 0.159.2
   on a fresh profile (it answers `authentication required`); on the signed-in `~/.codex` of the development machine the
   app-server failed to open its state database, independent of maocode.
7. **No `accounts.update`.** Priority, labels, display name and `allowExtraUsage` are set at `accounts.add`; change them
   by removing and re-adding (the profile can be adopted back with `profileDir`).
8. **Process-local leases and reads.** In-flight reads are shared per process only. Selection is a read-then-record per call; two processes on one database can pick the same
   account concurrently (no semaphore yet, plans/06 capacity pools).
9. **Refusal classification is textual.** agent-runtimes recognizes quota/sign-in refusals by message patterns
   (`usage limit`, `rate limit`, `not logged in`, …); a CLI that words them differently fails the turn instead of
   falling back.
