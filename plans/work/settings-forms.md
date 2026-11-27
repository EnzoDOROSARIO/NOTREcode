> Status (2026-11-27): **Landed**. Shared typed controls, reuse in the plugin manager, and browser tests: vlywpsoo, rxkxkzru, xnlloyrq.

# settings-forms — one set of typed controls for Settings and the plugin manager (VISION §2.18, plans/14 X-17)

## Goal and evidence (measured 2026-11-26 on main@origin 5ade5306)

1. Settings draws a control per shape (`apps/web/src/web/views/setting-shape.ts` reads the JSON Schema,
   `setting-fields.ts` draws it). A **list of objects** and **any union that is not all literals** fall back to a JSON
   textarea (`setting-shape.ts:90` `primitive(item) ? list : json`, `:61` union → json, `:106` record of non-primitive).
2. Measured with the script in step 0: **218 settings, 15 draw JSON**: `server.tokens`, `inbox.directory`,
   `budgets.budgets`, `backlog.columns`, `backlog.sources`, `external-hooks.hooks`, `policies.rules`,
   `project-checks.checks`, `agent-presets.presets` (9 lists or records of objects), plus `secrets`
   (`additionalProperties: true`) and 5 `<id>.config` (`{"not":{"type":"null"}}`, a plugin with no config Schema).
   Those last 6 stay JSON on purpose. Nested unions also exist: `web-tools.search.providers[]` (tagged by `id`:
   brave/tavily/exa/searxng/duckduckgo) and `agent-presets.presets[].tools` (string | object).
3. The plugin manager's config form (`plugin-manager-body.ts:183-256` `configFields` / `configFromForm`, `:828-923`
   `controlView` / `configView`) is a second, weaker form: checkbox, select, text, number, JSON only, no bounds, no
   lists, no nesting. It must draw the same controls as Settings.
4. `SettingInfo.deprecated` (`plugins/config/src/contracts.ts:60`, `{ since, removeAfter?, replacement?, reason }`) is
   on main but Settings never shows it (`grep -n deprecat apps/web/src/web/views/config-body.ts` → nothing).
   The plugin manager cannot show it: `PluginDetail.configSchema` is JSON Schema and the annotation is dropped by
   `toJsonSchemaDocument` (`packages/runtime-contracts/src/settings.ts:112`). Out of scope; say so in the report.

## Rules for the executor

1. Work in your own workspace: `node tooling/agent-workspace/main.ts settings-forms` from
   `/Users/astahmer/dev/maocode-threads/thread-410c9f`, then work only in `/Users/astahmer/dev/maocode-threads/agent-settings-forms`.
   Do not commit; the lead commits.
2. Do NOT touch: `apps/web/src/web/main.ts`, `apps/web/src/web/views/thread-view.ts`, `apps/web/src/web/{errors,thread-panel}.ts`,
   `apps/web/src/dev.ts`, `plugins/webmcp/**`, `plans/28-*`, `.agents/skills/real-model-ui-qa/**`, anything under
   `packages/` or `plugins/` (this task is web-only).
3. Files you edit: `apps/web/src/web/views/{setting-shape,setting-fields,config-body,plugin-manager,plugin-manager-body}.ts`,
   `apps/web/test/{setting-shape,plugin-manager}.test.ts`, new `apps/web/test/settings-forms.scene.test.ts`,
   `apps/web/test/plugins.system.test.ts` (2 lines, step 9), `apps/web/README.md` (1 row), `plans/14-gap-audit.md` (X-17 row).
4. Use `node --run` / `pnpm exec vitest run <file>`, never `pnpm run` in loops. Default test timeout is 2 s; a timeout
   under load: rerun that file alone before debugging.
5. No `as` casts, no `catchCause`/`orElseSucceed`, arrow functions, one object argument for new functions with 3+ params.
6. No new operation, no exposure or permission change (quality rules 1-3 do not apply: say "no new operation" in the report).

