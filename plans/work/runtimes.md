> Status (2026-11-27): **Landed with verification debt**. A–D (registry, OpenCode, Copilot, Vibe, account status/quota): vuvuorpt, nkrlzwzv, twvtmxuk, omkqywps, yqtkttuu, nktzvwmm; latest Vibe manual smoke and full E not proven.

# Plan: OpenCode, Copilot and Mistral Vibe agent runtimes (+ accounts status/quota)

Base: `main@origin` (`pnsxvwpz 2571eadc`). Planner: p-runtimes, 2026-11-26. Skill: `plan-and-delegate`.

## 1. Goal and evidence

Add three external agent runtimes next to `claude-code`/`codex` (agent ids `opencode`, `copilot`, `vibe`), each run
through its official CLI on an ai-accounts profile (golden rule 7), plus per-account status/quota where the CLI exposes it.
The OpenCode Go **API-key** path already exists: `plugins/models/src/opencode-go.ts` (`opencode-go/deepseek-v4.1-flash`,
`x-opencode-session` header) + `mao accounts add --kind api --provider opencode-go --secret secret:OPENCODE_GO_API_KEY`
(accounts-check §2, §4: shape verified, only the env export is missing). No code needed there; docs only (step E3).

Measured (read-only, scratch `XDG_*`/`COPILOT_HOME` under `/tmp/p-runtimes-scratch`, deleted):
1. `opencode v2.0.20`: `opencode run [--standalone] [--session ID] [--model p/m] [--auto] --format json` reads the prompt
   from stdin when no message arg (`~/.references/opencode/packages/cli/src/run/run.ts:65-73`); JSON lines are
   `{type, timestamp, sessionID, part|error}` with `type ∈ step_start|step_finish|text|reasoning|tool_use|error|retry|background_wait`
   (`packages/cli/src/run/noninteractive.ts:368-466`). `step_finish.part = {reason, cost (USD), tokens:{input,output,reasoning,cache:{read,write}}}`.
   SIGTERM → it cancels its session and exits. Without `--auto`, permission asks are auto-rejected (`:97-112`).
   **Trap:** it picks its directory from `process.env.PWD ?? cwd` (`run.ts:63`); maocode spawns with the terminal env
   from `shell.environment` (`plugins/agent-runtimes/src/process.ts:57-74`), so PWD points at the user's terminal dir.
2. `opencode auth list --standalone --format json` → `[]` signed out (verified), else `[{id,name,connections}]`
   (`packages/cli/src/commands/handlers/auth/list.ts:21-30`). `opencode stats --json --standalone` works (local totals).
   Go quota: `GET /api/experimental/usage/limits` → `{location, data: null | {workspace, go?:{rolling,weekly,monthly:
   {percent,limited,resetsAt(ms)}}, budgets}}` (`packages/protocol/src/groups/usage.ts`, `schema/src/usage-limits.ts`),
   added upstream 2026-10-24; installed 2.0.20 answers `HTTP 404` to `opencode api GET /api/experimental/usage/limits --standalone`.
