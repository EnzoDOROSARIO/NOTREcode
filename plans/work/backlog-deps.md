> Status (2026-11-27): **Landed**. A (dependencies, readiness and split), B (tracker auto-start), C (panel and docs): zkqskltl, vkorotvs, lvtnsryp, qzpvkosx.

# Wave 5 plan: backlog dependencies, readiness, decomposition (+ §8.5 tracker auto-start)

Base `main@origin` (c1544295). `plugins/backlog` is identical there and in the planner checkout. Executors:
`node tooling/agent-workspace/main.ts <name>` (add `--revision <rev>` to start on a landed chunk). Always `node --run`,
never `pnpm run`; focused tests: `pnpm exec vitest run <file>` (or `-t '<name>'`).

## Goal and evidence

VISION §8.4 (○) asks for dependencies, readiness and decomposition. Half of it exists, unguarded:
1. `LinkRelation` already has `depends-on` / `blocks` (`contracts.ts:43`), `Item.parent` exists with an ancestor check
   (`service.ts:174-187`), `backlog.list { ready: true }` exists (`board.ts:17-26`), `backlog.get` returns `children`.
2. Gaps (read in code): `backlog.update addLinks` (`service.ts:296`) accepts any item target unvalidated: a `b:` prefix,
   a missing item, itself, or a cycle (A depends-on B, B depends-on A → both never ready). `isReady` ignores `blocks`
   links stored on the blocker and open children. No "why not ready". `backlog.start` starts a blocked item. No split
   operation; a parent never notices its children are done.
3. §8.5 (◐): GitHub/Linear sync imports issues with labels, `backlog.start` gives an isolated JJ workspace and a review
   gate; nothing connects them. A sync run by an automation has no project scope, so a start from it gets no workspace.
4. §9.9 (CPU/disk/concurrency budgets): **not a small addition** — budgets are spend counters folded from `usage.record`;
   concurrency is a live gauge at `runs.start`, CPU/disk need process sampling. Out of scope; only a per-source
   `maxActive` cap ships with §8.5. Lead: leave §9.9 ○ and say so in plans/14.

Baseline (this machine, load avg 44): `pnpm exec vitest run plugins/backlog/test/backlog.test.ts` → 15 pass, 5
`TestTimeoutError 2000ms` (all load; same tests pass alone). `linear-sync.test.ts` alone: 2 pass, the first in 1606 ms.
**Every new test that boots `session(...)` passes a timeout: `it.live(name, body, 20_000)` with the comment
`// boots the local runtime`.**

## Chunks

| Chunk | Executor             | Files (disjoint)                                                                                                                                   |
| ----- | -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| A     | flash-1              | `plugins/backlog/src/{contracts,settings,board,service}.ts`, `plugins/backlog/src/plugin.ts` (impl + exposure lines only), `plugins/backlog/test/{board,dependencies}.test.ts` (new) |
| B     | flash-2, after A1–A2 | `plugins/backlog/src/sync.ts`, `plugins/backlog/test/fake-linear.ts` (new), `plugins/backlog/test/linear-sync.test.ts`, `plugins/backlog/test/auto-start.test.ts` (new) |
| C     | flash-1, after A     | `plugins/backlog/ui/ready.html` (new), `plugins/backlog/src/plugin.ts` (contributeUi only), `plugins/backlog/package.json`, `packages/runtime/src/layout-builtin.ts`, `plugins/backlog/README.md`, `docs/catalog/backlog.md`, `.agents/skills/verify-maocode/references/feature-map.md` (backlog row only) |
| D     | lead                 | `pnpm-lock.yaml` (C adds a workspace dep), `packages/sdk/src/generated/*` + `docs/reference/*` (regenerate), `VISION.md` §8.4/§8.5, `plans/14`, `plans/17` |

Lead commits A1+A2 alone first (`feat(backlog): dependency, readiness and split contracts`); flash-2 then
`jj rebase -b @ -d <that commit>`. **Never touch**: `apps/web/**` (another session), `plugins/webmcp/**`,
`plans/28-goals-queue-todos.md`, `.agents/skills/real-model-ui-qa`, `docs/src/*`, `docs/reference/*`, `plugins/workspace-jj/**`,
`plugins/integration-queue/**`, `packages/runtime/src/{builtins,integration-queue-builtin}.ts` (integration-queue task),
`plugins/task-collab/**`, `plugins/triggers/**`, `plugins/budgets/**`, `plugins/backlog/test/{backlog.test,harness}.ts`.