## Step 0 — measurement script (before and after)

Create `.tmp/count-json-shapes.ts` in your workspace (`.tmp/` is git-ignored; delete it at the end):

```ts
import { builtinPlugins } from '../packages/runtime/src/index.ts'
import { SettingsCatalog } from '../plugins/config/src/registry.ts'
import { SettingShape } from '../apps/web/src/web/views/setting-shape.ts'
const settings = SettingsCatalog.make({ builtins: builtinPlugins }).plugins.flatMap(plugin => plugin.settings)
const isJson = (shape: ReturnType<typeof SettingShape.of>) => shape.kind === 'json' || (shape.kind === 'nullable' && shape.inner.kind === 'json')
const json = settings.filter(info => isJson(SettingShape.of(info.jsonSchema, { secret: info.secret })))
console.log(`total ${settings.length} json ${json.length}: ${json.map(info => info.key).join(' ')}`)
```

Run `node .tmp/count-json-shapes.ts` → before: `total 218 json 15`. After step 2 expect `json 6`
(`secrets` + five `*.config`). Paste both lines in the report.

## Step 1 — tests first (they must fail now)

1. `apps/web/test/setting-shape.test.ts`: replace the first two `expect`s of `'falls back to JSON only for shapes no
   control draws'` (list of structs, String|Struct union) with a new `it('reads lists of objects and unions')`:
   1. `shapeOf(jsonOf(Schema.Array(Schema.Struct({ id: Schema.String }))))` → `{ kind: 'list', item: { kind: 'object', fields: [{ name: 'id', … required: true, description: '' }] } }`.
   2. Tagged: `const provider = shapeOf(jsonOf(Schema.Union([Schema.Struct({ id: Schema.Literal('brave'), key: Schema.String }), Schema.Struct({ id: Schema.Literal('searxng'), url: Schema.String })])))`
      → `provider.kind === 'union'`, `provider.tag === 'id'`, variant labels `['brave', 'searxng']`.
   3. Untagged `Schema.Union([Schema.String, Schema.Struct({ a: Schema.Number })])` → `kind: 'union'`, `tag: undefined`, labels `['Text', 'Fields']`.
   4. `SettingShape.variantIndex(provider, { id: 'searxng', url: 'x' })` → `1`; `variantIndex(untagged, 'hi')` → `0`; `variantIndex(provider, 42)` → `-1`.
   5. `SettingShape.at(provider, ['url'], { id: 'searxng', url: 'x' })` → `{ kind: 'string', secret: false }`.
   6. `defaultFor(provider)` → `{ id: 'brave', key: '' }`; `problemOf(provider, { id: 'nope' })` contains `'matches none of its kinds'`.
   7. `SettingShape.issueOf(shape, { windowSeconds: 0, maxDefects: 3 })` → `{ path: ['windowSeconds'], message: <the same text problemOf returns> }`.
   8. `applyAt({ shape: nullableShape, root: null, path: ['$on'], value: true })` → `defaultFor(inner)`; `value: false` → `null`;
      a plain path sets the value (same as `setIn`).
   Keep the `shapeOf('not a schema')` → json expectation.
