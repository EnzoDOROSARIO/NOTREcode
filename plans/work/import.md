> Status (2026-11-27): **Landed**. A (sessions), B (settings), C (skills): vwyzzxro, yxxxmsrs, pvsrnmww.

# Plan: import sessions, settings and skills from other harnesses (VISION §5.10, plans/14 I11, plans/11 G31)

Base: `main@origin`. Three executors, disjoint files (chunks A, B, C). Each works in its own workspace:
`node tooling/agent-workspace/main.ts import-a` (→ `/Users/astahmer/dev/maocode-threads/agent-import-a`), same for `import-b`, `import-c`.

## 1. Goal and evidence (measured 2026-11-25, thread-410c9f)

1. `sessions.import { id }` exists (`plugins/sessions/src/plugin.ts:293-340` `importSession`): it already makes a thread
   through `threads.import`, but it (a) keeps only text: tool calls are dropped, tool output becomes an untyped
   `Extension sessions.tool-output` part with no call id; (b) is not idempotent: every call makes a new thread (only
   `importRecent` consults `sessions_imports`, `store.notImported`); (c) copies raw text unredacted into the thread (the
   Claude fixture's `token=sk-ant-…` lands in the thread). Parsers (`formats.ts`) see `tool_use` / `toolCall` /
   `function_call` but throw them away.
2. Settings: no reader exists. Targets that already exist as operations: `mcp.servers.add` / `mcp.servers.config`
   (`plugins/mcp/src/contracts.ts:252-345`, env/header values may be `secret:ALIAS`), `policies.save` / `policies.list`
   (deny rules, regex over input JSON; agents are refused), `config.get` / `config.set` keys `approvals.mode`
   (`ask|auto-edit|full-access`) and `agent-loop.defaultModel`, `models.list`.
3. Skills: `skills.add` copies a file map into `<home>/skills/<name>` with a `.maocode-skill.json` marker (`pack`).
   Nothing reads `~/.claude/skills`, `~/.codex/skills`, `~/.config/opencode/skills`, `~/.pi/agent/skills`.
4. Real formats checked read-only (keys only): `~/.claude.json` `mcpServers.<n>{type,command,args,env}`;
   `~/.claude/settings.json` (`permissions{allow,deny,ask,defaultMode}`, `model`); `~/.codex/config.toml`
   (`model`, `[mcp_servers.<n>]{command,args,env,url,http_headers,bearer_token_env_var}`, `approval_policy`,
   `sandbox_mode`); `~/.config/opencode/opencode.json` (`mcp.<n>{type:'local',command[],environment}|{type:'remote',url,headers}`,
   `permission{edit,bash,webfetch}`, `model:'provider/model'`, JSONC, contains `https://` strings);
   `~/.pi/agent/settings.json` (`defaultProvider`, `defaultModel`); Claude tool parts `tool_use{id,name,input}`,
   `tool_result{tool_use_id,content,is_error}`; pi `toolCall{id,name,arguments}`, `toolResult{toolCallId,toolName,content,isError}`;
   Claude skills also at `~/.claude/skills/synced/<uuid>/<name>/SKILL.md` (one extra level).
5. Baseline: `pnpm exec vitest run plugins/sessions plugins/skills` → 10 passed, 1 failed (skills.test.ts "lists project…"
   2 s timeout; alone 2 of 3 timed out under load). Pre-existing; see Traps.

## 2. Files nobody here touches

`apps/web/src/web/{main,errors,thread-panel}.ts`, `apps/web/src/web/views/thread-view.ts`, `apps/web/src/dev.ts`,
`plugins/webmcp/src/driver.ts`, `plans/28-goals-queue-todos.md`, `.agents/skills/real-model-ui-qa/**`,
`plugins/threads/**`, `plugins/mcp/src/contracts.ts`, `plugins/policies/**`, `plugins/config/**`,
`packages/runtime/**`. Ownership below is exclusive: A never edits B's or C's files and the reverse.

| Chunk | Owns |
| ----- | ---- |
| A (executor 1) | `plugins/sessions/src/{formats,plugin,contracts,store}.ts`, `plugins/sessions/test/fixtures.ts`, `plugins/sessions/test/sessions.test.ts`, README sections "Operations" row `sessions.import`, "Design decisions" 7, "Tests" |
| B (executor 2) | new `plugins/sessions/src/settings-{contracts,readers,plan,plugin}.ts`, `plugins/sessions/src/jsonc.ts`, new `plugins/sessions/test/settings.test.ts` + `test/settings-fixtures.ts`, `plugins/sessions/package.json`, `plugins/sessions/src/index.ts`, `pnpm-lock.yaml`, `apps/cli/src/registry.ts`, `apps/cli/src/profile.ts` (sessionsEntry only), `plugins/mcp/src/harness-exposures.ts` (new entries only), README: a new `## Settings import` section appended at the end |
| C (executor 3) | `plugins/skills/src/{contracts,plugin}.ts`, new `plugins/skills/src/harness-skills.ts`, new `plugins/skills/test/import.test.ts`, `plugins/skills/README.md` (create if absent) |

## 3. Chunk A — sessions as real threads (tool calls, provenance, idempotent, redacted)

A1. `formats.ts`: add an import-only view so index/show stay byte-identical.
   1. `import type { MessagePart } from '@maocode/threads/contracts'`. New exported
      `interface ImportTurn { readonly role: 'user' | 'assistant' | 'tool'; readonly at: number | undefined; readonly parts: ReadonlyArray<MessagePart> }`.
   2. `ParsedSession` gains `readonly turns: ReadonlyArray<ImportTurn>`; every parser builds it in the same loop.
   3. Claude: user text → `Text`; assistant `text` parts → `Text`, `tool_use` → `ToolCall{callId:id, tool:name, input}`
      (one turn per line, Text first then calls, `thinking` skipped); user `tool_result` → turn `tool` with
      `ToolResult{callId: tool_use_id, output: <string content or contentText>, isError: is_error === true}`.
   4. Codex: `message` → Text (same env-context skip); `function_call{call_id,name,arguments}` → ToolCall, `input` =
      `arguments` decoded with `decodeLine` when it is JSON, else the raw string; `custom_tool_call{call_id,name,input}`
      → ToolCall; `function_call_output` / `custom_tool_call_output{call_id,output}` → ToolResult (output string or
      `output.content`), `isError:false`. An output with no `call_id` → `Extension{kind:'sessions.tool-output', data:{text}}` (today's shape).
   5. pi: assistant content `toolCall{id,name,arguments}` → ToolCall; `toolResult{toolCallId,content,isError}` → ToolResult.
   6. opencode: a `tool` part `{callID, tool, state{status,input,output,error}}` → ToolCall in the assistant turn and a
      following `tool` turn with ToolResult (`output ?? error`, `isError: status === 'error'`); same time ordering as now.
   7. A turn with no parts is not pushed. `turns` may be non-empty while `messages` is empty only if the file has tool
      traffic but no text: keep `messages.length === 0 → undefined` (no session) unchanged.
   Check: new `describe('import turns')` cases in `test/sessions.test.ts` call `SessionFormats.claude(claudeTranscript,'x')!.turns`
   etc. and assert the exact part tags and `callId` pairs (`t1`, `c1`, `k`, opencode `callID`).
A2. `test/fixtures.ts`: add before the `function_call_output c1` line in `codexRollout`:
   `{ timestamp:'2026-11-21T09:00:03.500Z', type:'response_item', payload:{ type:'function_call', call_id:'c1', name:'shell', arguments:'{"command":["rg","login"]}' } }`;
   add `toolName:'read', isError:false` to the pi toolResult and `arguments:{ path:'deploy.md' }` to the pi toolCall;
   add `callID:'call_1', state.input:{command:'ls'}` to the opencode tool part. These lines add no text, so the existing
   index/show assertions stay green (verify: existing tests still pass after A2 alone).
A3. `plugin.ts` `importSession`: build messages from `parsed.turns` instead of `parsed.messages`:
   author `me` for `user`, `agent` for `assistant` and `tool`; parts passed through `redactPart` (new, local):
   `Text` → `redact(text)`; `ToolResult` → output string redacted and clipped to `maxImportedToolChars = 32_000` with a
   `\n…[N characters clipped]` suffix (non-string output: `JSON.stringify` then same); `ToolCall` → `input` re-decoded
   from `redact(JSON.stringify(input))` (fallback: the redacted string); Extension `data.text` redacted.
   Keep `correlationId: 'sessions.import:<id>'`, document `thread.id: 'imported:<id>'` (→ `importedFrom.threadId`).
A4. Idempotent re-import. `store.ts`: add `importOf: (key) => run(sql\`SELECT thread FROM sessions_imports WHERE key = ${key}\`)` decoded to
   `string | undefined`. `contracts.ts` `sessionsImport.input` adds `again: Schema.optionalKey(Schema.Boolean)` with
   annotation "Import a second copy even when this session was already imported." and the description gains:
   "Importing the same session again returns the thread it made, unless `again: true`."
   `importSession`: unless `input.again === true`, if `importOf(summary.id)` returns an id and
   `kernel.invoke(threadsGet, { thread })` succeeds, return that thread; on `ThreadNotFound` fall through and import
   (record overwritten). Output schema stays `Thread` (CLI render `imported … as thread {id}` unchanged).
A5. Tests in `test/sessions.test.ts` (each must fail on main; show it by running the new test before A3/A4):
   1. "imports tool calls and results as typed parts with their call ids": import `claude:claude-1`; messages list has a
      `ToolCall{callId:'t1', tool:'Read'}` in an `agent:claude-code` message and a `ToolResult{callId:'t1'}` after it.
      Before: fails (only Text/Extension parts).
   2. "re-importing returns the same thread; again: true makes a copy": two imports → same `id`; third with
      `again:true` → different id; `sessionsSources.importedExternal` stays 1. Before: ids differ.
   3. "imported text is redacted": no part of the imported thread (`JSON.stringify(messages)`) contains
      `[REDACTED TOKEN FIXTURE]`. Before: it does.
   4. Update the existing import test (line ~197) only where it asserted the `sessions.tool-output` Extension.
   Check: `pnpm exec vitest run plugins/sessions/test/sessions.test.ts` → all pass.
A6. README (A's rows only): `sessions.import` row → "`{ id, again? }`: … tool calls and results as `ToolCall`/`ToolResult`
   parts, redacted, tool output clipped at 32 000 characters; importing again returns the same thread unless `again`."
   Design decision 7 + Tests list items 6 updated. Open: "A session that grew after its import is not appended; `again` makes a full copy."

## 4. Chunk B — settings import with preview / apply (`sessions.settings.*`)

Ids live under `sessions.` so the existing `sessions` capability (`operations: ['sessions.*']`) loads them; no new
package (no workspace install). Calls into other plugins go through `kernel.invokeEncoded(<id>, input)` decoded with
local Schemas (pattern: `plugin.ts:111-116` `accounts.list`), so a missing plugin degrades to `status:'unavailable'`.

B1. Dependency: add `"smol-toml": "1.9.1"` to `plugins/sessions/package.json` dependencies (already in the store:
   `pnpm-lock.yaml:6923`), run `pnpm install --offline` in the workspace. Add export `"./settings-contracts": "./src/settings-contracts.ts"`.
   Check: `node -e "import('smol-toml').then(m=>console.log(typeof m.parse))"` from `plugins/sessions` → `function`.
B2. `src/jsonc.ts`: `stripJsonComments(text)`: a string-aware state machine (inside `"…"` honour `\"`; outside drop
   `//…\n` and `/*…*/`; drop trailing commas before `}`/`]`). Test: `{"url":"https://x.dev/a", // c\n "b":[1,],}` parses
   to `{url:'https://x.dev/a', b:[1]}` (trap: a naive regex eats `//` in URLs).
B3. `src/settings-contracts.ts`:
   `HarnessSource = Schema.Literals(['claude','codex','opencode','pi'])`;
   `ImportItem = Struct{ id: String /* `${kind}:${name}` */, kind: Literals(['mcp-server','deny-rule','approval-mode','default-model']),
   name, status: Literals(['new','same','differs','loosens','unsupported','unavailable']), summary: String /* never a value */,
   operation: NullOr(String), input: NullOr(Json), secrets: Array(String) /* aliases to set */, reason: NullOr(String) }`;
   `SettingsFile = Struct{ path, status: Literals(['read','missing','invalid']), reason: NullOr(String) }`;
   `sessionsSettingsPreview` (query, input `{ source, project?: String }`, output `{ source, files: Array(SettingsFile), items: Array(ImportItem) }`,
   description "Reads another harness's settings (MCP servers, deny rules, approval mode, model) and shows what importing them would change. Changes nothing.");
   `sessionsSettingsApply` (mutation, input `{ source, project?, items: optionalKey(Array(String)), confirm: Literal(true) }`,
   output `{ applied: Array(Struct{ id, ok: Boolean, error: NullOr(String) }), skipped: Array(Struct{ id, reason }) }`,
   description "… Default applies only `new` items; `differs` and `loosens` items apply only when named in `items`. Runs only when the user asked.").
   Error `SessionsStorageFailure` (reuse from `contracts.ts` by import; do not edit that file). Export `operations`.
B4. `src/settings-readers.ts` (pure, raw text in → `HarnessSettings` out; decode with Effect Schema + `Schema.Json`,
   never cast): `{ mcpServers: Array<{ name, transport: {kind:'stdio', command, args, envKeys, cwd?} | {kind:'http', url, headerKeys, bearerEnv?} }>,
   deny: string[], allowAsk: string[], mode: string | undefined, model: string | undefined }`. Readers keep env/header
   KEYS only, never values.
   Files (home from option `home ?? HOME`; `CODEX_HOME`, `XDG_CONFIG_HOME` honoured only when `home` is not set, as in `plugin.ts:92-94`):
   claude `~/.claude.json` (`mcpServers`, plus `projects[<project>].mcpServers`), `~/.claude/settings.json`,
   `<project>/.mcp.json`, `<project>/.claude/settings.json`; codex `~/.codex/config.toml` (`model`, `approval_policy`,
   `sandbox_mode`, `mcp_servers`); opencode `<configHome>/opencode/opencode.json` then `opencode.jsonc`, `<project>/opencode.json`;
   pi `~/.pi/agent/settings.json` (`defaultProvider/defaultModel`). Later files win per server name.
B5. `src/settings-plan.ts` (pure): `planItems({ source, settings, current })` where `current` = `{ servers: Map<name, transportJson>,
   rules: Set<name>, mode: string | null, models: Set<string> | null /* null = models plugin absent */ }`.
   1. MCP: name → lower-case, `[^a-z0-9_-]`→`-`, max 32 (`ServerName` regex). stdio → `{name, transport:{_tag:'Stdio', command, args, env}}`,
      http/sse → `{_tag:'Http', url, headers}`; every env/header value becomes `secret:<NAME>_<KEY>` (upper-case,
      `[^A-Z0-9_]`→`_`), listed in `secrets`; codex `bearer_token_env_var` → header `Authorization: secret:<NAME>_AUTHORIZATION`
      with reason "set it to `Bearer <token>`". URL with a query string → `unsupported` ("the query string often carries
      a token; add it with `mao mcp servers add`"). operation `mcp.servers.add`, input `{server}` (+ `replace:true` when `differs`).
   2. Deny rules (claude `permissions.deny`, opencode `permission.* === 'deny'` / `bash{pattern:'deny'}`): `Bash(p:*)`
      → tool `shell.run`, match `"command":"<esc(p)>`; `Bash(p)` → `"command":"<esc(p)>"`; `Read(glob)` → `fs.read`,
      `Edit(glob)`/`Write(glob)` → one item each for `fs.write` and `fs.edit`, match `"path":"[^"]*<glob→regex>`
      (`**`→`.*`, `*`→`[^/"]*`, rest escaped); `WebFetch(domain:d)` → `web.fetch`, match `<esc(d)>`;
      `mcp__srv__tool` → `mcp.<srv>.<tool>`, empty match; opencode `edit:'deny'` → `fs.write`+`fs.edit` empty match.
      Name `"<source>: <native rule>"` clipped to 120. Anything else → `unsupported` with the native text. Every
      `allow`/`ask` entry → `unsupported`, reason "maocode has no allowlist; approvals.mode decides". `policies.save` input `{name, tool, match, reason:'Imported from <source>'}`.
   3. Mode: claude `defaultMode` default→`ask`, acceptEdits→`auto-edit`, bypassPermissions→`full-access`, other →
      unsupported; codex `approval_policy:'never'` + `sandbox_mode:'danger-full-access'`→`full-access`, `never`/`on-failure`→`auto-edit`,
      `on-request`/`untrusted`→`ask`; opencode edit allow + bash allow→`full-access`, edit allow→`auto-edit`, else `ask`.
      Order `ask < auto-edit < full-access` (`full-auto` = full-access): looser than current → status `loosens`. operation
      `config.set`, input `{key:'approvals.mode', value}`.
   4. Model: `provider/model` as is; claude bare → `anthropic/<m>`, codex bare → `openai/<m>`, pi `<provider>/<model>`.
      Present in `current.models` → `new`/`same`, else `unsupported` ("no such model in `mao models list`"); `null` → `unavailable`.
      operation `config.set`, input `{key:'agent-loop.defaultModel', value}`. Read `ModelInfo.id` format first
      (`plugins/models/src/contracts.ts:177`) and compare on the same form.
   Unit-test every mapping row (pure, `it(...)`), including the loosens ordering and the secret-reference names.
B6. `src/settings-plugin.ts`: `settingsImportPlugin(options: { home?: string } = {})` → `definePlugin({ id:'sessions-settings', version:'0.1.0', operations, setup })`.
   `current` from `mcp.servers.config` (decode `{server:{name,transport}}`), `policies.list`, `config.get {key:'approvals.mode'}`,
   `models.list`, each via `Effect.option(kernel.operation(id))` + `invokeEncoded`, absent → `unavailable` items.
   Preview = read files (missing → `missing`, parse failure → `invalid` with the decoder message, never file content) + plan.
   Apply recomputes the preview (never trusts client items), selects (`items` given → those ids whose status is not
   `same|unsupported|unavailable`; else status `new`), invokes each, collects `{ok:false, error: <_tag>: <hint>}` per failure,
   never aborts the batch. Spans `sessions settings preview` / `sessions settings apply` (attributes: source, counts only).
B7. Wiring: `src/index.ts` export `settingsImportPlugin`; `apps/cli/src/registry.ts` import
   `operations as sessionsSettingsOperations` from `@maocode/sessions/settings-contracts` and spread next to
   `...sessionsOperations` (line 121); `apps/cli/src/profile.ts` sessionsEntry `load` (line ~332) returns both
   `withSetupServices(sessionsPlugin(config), …)` and `withSetupServices(settingsImportPlugin({}), …)`.
   `plugins/mcp/src/harness-exposures.ts`: after the `sessions.import` entry (line ~752) add `{ _tag:'Tool', operation:'sessions.settings.preview', render: … one line per item `{status}\t{kind}\t{name}\t{summary}` + `{reason}` status line }`
   and `{ _tag:'Tool', operation:'sessions.settings.apply', destructive: true }`. Check: `pnpm exec vitest run apps/cli/test/contract.test.ts plugins/mcp/test/render.test.ts`.
B8. `test/settings.test.ts` on `test/settings-fixtures.ts` (a fake home under a temp dir, invented values like
   `secret-value-123` used only to assert they never appear): kernel with `threadsPlugin`, `settingsImportPlugin({home})`
   and the real `policies` + `mcp`-less setup (assert `mcp-server` items are `unavailable` without mcp); then a run with
   the real mcp plugin if it boots without network (stdio server never started: `mcp.servers.add` connects — if it
   spawns, use an `Http` server item and accept `state:'failed'`; check the stored config with `mcp.servers.config`).
   Cases: per source preview items/statuses; `JSON.stringify(preview)` never contains `secret-value-123`; apply
   default skips `loosens`/`differs`; apply named `loosens` sets `approvals.mode`; second preview shows `same`.
   Fails before: the operations do not exist (`OperationNotFound`).

## 5. Chunk C — skills import (copy or link)

C1. `contracts.ts`: `HarnessSkillSource = Literals(['claude','codex','opencode','pi'])`;
   `ImportableSkill = Struct{ source, name, description, path, files: Array(String), status: Literals(['new','installed','differs','invalid']), reason: NullOr(String) }`;
   `skillsImportable` (query, input `{ source?: HarnessSkillSource }`, output `Array(ImportableSkill)`);
   `skillsImport` (mutation, input `{ source, names: Array(SkillName).check(minLength 1), mode: Literals(['copy','link']), replace?: Boolean }`,
   output `Array(SkillSummary)`, description "Copies (or links) skills of another harness into <home>/skills. Runs only when the user asked; skills.remove reverses it.").
   Add both to `operations`.
C2. `harness-skills.ts`: roots per source from `harnessHome ?? HOME` (`XDG_CONFIG_HOME` only when `harnessHome` unset):
   claude `~/.claude/skills/<name>` and `~/.claude/skills/synced/*/<name>`; codex `<CODEX_HOME|~/.codex>/skills`;
   opencode `<configHome>/opencode/skills` and `/skill`; pi `~/.pi/agent/skills`. Skip dot-dirs (`.trash`) and
   `*.hm-backup`; a folder is a skill only with `SKILL.md`. Read files recursively (cap `maxSkillFiles`, `maxSkillFileBytes`,
   UTF-8 only) and validate with `SkillFiles`; failure → `invalid` + reason ("use mode link"). Name not matching
   `SkillName` → `invalid`. Status vs installed: absent `new`, same files `installed`, else `differs`.
C3. `plugin.ts` `SkillsOptions` gains `harnessHome?: string` (tests). `copy` → existing `add` with `pack:'import:<source>'`.
   `link` → `fs.symlink(sourceFolder, <installed>/<name>)` (refuse existing unless `replace`); `read` reports a linked
   folder's `pack` as `link:<target>` via `Effect.option(fs.readLink(folder))`. `remove` on a link must remove the link
   only: use `fs.remove(folder)` without `recursive` when `readLink` succeeds. Add both ops to `exposures` (line 179; `skills.import` not destructive).
C4. `test/import.test.ts` (temp fake harness home + temp installed dir; set `{ timeout: 10_000 }` per test: real FS, load-sensitive):
   importable lists claude (incl. `synced/<id>/x`), pi, opencode skills with statuses, skips `.trash`; copy installs
   with `pack:'import:claude'` and second importable says `installed`; link makes `skills.get` read through the link,
   editing the source shows in `skills.get`, `skills.remove` deletes the link and the source folder still exists
   (the fail-before for the link trap: implement remove with `recursive:true` first, watch the source vanish);
   an oversized file → `invalid`. Fails before: operations absent.

## 6. Done criteria (each executor, in its workspace; lead after integration)

1. A: `pnpm exec vitest run plugins/sessions/test/sessions.test.ts` → all pass, 3 new tests.
2. B: `pnpm exec vitest run plugins/sessions/test/settings.test.ts apps/cli/test/contract.test.ts plugins/mcp/test/render.test.ts` → pass.
3. C: `pnpm exec vitest run plugins/skills` → import.test.ts passes (skills.test.ts timeout = known baseline, rerun alone).
4. Each: `node --run typecheck`, `node --run lint` (ratchet: no new warnings; `lint:unused` caps — export only what is imported), `node --run fmt`.
5. Lead after merging A+B+C: `pnpm exec vitest related plugins/sessions/src/*.ts plugins/skills/src/*.ts --run`, then
   CLI proof `mao sessions settings preview --source claude` and `mao skills importable` on a scratch home
   (`verify-maocode` skill), record under `apps/cli/artifacts/`; VISION.md §5 item 10 and plans/14 I11 status updated.

## 7. Traps

1. Use `node --run <script>`, not `pnpm run` (pnpm reinstalls before each run). Arguments after `--`.
2. Default test timeout is 2 s; skills tests already time out under load. Rerun a timeout alone before debugging; set a
   per-test timeout with a reason only for real-FS tests.
3. Never read the user's real `~` in tests: pass `home` / `harnessHome`; plugin options must win over `HOME`, `CODEX_HOME`, `XDG_*`.
4. Never put real config values or tokens in fixtures, previews, logs or errors; readers keep env/header keys only.
5. JSONC: `//` inside strings (`https://…`). TOML: use smol-toml, not a hand parser.
6. No `node:*` imports; `FileSystem`/`Path` from `effect`. No `as` casts on JSON: decode with Schema.
7. `policies.save` refuses non-human callers: tests run under a human `withInvocation` (see `sessions.test.ts` setup).
8. `fs.remove(link, {recursive:true})` semantics: prove with the C4 test that the target survives.
9. B and A both edit `plugins/sessions/README.md`: A only its rows; B only appends a final section. Do not reflow the table.
10. `harness-exposures.ts` is shared with other plugins: B adds two entries, touches nothing else.
