# Per-role memory and the `drawer` template (plan, 2026-12-05)

Planner: design calls for the maocode lead's decision 1 in [r19-research.md](r19-research.md#4-per-role-memory) and
the `drawer` row deferred in [31-deferred.md](../31-deferred.md). Read-only plan: no product code here. Four slices in
landing order; each is one described jj revision, its failing test written first.

## Design calls

| #   | Call                                                                                                                                                                                                                                           | Status    |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- |
| D1  | One store, one `scope` column: `NoteScope` = the three literals ∪ `role:<preset id>` (pattern `^role:[a-z0-9][a-z0-9-]{0,63}$`, the `PresetId` shape). Memory does not import agent-presets; the pattern is local to `contracts.ts`.          | `DECIDED` |
| D2  | `AgentPreset.memory?: 'shared' \| 'own'`, absent = `shared`. `PresetOverlay` gains a required `memory` (the overlay fills defaults, like `approvals`). Built-in presets set nothing, so they stay shared until an eval shows a win (rule 1). | `DECIDED` |
| D3  | A role note reaches a digest only when the digest names that role; it never rides in on the project or thread clause. Foreign role notes stay searchable and listable (dshfiles `agent-scope.ts` model).                                       | `DECIDED` |
| D4  | Role notes rank first inside the same `maxBytes` budget; no second budget.                                                                                                                                                                    | `DECIDED` |
| D5  | Writing stays explicit: `memory.note { scope: 'role:reviewer' }`. No hidden rewrite of a `feedback` note's scope; instead the role digest's instruction line names the scope to file role lessons under. Simpler than a `prepare` on `note`. | `DECIDED` |
| D6  | `memory.search` stays global; a `role` input ranks that role's notes first (×1.5, next to the kind boost). agent-loop fills `role` through `contribute(memorySearch).prepare` when the thread's preset is `own` and the caller set none.     | `DECIDED` |
| D7  | Subagents inherit through the preset they run, not parent hops (maocode starts subagents by preset; dshfiles' 4-hop walk is not needed).                                                                                                     | `DECIDED` |
| D8  | `drawer` = a new built-in preset (whiteboard + read tools) plus a template naming it. Excludes `whiteboard.remove`/`restore`; glyph `ruler` (unused today); routes `[terra, ...flash]` like researcher.                                         | `DECIDED` |

References taken: dshfiles `@dshfiles/memory` (`README.md` "An agent's own scope", `src/agent-scope.ts`: one column,
foreign scopes searchable, kept out of blocks); Claude Code subagent `memory:` frontmatter (opt-in, off unless set);
Letta blocks rejected (second primitive). UI: scope pill and filter follow the existing Memory page `choices` row
(Linear's filter chips: one pressed per set, no native select).

## Slice 1 — memory: role scope, `digest { role }`, `search { role }`

`feat(memory): role:<preset> note scope for per-role memory`

Files: `plugins/memory/src/contracts.ts`, `store.ts`, `plugin.ts`, `scoring.ts`, `plugins/memory/README.md`,
`plugins/memory/test/memory.test.ts`.

Failing first (`memory.test.ts`, `describe('memory.digest')`): file `personal`, `project` (from project P),
`role:reviewer` (from project P) and `role:planner` notes; then
1. `digest { project: P }` holds the personal and project notes, neither role note (today: both role notes leak in
   through `n.project = P` once the scope decodes — and the decode itself fails first).
2. `digest { project: P, role: 'reviewer' }` holds `role:reviewer` first, never `role:planner`.
3. `search { query, role: 'reviewer' }` returns both role notes, reviewer's first; `list { scope: 'role:planner' }`
   returns only that note.
4. Invalid: `note { scope: 'role:' }`, `'role:Bad'`, `digest { role: 'none' }` fail to decode.

Behaviour:
1. `contracts.ts`: `RoleScope` pattern schema, `NoteScope = Schema.Union([Schema.Literals(noteScopes), RoleScope])`;
   keep `noteScopes` (the three the add form offers). `memoryDigest.input.role` and `memorySearch.input.role`:
   optional `RoleId` (the bare preset id), each with a description (rule 8: describe new input fields).
2. `store.digestNotes({ role? })`: the OR gains `n.scope = 'role:'||role`; an outer AND adds
   `(n.scope NOT LIKE 'role:%' OR n.scope = ${roleScope})`. The SQLite column is TEXT: no migration.
3. `plugin.ts` digest: stable-partition ranked notes, role scope first; search: `rankNote({ role })` boost.
4. `scoring.renderDigest({ role? })`: when role notes are present, one extra instruction line
   `Notes for the <role> role. File lessons about this role with scope role:<role>.` inside the byte budget.

## Slice 2 — agent-presets: the `memory` field

`feat(agent-presets): opt-in memory: own on a preset`

Files: `plugins/agent-presets/src/contracts.ts` (`AgentPreset.memory`, `agentPresetsUpdate.input.memory`),
`policy.ts` (`overlayOf` → `memory: preset.memory ?? 'shared'`), `plugins/agent-loop/src/seams.ts`
(`PresetOverlay.memory: Schema.Literals(['shared','own'])`), `plugins/agent-presets/README.md`,
`plugins/agent-presets/test/agent-presets.test.ts`; the presets tools panel (`src/ui/tools.ts`) only if it renders
fields generically — otherwise no UI in this slice.

Failing first (`agent-presets.test.ts`): a home preset file with `"memory": "own"` resolves through
`agentPresets.resolve` with `preset.memory === 'own'`; one without it resolves `'shared'`; every `builtinPresets`
entry resolves `'shared'`; `"memory": "mine"` lands in `skipped` with its reason; `agentPresets.update { memory: 'own' }`
on a built-in copies it to home with the field. Behaviour: the loosen check (`policy.ts`) ignores `memory`: it is not a
permission, so switching between shared and own never asks.

## Slice 3 — agent-loop passes the turn's role

`feat(agent-loop): own-memory presets read and search their role notes`

Files: `plugins/agent-loop/src/memory.ts` (`memoryForPrompt({ role? })`), `turn.ts:369` and `context.ts:126` (pass
`input.preset?.memory === 'own' ? input.preset.id : undefined`), `prompt-prefix.ts:45` (cache key
`${threadId}/${agentId}/${role ?? ''}` so a preset switch re-reads the block), `plugin.ts` (one
`contribute(memorySearch).prepare({ name: 'preset-role' })` that, on a thread whose resolved preset is `own`, fills
`role` when absent), `plugins/agent-loop/README.md`.

Failing first: `plugins/agent-loop/test/context-injection.test.ts` gains
`live('an own-memory preset turn reads its role notes and no other role')`: harness with `memory: {}` and a home preset
`scribe` `{ memory: 'own' }`; seed `role:scribe` "Use tables" and `role:reviewer` "Rank by impact"; set the thread to
`scribe`; run one scripted turn; assert the first request's memory block contains "Use tables" and not "Rank by
impact". Second case: same thread with preset `none` → neither role note. Third (`prompt-prefix.test.ts`): same
thread and epoch, different role → a fresh read. Fourth: a `memory_search` tool call from the `scribe` turn returns the
scribe note first.

## Slice 4 — the `drawer` role template

`feat(agents): drawer template limited to whiteboard and read tools`

Files: `plugins/agent-presets/src/builtin-presets.ts` (preset `drawer`, tags `['diagram','restricted']`,
`tools.allow: [...readOnlyTools, 'whiteboard.list','whiteboard.read','whiteboard.create','whiteboard.update',
'whiteboard.draw','whiteboard.export']`, instructions: draw the diagram the user asks for on a whiteboard, read code to
get it right, change no files), `plugins/agents/src/templates.ts` (template `drawer`, glyph `ruler`, preset `drawer`,
effort `medium`, routes `[terra, ...flash]`), READMEs of both plugins, `plans/31-deferred.md` (row → landed, dated),
`plans/work/r19-research.md` (item 4 row → landed).

Failing first: `plugins/agents/test/templates.test.ts:34` pinned id list gains `'drawer'` (before `'lead'`) and
`byId.get('drawer')?.preset === 'drawer'`; `agent-presets.test.ts:489` pinned list gains `['drawer','builtin']`; a new
case resolves `drawer` and asserts `whiteboard.draw` allowed, `whiteboard.remove`, `fs.write`, `shell.run` not in the
allow list. Pinned lists per rule 8: grep `'qa-tester'` for any other list (today only those two tests).

UI proof (golden rule 9): the agents "new from template" picker shows the Drawer row. Desktop 1280 + phone 390
screenshots via one focused local browser file (`plugins/agents/test/agents-ui.effect.test.ts` with
`MAOCODE_SCREENSHOTS=1`), looked at; artifacts next to the plugin.

## Not in this plan

1. Memory page Role filter chip row (r19 item 4 point 4): slice 1 keeps `memory.list { scope: 'role:x' }` working, and
   the scope pill already prints `role:reviewer`. A filter row is a UI slice of its own (Linear filter chips, two
   panel instances independent per Writing-plugins rule 7) — propose to the lead, add to 31-deferred if declined.
2. Eval of built-in roles with `own` (rule 1: off until measured): evals plugin, one task with and without the block.
3. Guarding one role from writing another's scope: low likelihood, low cost of a wrong note (forget fixes it); no guard.

## Checks per slice (rule 15)

Local: the single test file of the slice, `node --run typecheck`, `node --run lint:changed`, `node --run fmt:check`,
`node --run regen -- --check` (contracts changed in slices 1, 2). Remote (`remote-test.sh`): `plugins/memory/test`,
`plugins/agent-presets/test`, `plugins/agent-loop/test/context-injection.test.ts prompt-prefix.test.ts`, one at a time.