2. New `apps/web/test/settings-forms.scene.test.ts`, copying the pattern of `apps/web/test/backlog.scene.test.ts`
   (same-name Command stand-ins; here WITH args so `Scene.Command.expectExact` compares the value sent):
   ```ts
   const setValue = Command.define('SetConfigValue', { args: { key: Schema.String, value: Schema.Json }, messages: [Message.Saved, Message.Refused], execute: () => Effect.die('scene') })
   ```
   Read `SettingInfo` / `EffectiveSetting` in `plugins/config/src/contracts.ts` and write `info(...)` / `setting(...)`
   builders filling every field; `jsonSchema` comes from `Schema.toJsonSchemaDocument(schema).schema` (see `jsonOf` in
   setting-shape.test.ts). Settings cases use `body` from `config-body.ts`, model from `config.ts` `Model`:
   1. List of objects `backlog.columns`-like (`Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String }))`,
      value `[{ id: 'todo', name: 'Todo' }]`): `Scene.expect(Scene.selector('[data-key="x.columns"] fieldset'))` exists and
      no `textarea`; click the `Add` button inside the row → `Scene.Command.expectExact(setValue({ key: 'x.columns', value: [{ id: 'todo', name: 'Todo' }, { id: '', name: '' }] }))`.
   2. Tagged union (provider schema above, value `{ id: 'brave', key: 'secret:BRAVE' }`): the variant select
      (`Scene.label('x.provider kind')`) has value `brave`; the `id` field is NOT drawn as its own input;
      `Scene.change(Scene.label('x.provider kind'), 'searxng')` → `expectExact(setValue({ key: 'x.provider', value: { id: 'searxng', url: '' } }))`.
   3. Deprecated: an `info` with `deprecated: { since: '2026-11-01', removeAfter: '2027-03-01', replacement: 'runs.leaseMillis', reason: 'Leases replaced polling.' }`
      → `Scene.expect(Scene.selector('[data-setting-deprecated="x.poll"]')).toContainText('Deprecated since 2026-11-01, removed after 2027-03-01. Leases replaced polling. Use runs.leaseMillis instead.')`.
   Plugin manager cases use `body` from `plugin-manager-body.ts`, `Message`/`Model` from `plugin-manager.ts`, a
   `PluginDetail` (read its fields in `plugins/plugin-manager/src/contracts.ts`) whose `configSchema` is the
   greeter Schema of `plugins.system.test.ts:45-47` plus `accounts: Schema.optionalKey(Schema.Array(Schema.Struct({ id: Schema.String })))`,
   `config: null`, and `configure = Command.define('ConfigurePlugin', { args: { id: Schema.String, config: Schema.NullOr(Schema.Json) }, messages: [Message.Changed, Message.Refused, Message.Failed], execute: () => Effect.die('scene') })`:
   4. Same controls: `#plugin-config-loud` has `role="switch"`, `#plugin-config-times` has `min="1"` and `max="3"`, the
      `accounts` row has an `Add` button and no textarea.
   5. Bounds refused before sending: `Scene.change('#plugin-config-times', '9')`, click `#plugin-config-save` →
      `Scene.Command.expectNone()` and `[data-field="times"] [role="alert"]` contains `from 1 to 3`.
   6. Saved: change times to `2`, click `#plugin-config-loud`, change `#plugin-config-greeting` to `hey`, click Save →
      `expectExact(configure({ id: 'greeter', config: { greeting: 'hey', loud: true, times: 2 } }))`.
   7. An emptied optional field is left out: `config: { greeting: 'hi', times: 2 }`, change `#plugin-config-times` to
      `''`, Save → `expectExact(configure({ id: 'greeter', config: { greeting: 'hi' } }))`.
3. Delete the `configFields` / `configFromForm` cases in `apps/web/test/plugin-manager.test.ts` (those functions go
   away in step 6). If the file is then empty, delete it.
4. Run `pnpm exec vitest run apps/web/test/setting-shape.test.ts apps/web/test/settings-forms.scene.test.ts` → red
   (missing `union`, `variantIndex`, `issueOf`, `applyAt`; JSON textareas; no deprecation). Paste the failing count.

## Step 2 — `setting-shape.ts`: lists of objects, unions, shared editing helpers

1. `Shape` gains `| { readonly kind: 'union'; readonly tag: string | undefined; readonly variants: ReadonlyArray<Variant> }`
   with `export interface Variant { readonly label: string; readonly shape: Shape }`.
2. `shapeOf` array (`:88-91`) and record (`:103-107`): accept any item/value shape except `json`
   (`item.kind === 'json' ? { kind: 'json' } : { kind: 'list', item }`). Delete `primitive` if now unused.