---

## Chunk A — dependencies, readiness, split, roll-up (flash-1)

**A1. Contracts** (`plugins/backlog/src/contracts.ts`), additive only:
1. After `Board` (L167) add:
   ```ts
   /** Why an item is not ready; an empty list means ready. */
   export const ReadinessReason = Schema.Union([
     Schema.TaggedStruct('Closed', { status: ColumnId }),
     Schema.TaggedStruct('InProgress', { status: ColumnId }),
     Schema.TaggedStruct('Claimed', { holder: Principal, until: Count }),
     Schema.TaggedStruct('BlockedBy', { item: ItemId, status: ColumnId }),
     Schema.TaggedStruct('OpenChildren', { items: Schema.Array(ItemId) }),
   ])
   export type ReadinessReason = typeof ReadinessReason.Type
   export const Readiness = Schema.Struct({ id: ItemId, title: Title, status: ColumnId, priority: Priority, ready: Schema.Boolean, reasons: Schema.Array(ReadinessReason), dependsOn: Schema.Array(ItemId), children: Schema.Array(ItemId) })
   export type Readiness = typeof Readiness.Type
   ```
2. `backlogList` description (L215): replace the `ready` sentence with `` `ready` (true: open items nobody claims, whose blockers — `depends-on` links, and `blocks` links other items hold on them — are all done, and whose children are all closed; backlog.ready says why an item is not) ``.
3. New ops after `backlogGet`:
   ```ts
   export const backlogReady = defineOperation({
     id: 'backlog.ready', kind: 'query',
     description: 'Readiness: for one item (`id`) or every open item, whether an agent can start it now and, if not, why (closed, in progress, claimed, blocked by an open item, open children). Ready items first, by priority. Read-only.',
     input: Schema.Struct({ id: Schema.optionalKey(Schema.String), limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1000 }))) }),
     output: Schema.Array(Readiness), error: ReadError,
   })
   export const backlogSplit = defineOperation({
     id: 'backlog.split', kind: 'mutation',
     description: `Decompose an item into child items (parent link set). ${userAsked} Children default to the parent's priority and tags and land in the todo column; \`sequential: true\` makes each child depend on the previous one. When every child is closed and one is done, the parent moves to review (config \`parentWhenChildrenDone\`). A parent with open children is not ready.`,
     input: Schema.Struct({
       id: Schema.String,
       children: Schema.NonEmptyArray(Schema.Struct({ title: Title, body: Schema.optionalKey(Body), priority: Schema.optionalKey(Priority), tags: Schema.optionalKey(Tags), budgetMicros: Schema.optionalKey(Count) })).check(Schema.isMaxLength(50)),
       sequential: Schema.optionalKey(Schema.Boolean),
       expectedRevision: Schema.optionalKey(Count),
     }),
     output: Schema.Struct({ parent: Item, children: Schema.Array(Item) }), error: WriteError,
   })
   ```
4. `backlogStart.input` (L375): add `ignoreReadiness: Schema.optionalKey(Schema.Boolean).annotate({ description: 'Start even when the item has open blockers or open children. Default false: such a start is refused with the blockers.' })`; append to its description: `` Refused while the item is blocked or has open children (backlog.ready says why) unless `ignoreReadiness: true`. ``
5. `TrackerSource` (L430, used by chunk B): add
   ```ts
   /** Start an isolated run for a ready issue that carries `label`, or whose comment by one of `authors` contains `mention`. Off unless set: it spends tokens on outside input. */
   autoStart: Schema.optionalKey(Schema.Struct({
     project: Schema.NonEmptyString,
     label: Schema.optionalKey(Schema.NonEmptyString),
     mention: Schema.optionalKey(Schema.Struct({ text: Schema.NonEmptyString, authors: Schema.NonEmptyArray(Schema.NonEmptyString) })),
     agent: Schema.optionalKey(Schema.NonEmptyString),
     model: Schema.optionalKey(Schema.NonEmptyString),
     maxActive: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 20 }))),
     budgetMicros: Schema.optionalKey(Count),
   })),
   ```
6. `SyncReport` (L395): add `started: Schema.Array(Schema.Struct({ id: ItemId, runId: Schema.String })),` and
   `deferred: Schema.Array(ReconcileFlag),` (auto-start candidates not started, with why).
7. `operations` (L535): add `backlogReady`, `backlogSplit` after `backlogGet`.
8. `settings.ts` `BacklogSettings` (L24): add
   `/** What happens to a parent once every child is closed and one is done: \`review\` (default, a person moves it to done), \`done\`, or \`off\`. */ parentWhenChildrenDone: Schema.optionalKey(Schema.Literals(['review', 'done', 'off'])),`
9. Make `sync.ts` compile: both `SyncReport` literals (L146 `...report` path and L154 error branch) get `started: [], deferred: []`
   (L146: add the two keys to the `report` object at L35). Chunk B replaces this later.
Check: `node --run typecheck` → 0 errors (an operation without an impl type-checks). If `Schema.NonEmptyArray(...).check(Schema.isMaxLength(50))`
does not type, use `Schema.Array(...).check(Schema.isMinLength(1), Schema.isMaxLength(50))`.

**A2. Pure rules** (`plugins/backlog/src/board.ts`) — write `plugins/backlog/test/board.test.ts` FIRST (plain `it` from
`@effect/vitest`, an `item(id, patch)` helper building a full `Item` with `status: 'todo'`, links `[]`, parent null):
1. Tests (fail before: `BoardRules.index`/`readiness`/`cycle` do not exist → typecheck/run error):
   1. `B blocks A` (link stored on B) makes A not ready with `[{ _tag: 'BlockedBy', item: 'bbbb', status: 'todo' }]`; B done → `[]`.
   2. `A depends-on B` same; a dangling target (removed item) does not block.
   3. Parent P with child C in todo → P reasons `[{ _tag: 'OpenChildren', items: ['cccc'] }]`; C dropped → `[]`.
   4. Claimed (until > now) → `Claimed`; doing/review → `InProgress`; done/dropped → `Closed`.
   5. `cycle`: A→B→A returns `['aaaa','bbbb','aaaa']` (start and end equal); `A blocks B` + `A depends-on B` is a cycle;
      child C depends-on its parent P is a cycle (parent waits on child); a chain A→B→C returns `undefined`.
2. Impl inside `makeBoard` (keep `isReady` name, change its signature; its only caller is `service.ts` list):
   ```ts
   const index = (items: ReadonlyArray<Item>) => {
     const byId = new Map(items.map(item => [item.id, item]))
     const blockers = new Map<string, Set<string>>(); const children = new Map<string, Array<string>>()
     const add = (dependent: string, blocker: string) => blockers.set(dependent, (blockers.get(dependent) ?? new Set()).add(blocker))
     for (const item of items) {
       if (item.parent !== null) children.set(item.parent, [...(children.get(item.parent) ?? []), item.id])
       for (const link of item.links) {
         if (link.type !== 'item') continue
         if (link.relation === 'depends-on') add(item.id, link.target)
         if (link.relation === 'blocks') add(link.target, item.id)
       }
     }
     return { byId, blockers, children }
   }
   type BoardIndex = ReturnType<typeof index>
   const readiness = (item: Item, at: BoardIndex, now: number): ReadonlyArray<ReadinessReason> => { … }
   const isReady = (item: Item, at: BoardIndex, now: number) => readiness(item, at, now).length === 0
   ```
   `readiness`: Closed → `[Closed]` only; doing/review → `[InProgress]` only; else collect `Claimed` (claim live),
   one `BlockedBy` per blocker that exists and is not category done (sorted by id), `OpenChildren` with the children not
   closed (omit when none). `cycle(items)`: edges dependent→blocker plus parent→child; iterative DFS with
   white/grey/black colors over ids sorted; on a grey hit return the path slice + the repeated id. Export through
   `BoardRules` as `static readonly cycle = dependencyCycle` (pure, outside `makeBoard`); `index`, `readiness` returned
   from `makeBoard`.
3. Check: `pnpm exec vitest run plugins/backlog/test/board.test.ts` → all pass; `node --run typecheck` → 0 errors after A3.

**A3. Service** (`plugins/backlog/src/service.ts`). Write `plugins/backlog/test/dependencies.test.ts` FIRST, copying the
`live`/`session`/`scratch`/`as` pattern of `backlog.test.ts:27-30,55-61` with timeout `20_000`. One `describe('dependencies')`:
1. `update` refusals (fail before: today all three succeed): addLinks depends-on itself → `ItemInvalid`; on a missing id
   `zzzz` → `ItemInvalid`; A depends-on B then B depends-on A → `ItemInvalid` whose `message` contains `b:` ids of the
   cycle and `hint` names `removeLinks`. `target: 'b:<id>'` is stored as the bare id (fail before: stored with prefix).
2. `backlog.ready`: blocked A lists `BlockedBy`; `{ id: A }` returns one entry; unknown id → `ItemNotFound`;
   ready ones sort first.
3. `backlog.start` on blocked A → `TransitionRefused` whose hint lists `b:<blocker>` and `ignoreReadiness` (fail before:
   it starts). Do not run the agent here: assert refusal only (no `turns`).
4. `backlog.split { id: P, children: [{title:'one'},{title:'two'}], sequential: true }` → 2 children with `parent: P`,
   status `todo`, P's tags; child two depends-on child one; P `ready` false with `OpenChildren`; P activity has
   `split into b:…, b:…`. Split of a done item → `TransitionRefused`.
5. Roll-up: move both children to done (default caller is a person) → P in `review`, attention `review`, note names the
   children. With `backlog: { parentWhenChildrenDone: 'done' }` (second `session`) → P `done`. With both children
   `dropped` → P unchanged.
6. Exposure: `toolsList` includes `backlog.ready` and `backlog.split`.
Impl:
1. `list` (L208): `const at = board.index(all)`; filter `board.isReady(item, at, now)`.
2. New `ready(input)`: load all; with `id` → `load(id)` and that one; else items not `board.isClosed`. Map to
   `Readiness` (`dependsOn: [...(at.blockers.get(id) ?? [])].toSorted()`, `children: at.children.get(id) ?? []`),
   sort `ready` first then `byPriority`, slice `limit ?? 1000`.
3. `update` (L275): before `commit`, for `addLinks` of type `item`: `const target = ItemRefs.parse(link.target)`;
   undefined or `Option.isNone(yield* store.find(target))` → `ItemInvalid({ message: \`no item ${link.target}\`, hint: 'link an existing item (backlog.list shows ids)' })`;
   `target === item.id` → `ItemInvalid('an item cannot depend on itself')`; store the bare `target`. Then when any added
   link is `depends-on`/`blocks` or `parent !== undefined`: `const loop = BoardRules.cycle((yield* store.all()).map(each => each.id === next.id ? next : each))`;
   defined → `ItemInvalid({ message: \`that would make a dependency cycle: ${loop.map(id => 'b:' + id).join(' → ')}\`, hint: 'remove one of those links (backlog.update removeLinks) or pick another parent' })`.
4. `split(input)` in one `serialized`: load parent, `checkRevision`, closed → `TransitionRefused` (hint: reopen it with
   backlog.move first). Factor `create`'s body (L244-271, minus `serialized`) into `createItem(input, actor, at)`
   and call it per child with `{ status: board.columnFor('todo'), priority: child.priority ?? parent.priority, tags: child.tags ?? parent.tags, parent: parent.id }`;
   with `sequential`, child i>0 gets `withLink(... depends-on children[i-1].id)` then `commit(…, null)`. Parent:
   `commit(parent, { actor, kind: 'updated', text: \`split into ${ids}\` })`. Return `{ parent, children }` (latest reads).
5. Roll-up in `commit` (L134): before `store.put`, `const before = yield* store.find(next.id)`; after the publish, if
   `written.parent !== null && board.isClosed(written) && !(Option.isSome(before) && board.isClosed(before.value))`
   → `yield* rollup(written)`. `rollup` (define after `move`, L204) per this rule: mode `settings.parentWhenChildrenDone ?? 'review'`;
   off / parent missing / parent closed → nothing; siblings = `store.all()` with that parent; any open → nothing; none
   in category done → nothing; `done` → `move(parent, 'done', backlogService, \`all children done (${list})\`, { claim: null, attention: 'none', attentionNote: null })`;
   `review` and parent not already in review → `move(parent, 'review', backlogService, …, { attention: 'review', attentionNote: \`all children are done (${list}): move b:${parent.id} to done, or reopen a child\` })`.
   Recursion to the grandparent happens through `move` → `commit`.
6. `start` (L565-573), inside the claim block after the closed check, unless `input.ignoreReadiness === true`:
   `const blocking = board.readiness(item, board.index(yield* store.all()), now).filter(r => r._tag === 'BlockedBy' || r._tag === 'OpenChildren')`;
   non-empty → `TransitionRefused({ message: \`b:${item.id} is not ready\`, hint: \`finish ${ids} first (backlog.ready b:${item.id}), start a ready child, or pass ignoreReadiness: true\` })`.
7. Return `ready`, `split` from `makeBacklog` (L905).
8. `plugin.ts`: impls `contribute(backlogReady).impl({ name: 'sqlite', strength: 'default', run: backlog.ready })`,
   same for `backlogSplit`; add both to the `exposeTools` list (L48-61).
Check: `pnpm exec vitest run plugins/backlog/test/dependencies.test.ts plugins/backlog/test/board.test.ts` → pass;
then `plugins/backlog/test/backlog.test.ts` alone → no new failure (timeouts under load: rerun that test with `-t`).
"Before": run the new test file once before writing the A3 impl and paste the failing test names into the change body.

## Chunk B — §8.5 tracker label/mention → isolated run → review (flash-2)

Composition: tracker (label/mention) → `backlog.sync` (poll via `pollMinutes`, or a `webhook` trigger whose action is
`Invoke backlog.sync`) → auto-start step → `backlog.start { project }` (isolated JJ workspace) → review gate → item in review.
1. `test/fake-linear.ts`: move `fakeLinear` (linear-sync.test.ts L12-63) there, exported, with
   `fakeLinear(options: { issues?: ReadonlyArray<{ identifier: string; title: string; labels?: ReadonlyArray<string>; comments?: ReadonlyArray<{ id: string; body: string; user: string }> }> } = {})`;
   default = today's single `ENG-7` issue (labels `perf`, comment `c1` by Ana) so `linear-sync.test.ts` passes unchanged
   after it imports from `./fake-linear.ts`. Check: `pnpm exec vitest run plugins/backlog/test/linear-sync.test.ts` → 2 pass.
2. `test/auto-start.test.ts` FIRST (timeout 20_000; `initRepo(dirs.root)`, `workspaces: { workspacesDirectory: path.join(dirs.root, 'threads') }`,
   `turns: [{ text: ['done'] }, { text: ['done'] }]`, source `{ ...linearSource, autoStart: { project, label: 'maocode', maxActive: 1 } }`):
   1. Issues ENG-1 (label `maocode`), ENG-2 (label `maocode`), ENG-3 (no label). First sync report: `started` has 1 entry,
      `deferred` has the other labeled one with reason containing `maxActive 1`; ENG-3 neither.
   2. The started item: `untilItem(id, each => each.status === 'review')`, links include a `workspace` link under
      `<root>/threads`, a `thread` attempt; activity `claimed` by the agent.
   3. A second sync does not start the same item again (it has an attempt) and starts the other one (the first is in
      review, so `doing` count is 0).
   4. Mention: a fourth issue without the label, comment `@maocode please` by `ana` with `mention: { text: '@maocode', authors: ['ana'] }`
      → started; the same comment by `mallory` → not started, not deferred.
   5. Without `autoStart` (plain `linear-sync.test.ts`) `started` is `[]` (assert in that file: one line).
   6. Trigger composition (only if `triggers.create` is loaded in this harness: `yield* kernel.operation('triggers.create')`
      succeeds; else skip this block and note it): create `{ name: 'labeled', source: { type: 'timer', config: { every: '1h' } }, where: [{ path: 'data.action', equals: 'labeled' }], action: { _tag: 'Invoke', operation: 'backlog.sync', input: { source: 'lin' } } }`
      via `invokeEncoded`, then `triggers.fire { id, data: { action: 'labeled' } }` → `outcome: 'fired'`.
   Fail before: `autoStart` is ignored → `started` empty.
3. `sync.ts` impl: `remoteComments` unchanged. After the `missing` loop (L140) when `source.autoStart` is set:
   1. `const at = board.index(yield* backlog.store.all())`; mine = items with `external.source === source.id`, `external.state === 'open'`.
   2. Wanted: issue (from `fetched.issues` by key) labels include `label`, or a mirrored comment (`store.comments`,
      `externalId !== null`) whose `author.id` is `${source.kind}:${a}` for an `a` in `mention.authors` and whose body
      includes `mention.text` (case-insensitive). Skip items with any `relation === 'attempt'` link.
   3. `active` = mine in category doing with an attempt thread link; `slots = (maxActive ?? 1) - active`.
   4. Per wanted item by `byPriority`: not ready → `deferred.push({ id, reason: 'not ready: ' + reasons tags })`;
      `slots <= 0` → `deferred.push({ id, reason: \`maxActive ${max} reached\` })`; else set `budgetMicros` when the item
      has none and `autoStart.budgetMicros` is set (`backlog.serialized(load → commit(…, { actor, kind: 'updated', text: 'auto-start budget' }))`),
      then `kernel.invoke(backlogStart, { id, project, agent?, model? })`; success → `started.push({ id, runId })`, `slots -= 1`;
      failure → `deferred.push({ id, reason: \`start failed: ${error._tag}\` })` (never fails the sync).
   5. Wrap the step in `Effect.withSpan('backlog auto-start', { attributes: { source: source.id, started: n } })`.
4. Check: `pnpm exec vitest run plugins/backlog/test/auto-start.test.ts plugins/backlog/test/linear-sync.test.ts` → pass.

## Chunk C — panel, docs, catalog (flash-1, after A)

1. `plugins/backlog/ui/ready.html`: copy `plugins/task-collab/ui/tasks.html` (postMessage `mao.invoke`); list
   `backlog.ready {}`: per item `b:<id> title`, `ready` or the reasons as text (`blocked by b:x (todo)`, `2 open children`,
   `claimed by agent:a`); 44 px rows, wraps at 390 px. Read-only.
2. `plugin.ts`: `contributeUi({ plugin: 'backlog', entries: [{ _tag: 'PanelKind', plugin: 'backlog', id: 'backlog.ready', title: 'Ready work', icon: 'list-checks', multiple: false, source: { _tag: 'Frame', path: 'ui/ready.html' } }] })`
   (import from `@maocode/docklayout/contracts`); `package.json` adds `"@maocode/docklayout": "workspace:*"`.
3. `packages/runtime/src/layout-builtin.ts` L13: `uiPackages` gains `backlog: '@maocode/backlog'` (without it
   `ui.module` refuses the frame). Note for lead: `task-collab` and `agent-mail` frames are missing there too.
4. Test (append to `dependencies.test.ts`): `ui.contributions` includes `{ _tag: 'PanelKind', id: 'backlog.ready' }`
   (pattern `task-collab.test.ts:222-225`).
5. Docs: README — Lifecycle gets "Dependencies and decomposition" (edges, readiness reasons, cycle refusal, split,
   roll-up, start refusal) and Tracker sync gets "Auto-start" with the webhook trigger JSON; Configuration table rows
   `parentWhenChildrenDone`, `sources[].autoStart`; Channels list adds `ready/split`; Proof rows for the 3 new test
   files; Limits: a blocked parent does not block its children; GitHub/Linear parent and relation fields are not synced.
   `docs/catalog/backlog.md`: use case 4 "Split work and start what is ready". Feature map row (L30): add
   `backlog.ready` `backlog.split` in sorted order.
6. Check: `pnpm exec vitest run plugins/backlog/test/dependencies.test.ts` → pass; `node --run lint` → no new finding.

## Done criteria (each chunk, then lead once)

1. `pnpm exec vitest run plugins/backlog/test` → all pass (timeouts under load: rerun the file alone).
2. `pnpm exec vitest run plugins/task-collab/test` → pass (roll-up runs inside `commit`, which `backlog.done` uses).
3. `node --run typecheck` → 0 errors; `node --run lint` → passes the ratchet (no cap raised); `node --run fmt:check` → clean.
4. Lead: `pnpm install` (lockfile), `node --run sdk:gen`, `node --run docs:build` regenerate; `pnpm exec vitest run verification/test/feature-map.test.ts` pass.

## Traps

1. Load: session tests take ~1.6 s alone; 2 s default → always pass `20_000`. A timeout under parallel load is not a bug.
2. `commit` is called inside `serialized` everywhere: never call `serialized` from `rollup` (the semaphore has 1 permit → deadlock).
3. `ItemRefs.parse('b:k3f9')` returns `k3f9`; `parse('9999')` is undefined (ids need a letter): use ids from `create`.
4. The test caller without `as(...)` is a person: it may move to done; `as(alice)` cannot.
5. The auto-start step must run after the pull loop and outside `backlog.serialized` (`backlog.start` takes the lock).
6. Write ops' descriptions keep `Runs only when the user asked.` (`userAsked`).
