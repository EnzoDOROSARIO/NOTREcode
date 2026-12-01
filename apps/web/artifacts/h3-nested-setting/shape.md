# Settings › a nested switch keeps its siblings

Settings draws a value that may be off (`Schema.NullOr`) as a switch. Inside a group — `options.limit` under
`Schema.Struct({ name, options: Schema.Struct({ mode, limit: NullOr(Int) }) })` — switching the inner field on wrote the
whole setting away: `applyAt` (`apps/web/src/web/views/setting-shape.ts`) reached the switched-on default with
`return defaultFor(...)` instead of writing it at `target` inside `root`, so `{ name, options: { mode, limit: null } }`
became `2`. Every sibling field went with it, and the form drew a number where a group was.

The switching-off path at the line above already used `setIn(root, target, null)`; the switching-on path now uses
`setIn(root, target, defaultFor(...))` too. The two branches differ only in the value they write.

Two shapes keep their meaning:

- a root toggle (`target = []`): `setIn(root, [], v)` returns `v` (`apps/web/src/web/views/setting-shape.ts`, `setIn`),
  so a whole-setting switch is unchanged;
- a root toggle with `rootDefault` set: the explicit default still wins, before the `setIn` line.

`defaultFor`, `shapeAt`, `setIn`, the persisted schema and the save commands are untouched, so the value the form sends
and the value the runtime validates are the same as before — only the object around the new value is preserved.
`config-component.ts` and `plugin-manager-component.ts` already call `applyAt` and needed no change.

## Proof

`apps/web/test/h3-nested-setting-toggle.test.ts`, three cases, no mocks, built from the same `jsonOf` helper as
`apps/web/test/setting-shape.test.ts` so the number's default is the `minimum` the schema declares (2):

1. switching on writes the inner default at the path — `['options','limit','$on']` with `value: true` over
   `{ name: 'keep', options: { mode: 'safe', limit: null } }` is `{ name: 'keep', options: { mode: 'safe', limit: 2 } }`;
2. switching off keeps both siblings — the same path with `limit: 5` and `value: false` is
   `{ name: 'keep', options: { mode: 'safe', limit: null } }`;
3. a root switch still uses the configured default — `Schema.NullOr(Schema.Struct({ a: Int }))` with `rootDefault`
   `{ a: 9 }` is `{ a: 9 }`.

Red on the previous revision, case 1 only: `expected 2 to deeply equal { name: 'keep', options: { mode: 'safe',
limit: 2 } }`. Cases 2 and 3 were green before and after; they guard the change. `apps/web/test/setting-shape.test.ts`
(8 cases, including the root-toggle assertions) stays green.

## Not captured here

No screenshots: this is a pure-function change in the shape model, and the form's rendering of the same value is
unchanged — the defect was the value handed to it, which the test pins directly.