3. `copilot 1.0.98`: `-p <text> --output-format json` = JSONL session events (`session.start{sessionId}`,
   `assistant.message{messageId,content,toolRequests}`, `assistant.reasoning{content}`, `tool.execution_start{toolCallId,toolName,arguments}`,
   `tool.execution_complete{toolCallId,success,result?{content},error?{message}}`, `assistant.usage{model,inputTokens,outputTokens,cacheReadTokens}`,
   `session.error{errorType: authentication|quota|rate_limit…, message}`, `session.idle`) — [GitHub streaming events](https://docs.github.com/en/copilot/how-tos/copilot-sdk/features/streaming-events),
   [programmatic reference](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-programmatic-reference);
   persisted names confirmed in `~/.copilot/session-state/<id>/events.jsonl` (types only read). `--allow-all-tools` is
   "required for non-interactive mode"; `--resume <id>` / `--session-id <uuid>`; `COPILOT_HOME` selects the profile.
   No status command; quota only interactive (`/usage`, footer).
4. Mistral Vibe: installed `~/.local/bin/vibe` → **uv tool `mistral-vibe 1.0.4`** (not Nix); upstream is `v3.1.5`
   (2026-11-24), `nix eval --raw nixpkgs#mistral-vibe.version` → `3.1.0`. `vibe -p TEXT --output streaming` = one JSON
   message per line; `--output-dir DIR` writes `DIR/export.json` with `session_id`, usage, `cost_usd`, outcome; exit
   codes 0/1/2/3/4; `--resume SESSION_ID`; SIGTERM stops cleanly ([programmatic-mode.md](https://github.com/mistralai/mistral-vibe/blob/main/docs/programmatic-mode.md)).
   `VIBE_HOME` moves `~/.vibe` (1.0.4 `vibe/core/config.py:27`). Auth: browser sign-in or API key, stored in the **OS
   keyring** (else `VIBE_HOME/.env`); `MISTRAL_API_KEY` env wins; `/status`, `/whoami` are interactive only
   ([API keys and profiles](https://docs.mistral.ai/vibe/code/cli/api-keys-profiles)). Plan usage is monthly, shown in the footer only.

## 2. Design

1. **Runtimes = new protocols of the existing generic runtime** (`externalAgentPlugin`): no new operations, run kinds
   `agent.external.{opencode,copilot,vibe}`, same resume marker, interrupt (process-group kill), account lease, remote
   `fleet.exec` path and refusal retry. `ExternalProtocol` gains `binary` (default CLI name) so `binaryOf` stops
   hard-coding two names.
2. opencode: `opencode run --format json --standalone [--session <id>]`, prompt on stdin (`--standalone` = private
   server inside the profile's XDG dirs; the shared background service would answer for another profile). Events:
   first line's `sessionID` → `Session`; `text` → `Text`; `reasoning` → `Reasoning`; `tool_use` → `ToolCall`+`ToolResult`
   (`state.status==='error'` → `isError`); `step_finish` → `Usage{provider:'opencode', costMicros: round(cost*1e6)}`;
   `error` → `Failure(error.message)` (Go's "usage limit reached" text already matches `refusalOf` quota).
3. copilot: `copilot -p <prompt> --output-format json --allow-all-tools --no-auto-update --no-color --no-ask-user [--resume <id>]`,
   no stdin. `session.error` → `Failure("<errorType>: <message>")` so `refusalOf` sees `quota`/`authenticat…`. Usage
   `costMicros: 0` (Copilot `cost` is a credit multiplier, not USD).
4. vibe: `vibe -p <prompt> --output streaming --output-dir <tmp> [--resume <id>]` — **blocked on a real-line recording**
   (Chunk C step C0): 1.0.4 streams `LLMMessage` dumps without a session id; 3.x adds `outcome`. If the stream still has
   no session id, C adds an `ExternalProtocol.exportFile` hook in `process.ts` (temp dir, read `export.json` after exit →
   `Session`+`Usage`).
5. Accounts (ai-accounts): default `agents` map gains `opencode→opencode`, `copilot→copilot`, `vibe→vibe`; new kind
   `vibe` (`VIBE_HOME=<profile>`, `MISTRAL_API_KEY: null`); opencode status via `--format json`; opencode Go quota via
   `opencode api GET /api/experimental/usage/limits --standalone` (404/`data:null` → `unavailable` with "update opencode /
   sign in with the OpenCode Console integration"). Copilot/Vibe quota stay unknown with a recovery hint (no sanctioned
   non-interactive source; reading their token files is forbidden). Multi-account = one profile dir per account
   (`mao accounts add --kind opencode --id opencode-go-alex` / `--id opencode-go-mathias`, then `accounts login`).

| CLI | headless turn | resume | cancel | status | quota | multi-account isolation |
|---|---|---|---|---|---|---|
| opencode 2.0.20 | `run --format json` ✓ | `--session` ✓ | SIGTERM/kill ✓ | `auth list --format json` ✓ | Go windows via API (newer than 2.0.20) | XDG dirs ✓ (creds in profile `opencode.db`) |
| copilot 1.0.98 | `-p --output-format json` ✓ | `--resume` ✓ | kill ✓ | none | none (interactive) | `COPILOT_HOME`; token in OS keychain ⚠ (Q2) |
| vibe 3.x | `-p --output streaming` ✓ | `--resume` ✓ | SIGTERM ✓ | none (`/whoami` interactive) | none (footer) | `VIBE_HOME`; keyring ⚠ (Q2) |

## 3. Chunks and owners

| Chunk | Executor | Files (exclusive) | Depends |
|---|---|---|---|
| A runtime foundation + opencode | exec-a | `plugins/agent-runtimes/src/{contracts,protocols,plugin,process,remote-process}.ts`, new `src/protocol-opencode.ts`, `test/protocols-opencode.test.ts`, `test/fixtures/fake-opencode.mjs`, `test/opencode.system.test.ts`, `test/harness.ts` | — |
| B copilot protocol | exec-b | new `src/protocol-copilot.ts`, `test/protocols-copilot.test.ts`, `test/fixtures/fake-copilot.mjs`, `test/copilot.system.test.ts` | A landed |
| C vibe protocol | exec-c | new `src/protocol-vibe.ts`, `test/protocols-vibe.test.ts`, `test/fixtures/fake-vibe.mjs`, `test/vibe.system.test.ts` | A landed + C0 recording |
| D accounts | exec-d (parallel with A) | `plugins/ai-accounts/src/{contracts,drivers,detect,options,plugin,accounts}.ts`, `test/{drivers,detect,accounts}.test.ts`, `test/fixtures/fake-cli.mjs` | — |
| E wiring + docs + smoke | lead | `apps/cli/src/profile.ts` (`agentRuntimesEntry`), `plugins/agent-runtimes/{README.md,test/smoke.ts}`, `plugins/ai-accounts/README.md`, `plans/17-verification-debt.md` | A–D |

B and C each add **one hunk** to `contracts.ts` (literal), `protocols.ts` (registry entry), `src/index.ts` (factory +
export): lead integrates these as independent hunks (B/C executors may edit them; say so in the report).

Do NOT touch: `apps/web/src/web/{main,errors,thread-panel}.ts`, `apps/web/src/web/views/thread-view.ts`, `apps/web/src/dev.ts`,
`plugins/webmcp/src/driver.ts`, `plans/28-goals-queue-todos.md`, `.agents/skills/real-model-ui-qa`, `apps/cli/src/commands/headless.ts`
(accounts-check §5.2 belongs to another task), the `agent-runtimes` GenerationRejected fix (§5.1, other task), `plugins/models/**`.

## 4. Steps

### Chunk A (exec-a)
A1. `src/contracts.ts`: `ExternalProtocolId = Schema.Literals(['claude-code','codex','opencode'])`; add
    `export const opencodeAgentId = 'opencode'`, `opencodeProtocolId = 'opencode'`; `ExternalProtocol` interface gains
    `readonly binary: string`. Fill `binary: 'claude'` / `'codex'` in `protocols.ts` objects.
A2. `src/plugin.ts` `binaryOf`: `definition.binary ?? protocolOf(definition.protocol).binary`.
A3. `src/protocols.ts`: replace the ternary `protocolOf` with `const protocols = { 'claude-code': claudeCodeProtocol, codex: codexProtocol, opencode: opencodeProtocol } satisfies Record<ExternalProtocolId, ExternalProtocol>`; `protocolOf = id => protocols[id]`.
A4. New `src/protocol-opencode.ts` (design §2.2). Decode each line once with an Effect Schema union keyed on `type`
    (copy the style of `CodexLine`), `Schema.decodeUnknownOption`, unknown → `Option.none()`. `args = ({sessionId}) =>
    ['run','--format','json','--standalone', ...(sessionId === null ? [] : ['--session', sessionId])]`; `stdin = prompt => prompt`.
    Emit `Session` from every line's `sessionID` (turn.ts writes the marker only on change: verify in `turn.ts`).
A5. Failing first: `test/protocols-opencode.test.ts` (unit, recorded lines from §1.1 shapes): text, reasoning,
    completed + error `tool_use`, `step_finish` usage/cost, `error` line, non-JSON line, args with/without session,
    `protocolOf('opencode').binary === 'opencode'`. Before A4: `pnpm exec vitest run plugins/agent-runtimes/test/protocols-opencode.test.ts` → import error (fail).
A6. **PWD fix** `src/process.ts:65-70`: profile env gets `PWD: request.cwd` (set after the terminal env, before the
    account's variables can't override it — account env never sets PWD). Same in `remote-process.ts:144`
    (`{ ...request.environment, PWD: <worker cwd> }`, read the variable naming the worker cwd there).
    Failing first: `test/fixtures/fake-opencode.mjs` prints `text` = `prompt:<stdin> session:<--session|none> dir:${process.env.PWD ?? process.cwd()} profile:${process.env.XDG_CONFIG_HOME ?? 'default'}`;
    `test/opencode.system.test.ts` (copy `external.system.test.ts` setup; add `'opencode'` mode to `test/harness.ts`
    with `opencodeRuntime({ binary: process.execPath, args: [fakeOpencode] })`) asserts `dir:<workspace>`. Show it red
    before A6 by running with `PWD` set (`PWD=/ pnpm exec vitest run …opencode.system.test.ts`).
A7. Same system test: second turn resumes `--session ses-1`; `--fake-hang` + `agent.interrupt` → run `cancelled`;
    an `error` line `{"error":{"message":"OpenCode Go usage limit reached"}}` exit 1 fails the run with that text.
A8. `src/index.ts`: export `opencodeProtocol`, `opencodeAgentId`, and `opencodeRuntime(options)` (description:
    "OpenCode through `opencode run --format json --standalone`, resuming its session per thread").
Done A: `pnpm exec vitest run plugins/agent-runtimes --run` → all pass (existing 3 files + 2 new); `node --run typecheck` 0 errors in touched files.

### Chunk B (exec-b, after A lands)
B1. Literal `'copilot'` + `copilotAgentId`/`copilotProtocolId`; registry entry; `copilotRuntime` in `index.ts`.
B2. `src/protocol-copilot.ts`: args `['-p', prompt, '--output-format','json','--allow-all-tools','--no-auto-update','--no-color','--no-ask-user', ...(sessionId ? ['--resume', sessionId] : [])]`,
    `stdin: () => null`, `binary: 'copilot'`. Map: `session.start.data.sessionId` → Session; `session.model_change.data.newModel` → Model;
    `assistant.message.data.content` (non-empty) → Text; `assistant.reasoning.data.content` → Reasoning;
    `tool.execution_start` → ToolCall(`toolCallId`, `mcpServerName ? server/tool : toolName`, `arguments ?? null`);
    `tool.execution_complete` → ToolResult(`{content: result?.content ?? null, error: error?.message ?? null}`, `isError: !success`);
    `assistant.usage` → Usage(provider `copilot`, model, tokens, cachedTokens=cacheReadTokens, costMicros 0);
    `session.error` → Failure(`${errorType}: ${message}`). Ignore deltas/ephemeral others (`Option.some([])`).
B3. Failing first: `test/protocols-copilot.test.ts` (each mapping + `quota:`/`authentication:` failure text passes
    through `refusalOf`-style regex: assert the string), `test/fixtures/fake-copilot.mjs` (echo `--resume`, cwd,
    `COPILOT_HOME`; `--fake-hang`; profile ending `/exhausted` → `session.error {errorType:'quota'}` exit 1),
    `test/copilot.system.test.ts`: turn posts text/tool call/result, resumes, interrupt cancels.
Done B: `pnpm exec vitest run plugins/agent-runtimes --run` green.

### Chunk C (exec-c, after A lands and C0 is in the plan)
C0. (lead, user-consented, spends Mistral usage) Record real lines: `nix shell nixpkgs#mistral-vibe --command vibe -p "reply ok" --output streaming --output-dir /tmp/vibe-rec`
    in a signed-in profile; save stdout + `export.json` (redact nothing secret is printed; check) into
    `plugins/agent-runtimes/test/fixtures/vibe-recorded.jsonl`. Append the observed keys to this plan.
C1. Literal `'vibe'`, ids, registry, `vibeRuntime`. C2. `src/protocol-vibe.ts` from the recording: `role:'assistant'`
    content → Text, `tool_calls[]` → ToolCall(`id`, `function.name`, parsed `function.arguments`), `role:'tool'` →
    ToolResult(`tool_call_id`); usage/session from the stream if present, else add `exportFile?: true` to
    `ExternalProtocol`, and in `process.ts` create a scoped temp dir, pass `--output-dir`, parse `export.json`
    (`session_id`, `usage`, `cost_usd`, `outcome`, `error.message`) with a Schema after exit. C3. tests as in B3.
Done C: as B.

### Chunk D (exec-d, parallel with A)
D1. `src/contracts.ts:9`: `accountKinds = ['claude','codex','opencode','copilot','vibe','api']`; the two literal lists at
    `:373` and `:408` and `options.ts:44` gain `'vibe'`; `accounts.ts:54` `kindLabels.vibe = 'Mistral Vibe'`;
    `detect.ts` default `vibe: VIBE_HOME ?? ~/.vibe`, label `Mistral Vibe`, `cliKinds` + `'vibe'`.
D2. `drivers.ts` `vibeDriver`: `binary 'vibe'`, `environment: dir => ({ VIBE_HOME: dir, MISTRAL_API_KEY: null })`,
    `status: null`, `statusUnknown: 'Mistral Vibe has no non-interactive status command; run accounts.login (vibe --setup) once, then /whoami in vibe shows the account.'`,
    `login: ['--setup']`, `quota: null`, `quotaUnknown: 'Mistral Vibe shows monthly usage only in its interactive footer; usage windows stay unknown.'`.
D3. opencode status: args `['auth','list','--standalone','--format','json']`; decode `Schema.Array(Struct{id,name,connections: Array(Json)})`;
    `[]` → unauthenticated; contains `id==='opencode'` → authenticated `method:'opencode-console'`; other non-empty →
    authenticated `method:<first id>`; undecodable → keep the current text fallback (old CLIs without `--format`).
D4. opencode quota: `{ args: ['api','GET','/api/experimental/usage/limits','--standalone'], stdin: [], done: () => false, parse }`;
    parse the joined stdout as `{location?, data: NullOr({go?: {rolling,weekly,monthly}})}`; windows
    `rolling→{id:'rolling',label:'Session',kind:'session',windowMinutes:300}`, `weekly`, `monthly` (`usedPercent: percent`,
    `resetsAt` already ms); `data:null` → unavailable "sign in with the OpenCode Console (Go) integration: accounts.login";
    `HTTP 404`/undecodable → unavailable "opencode <version> cannot read Go usage limits; update opencode". Check in
    `accounts.ts:330-345` that a probe with empty stdin waits for exit (it should; `cli-runner.ts` `done` optional).
D5. `plugin.ts:46` `defaultAgents` += `opencode:'opencode', copilot:'copilot', vibe:'vibe'`.
D6. Failing first in `test/drivers.test.ts`: vibe environment unsets `MISTRAL_API_KEY`; opencode json status (3 cases);
    Go quota parse (windows, `data:null`, 404 text); `test/detect.test.ts` finds `~/.vibe`; `test/accounts.test.ts`:
    two opencode accounts `opencode-go-alex`/`opencode-go-mathias` get distinct profile dirs and `accounts.status` answers
    per profile through `fake-cli.mjs` (add `vibe: process.env.VIBE_HOME` and the opencode `--format json` + `api GET`
    answers to the fixture); `accounts.add` with `kind:'nope'` still fails decoding (denial test for the widened enum).
Done D: `pnpm exec vitest run plugins/ai-accounts --run` green; `node --run typecheck` clean in touched files.

### Chunk E (lead)
E1. `apps/cli/src/profile.ts:380-394`: load `opencodeRuntime()`, `copilotRuntime()`, `vibeRuntime()` with the other two;
    config `Schema.Struct({ agents: Schema.optionalKey(Schema.Record(Schema.String, ExternalRuntimeOptions)) })` passed per
    agent (binary/args per installation), description lists all five. Regenerate `packages/conformance/artifacts/builtins.md`
    with its generator (find with `rg -n "builtins.md" tooling packages/conformance`), never by hand.
E2. `test/smoke.ts`: `MAOCODE_SMOKE_AGENT=<id>` (claude-code|codex|opencode|copilot|vibe) + optional
    `MAOCODE_SMOKE_PROFILE_DIR`, `MAOCODE_SMOKE_BIN`; keep `MAOCODE_SMOKE_CLAUDE=1` as alias. Not a `*.test.ts`: vitest never runs it.
E3. READMEs: agent table, the capability table of §2, OpenCode Go both paths (CLI subscription account vs `--kind api
    --provider opencode-go`), multi-account commands; `plans/17-verification-debt.md` rows for each real smoke.

## 5. Done criteria (lead, after integration)
1. `pnpm exec vitest run plugins/agent-runtimes plugins/ai-accounts --run` → all files pass.
2. `pnpm exec vitest run apps/cli/test/chat.test.ts acceptance/test/08-thread-runs-on-external-agent-cli.test.ts --run` → pass (runtime list grew).
3. `node --run typecheck`, `node --run lint` (ratchet + knip caps), `pnpm exec oxfmt --check <files>` → clean.
4. Opt-in, never CI: `MAOCODE_SMOKE_AGENT=opencode node plugins/agent-runtimes/test/smoke.ts` (and copilot, vibe) → run `completed`, thread text present.

## 6. Traps
1. `node --run` not `pnpm run`; 2 s default test timeout — system tests set a longer one with a reason, as existing ones do; rerun a timeout alone.
2. opencode `PWD` (A6). opencode `text` lines can split one part when `reconcile` prints a tail: accept two Text parts, don't merge.
3. `--standalone` starts a private server per turn (slower, ~1–2 s); never use the shared background service (wrong profile). Kill = process group, takes the server.
4. Never run real CLIs in tests; never read `opencode.db`, keychain or `~/.copilot/config.json` (that file is not plain JSON anyway).
5. Copilot without `--allow-all-tools` denies tools in `-p` mode; Vibe without `--auto-approve` denies asks.
6. Enabling `agent-runtimes` today breaks core-only commands (accounts-check §5.1) — not this plan; don't "fix" it here.
7. Vibe on this machine is the stale uv tool 1.0.4 → move to Nix (`mistral-vibe` in `~/.config/nixfiles/modules/…`, `nixapply`, then `uv tool uninstall mistral-vibe`); nixpkgs has 3.1.0.
8. No new operations: authz unchanged (agent.run impls follow `agent.run`'s group; accounts ops keep theirs). Only enum widening — covered by the `kind:'nope'` denial test.

## Lead decisions 2026-11-26 15:00

1. C0 (one real Vibe turn): after Vibe 3.x comes from Nix; the user signs in, the lead records it. Chunk C waits.
2. Several accounts for Copilot/Vibe: promise one account each until one real second login proves the keychain is not shared; test it once then.
3. Tool permissions: never auto-approve by default. A CLI auto-approve flag (`--allow-all-tools`, `--auto`, `--auto-approve`) is passed only when the thread's approval mode is full-access; otherwise a Copilot turn that needs tools is refused with a hint naming the mode switch.
4. Copilot sign-in state: the last turn's outcome (signed in / refused as signed out) instead of `unknown`, with its time.
5. `agent-runtimes` lists only agents whose CLI is installed or that have an account.
6. Bump opencode through Nix if nixfiles packages it (for the Go quota endpoint); else document the minimum version.

## C0 recorded 2026-11-26 15:35

One real Vibe turn (`vibe -p "Reply with exactly the word ok…" --output streaming`, empty git dir) is in
`.tmp/plans/runtimes-c0/stream.jsonl`: 3 JSONL lines, each `{role, content, tool_calls, name, tool_call_id}`
(system, user, assistant "ok"). Binary is still the old uv install (`~/.local/bin/vibe`, `--version` unsupported) until
nixfiles ships 3.x — re-record on 3.x before chunk C lands if the format differs.

## User decision 2026-11-26 15:50

Through Mistral Vibe the user only uses DeepSeek V4.1 Flash ("the rest are too expensive / too dumb"). Chunk C: the
`vibe` agent's default model is DeepSeek V4.1 Flash as Vibe names it (find the exact id/flag/config.toml key from the
Vibe 3.x docs or `vibe --help`; pass it per turn rather than editing the user's ~/.vibe config), overridable with
`--model`; the recorded C0 turn used Vibe's default (Devstral) and must be re-recorded with this model on 3.x.