3. `unionShape` (`:53-63`): keep the null and enum handling; replace the final `{ kind: 'json' }` by: shapes =
   `withoutNull.map(branch => shapeOf(branch, { secret }))`; any `json` → `json`; else `{ kind: 'union', tag, variants }`.
   `tag` = the first property name that every branch (all `kind: 'object'`) has as a single literal (`const`, or `enum`
   of length 1), with distinct values; labels are those literals (`display`). Without a tag, label by kind:
   `{ boolean: 'Switch', enum: 'Choice', number: 'Number', string: 'Text', list: 'List', record: 'Entries', object: 'Fields', union: 'Choice', nullable: 'Optional', json: 'JSON' }`.
4. `variantIndex(shape, value)`: tagged → index whose tag literal equals `getIn(value, [tag])`; untagged → first
   variant whose shape `fits` the value (boolean/number/string by `typeof`, enum by `display` in options, list by
   `Array.isArray`, record/object by `asObject` and not array, nullable null-or-fits-inner, json always); none → `-1`.
5. `isWide`: union → `shape.variants.some(variant => isWide(variant.shape))`. `defaultFor`: union → `defaultFor(variants[0].shape)` (`null` when empty).
6. `shapeAt(shape, path, value: Schema.Json = null)`: thread `getIn(value, [head])` into each recursive call; union →
   `shapeAt(variants[Math.max(variantIndex(shape, value), 0)].shape, path, value)` (a union consumes no segment).
7. `issueOf(shape, value, path = [])` returns `{ path, message } | undefined` — rename the current `problemOf` body,
   returning the path of the failing leaf; add the union case: index `-1` →
   `` `${label(path)} matches none of its kinds. Pick one, or Reset.` ``, else recurse into that variant.
   `problemOf = (shape, value) => issueOf(shape, value)?.message`.
8. `applyAt({ shape, root, path, value, rootDefault })` — move the `$on` logic of `config-body.ts:101-118` here
   verbatim (toggled → `rootDefault` when `target` is `[]` and it is not null, else `defaultFor` of the inner shape;
   off → `null`; plain → `setIn`). Use `shapeAt(shape, target, root)`.
9. `invalidText(shape, path)` — move the message of `config-body.ts:137` here.
10. Export `variantIndex`, `issueOf`, `applyAt`, `invalidText` as statics on `SettingShape`. Check: step 1.1 green;
    `node .tmp/count-json-shapes.ts` → `json 6`.

## Step 3 — `setting-fields.ts`: Message-agnostic controls + union control

1. Remove the `./config.ts` import. `FieldContext` becomes generic:
   `{ key, root, invalid, h: HtmlBuilder<M>, idOf: (path) => string, draftOf: (path) => string | undefined, events: FieldEvents<M> }`
   with `export interface FieldEvents<M> { readonly edited: (path, text) => M; readonly committed: (path, text) => M; readonly set: (path, value: Schema.Json) => M }`.
   Replace `Message.EditedAt/CommittedAt/SetAt({ key, path, … })` by `context.events.*(path, …)`, `fieldId(context.key, path)`
   by `context.idOf(path)`, `context.model.drafts[draftKey(…)]` by `context.draftOf(path)`. Delete `draftKey` here.
2. Extract the `object` case into `objectView(context, shape, path, label, omit?: string)` that skips the field named `omit`.
3. Add `case 'union'`: a `select` (`id = idOf([...path, '$kind'])`, `AriaLabel(\`${label} kind\`)`,
   `DataAttribute('setting-union', key)`), a disabled selected `Pick one` option when the index is `-1`, one option per
   variant label; `OnChange(text => events.set(path, defaultFor(<variant with that label>.shape)))`. Below it the
   chosen variant: `objectView(…, shape.tag)` for an object variant, else `control(…)`.
4. Replace `settingControl` with `export const shapeControl = <M>(options: { h, shape, root, label, invalid, idOf, draftOf, events, key }) => control(...)`.
   Keep `fieldId`. The object `wide` check uses `isWide` from SettingShape.

## Step 4 — `config-body.ts`: use the shared helpers + deprecation

1. `rowView`: call `shapeControl({ h, shape, key: info.key, label: info.key, root: model.pending[info.key] ?? setting.value,
   invalid: model.errors[info.key] !== undefined, idOf: path => fieldId(info.key, path), draftOf: path => model.drafts[draftKey(info.key, path)],
   events: { edited: (path, text) => Message.EditedAt({ key: info.key, path, text }), committed: … CommittedAt, set: … SetAt } })`.
2. `setAt`: replace the `$on` block by `SettingShape.applyAt({ shape, root: model.pending[key] ?? setting.value, path, value, rootDefault: setting.default })`.
   `commitAt`: `shapeAt(shapeFor(info), path, model.pending[key] ?? <setting value>)` and the message `invalidText(shape, path)`.
3. Deprecation in `rowView`: `h.DataAttribute('deprecated', String(info.deprecated !== undefined))` on the `li`; after the
   description span: `h.span([h.Class(styles.deprecated), h.DataAttribute('setting-deprecated', info.key)], [deprecationText(info.deprecated)])`
   when present. `deprecationText` = `Deprecated since ${since}` + (`, removed after ${removeAfter}`) + `. ${reason}` +
   (` Use ${replacement} instead.`). `styles.deprecated = css.class({ color: 'warning-ink', fontSize: 'xs' })` (token exists).
4. Check: `pnpm exec vitest run apps/web/test/settings-forms.scene.test.ts -t Settings` → cases 1-3 green.

## Step 5 — `plugin-manager.ts`: model and messages

1. Model: add `pending: Schema.NullOr(Schema.Json)` (doc: the config as the form edited it, until saved); init `pending: null`.
   `drafts` doc becomes "Field text by path (`a/0/b`) while it is edited".
2. Message: remove `Drafted`; add `EditedAt: { path: Schema.Array(Schema.String), text: Schema.String }`,
   `CommittedAt: { path: …, text: Schema.String }`, `SetAt: { path: …, value: Schema.Json }`.

## Step 6 — `plugin-manager-body.ts`: same controls

1. Delete `FieldSchema`, `ObjectSchema`, `decodeField`, `decodeObject`, `ConfigField`, `configFields`, `fieldText`,
   `configFromForm`, `controlView`; keep `isRecord` only if still used.
2. `const shapes = new WeakMap<PluginDetail, Shape>()` + `formShape(detail)` = `SettingShape.of(detail.configSchema ?? {})`, cached.
   `formRoot(model, detail)` = `model.pending ?? detail.config ?? {}`. `optional(shape, name)` = the top-level object field is not required.
3. update: `Opened`, `Closed`, `ResetConfig`, `Changed` also reset `pending: null`.
   1. `EditedAt` → `drafts[path.join('/')] = text`.
   2. `CommittedAt` → `text.trim() === ''` on a one-segment path of an optional field → `SetAt` logic with `null`;
      else `parseText(at(shape, path, root), text)`: none → keep the draft, `fieldErrors[path[0]] = invalidText(...)`; some → `SetAt` logic.
   3. `SetAt` → `pending = applyAt({ shape, root, path, value })`, `drafts = {}`, drop `fieldErrors[path[0]]`.
   4. `SavedConfig` → `config` = root without top-level optional fields whose value is `null` or `''`;
      `issueOf(shape, config)` → `fieldErrors[issue.path[0] ?? '']`, no command; else `Configure({ id, config })`.
4. `configView`: `shape.kind !== 'object'` → `[]` (as before). One row per `shape.fields` entry, keeping
   `h.DataAttribute('field', name)`, a `label` with `For(idOf([name]))` for every kind, the description and the
   `fieldErrors[name]` alert; control = `shapeControl({ … path [name] via root, idOf: path => \`plugin-config-${path.join('--').replace(/[^A-Za-z0-9_-]/gu, '-')}\`, draftOf: path => model.drafts[path.join('/')], events: EditedAt/CommittedAt/SetAt })`.
   Note: `shapeControl` draws from `path = []`; pass the field's shape with `root` and render with a path prefix —
   add an optional `path` option to `shapeControl` (default `[]`) rather than slicing the root.
5. Delete now-unused style entries (`checkboxRow`, `switch`, `json`, …: `grep -n "styles\.<name>"` each).
6. Check: `pnpm exec vitest run apps/web/test/settings-forms.scene.test.ts apps/web/test/setting-shape.test.ts` → all green.

## Step 7 — docs

1. `apps/web/README.md` line 72 (`Config` row): add "the plugin manager's config form draws the same controls
   (`shapeControl`); lists of objects and unions get typed controls; a deprecated setting says since when and what replaces it".
2. `plans/14-gap-audit.md:500` X-17: status `done` · `6 of 218 settings draw JSON (secrets, 5 plugins with no config Schema)` ·
   proof `apps/web/test/setting-shape.test.ts`, `apps/web/test/settings-forms.scene.test.ts`.

## Step 8 — browser proof (one pair)

1. Load the `verify-maocode` skill; start ONE scratch instance as it says (`--port 0`, scripted model).
2. Settings, search `backlog.columns`: screenshot desktop (1280) and phone (390) to
   `apps/web/artifacts/desktop-settings-forms.png` and `apps/web/artifacts/phone-settings-forms.png`. The rows must
   show fieldsets with Add/Remove, no JSON textarea. Tear the instance down (only the PIDs you started).

## Step 9 — the system test that uses the old ids

`apps/web/test/plugins.system.test.ts`: ids are kept (`#plugin-config-greeting`, `-times`, `-save`). Two changes:
1. `:119` the bounds refusal now happens in the browser: replace the `seeText(page, '#plugin-error', …)` line with
   `seeText(page, '#plugin-config [data-field="times"] [role="alert"]', 'from 1 to 3')`.
2. `:122` `.check()` → `.click()` (the switch is a `button[role=switch]`).
Run it alone: `pnpm exec vitest run apps/web/test/plugins.system.test.ts` (system test, starts a browser; if it cannot
run in your sandbox, say so — do not skip silently).

## Done criteria (paste each result)

1. `node .tmp/count-json-shapes.ts` → `total 218 json 6: secrets …config` (then delete the script).
2. `pnpm exec vitest run apps/web/test/setting-shape.test.ts apps/web/test/settings-forms.scene.test.ts apps/web/test/config.system.test.ts apps/web/test/plugins.system.test.ts` → all pass.
3. `pnpm exec vitest run apps/web/test/bundle-budget.test.ts` → pass (setting-fields now loads with the plugin manager
   body too; if the budget trips, report numbers, do not raise it).
4. `node --run typecheck`, `node --run lint` (ratchet: no new findings), `node --run fmt`.
5. `jj diff --stat` touches only the files in Rules 3.

## Traps

1. `Scene.Command.expectExact` with an instance compares args structurally: key order does not matter, but `undefined`
   vs missing does — build values with no `undefined` fields.
2. A union consumes no path segment: `getIn`/`setIn` paths stay `[field]`, only `shapeAt`/`issueOf` look at the value.
3. The variant select id uses `$kind` (sanitized to `-kind`); do not reuse `idOf(path)`, the primitive variant's input owns it.
4. Do not wrap optional plugin fields in `nullable`: the system test fills `#plugin-config-times` directly; an absent
   optional field just shows empty and is pruned on Save.
5. `knip` gate: anything you stop importing (old exports from plugin-manager-body) must be deleted, not left exported.
