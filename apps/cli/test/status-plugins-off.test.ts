import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema, type Scope } from 'effect'
import { runCliIn, scratch } from './harness.ts'

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout?: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

/**
 * The module specifiers a source text imports, re-exports or reaches with `import()`: both quote styles, and the
 * specifier of a side-effect import (`import 'x'`). A command module that names a plugin this way keeps that package in
 * its own graph whatever the call does with it, so the reading has to come from the source, not from a call site.
 */
const specifiers = (text: string): ReadonlyArray<string> => [...text.matchAll(/(?:\bfrom|\bimport)\s*\(?\s*(['"])([^'"\n]+)\1/gu)].map(match => match[2] ?? '')

/** What each command module may no longer name: one row per module, the packages it reads through the kernel instead. */
const readsById: ReadonlyArray<{ readonly module: string; readonly packages: ReadonlyArray<string> }> = [
  { module: 'status.ts', packages: ['@notrecode/inbox', '@notrecode/models'] },
  { module: 'completions.ts', packages: ['@notrecode/agent-loop', '@notrecode/runs', '@notrecode/threads'] },
]

/** The packages one command module imports, of the ones it must now read by operation id. */
const named = (options: { readonly text: string; readonly packages: ReadonlyArray<string> }) =>
  options.packages.filter(plugin => specifiers(options.text).some(specifier => specifier === plugin || specifier.startsWith(`${plugin}/`)))

const StatusJson = Schema.Record(Schema.String, Schema.Unknown)
const decodeStatusJson = Schema.decodeUnknownSync(Schema.fromJsonString(StatusJson))

describe('a command reads a plugin by operation id, not by import', () => {
  live(
    'status and __complete import none of the plugins they read',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        for (const row of readsById) {
          const text = yield* fs.readFileString(path.join(import.meta.dirname, '..', 'src', 'commands', row.module))
          assert.deepStrictEqual(
            named({ text, packages: row.packages }),
            [],
            `${row.module} imports a plugin it should read by operation id: absent plugins answer nothing, an import cannot`,
          )
        }
      }),
    30_000,
  )

  live(
    'status reads the inbox and the model as absent when those two plugins are off, and prints the same keys',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const notre = (args: ReadonlyArray<string>) => runCliIn({ home: dirs.home, project: dirs.project, args })

        // Both plugins on: the fields are there, the inbox counted and the model named — the baseline the next run is
        // compared with, so a field that merely moved shows up as a difference.
        const on = yield* notre(['status', '--json'])
        assert.isTrue(on.success, on.output)
        const enabled = decodeStatusJson(on.stdout)
        assert.isNotNull(enabled.inbox, 'the inbox counts are served while the inbox is on')
        assert.isString(enabled.model, 'the model is named while the models plugin is on')
        // `--json` carries each source's answer whole, never only the two counts the Activity block prints: `inbox.counts`
        // answers `byKind` (and `unseen`), and a script reading `notre status --json` gets the same shape the operation does.
        const counts = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Struct({ inbox: Schema.Struct({ byKind: Schema.Array(Schema.Json) }) })))(
          on.stdout,
        )
        assert.isTrue(Array.isArray(counts.inbox.byKind), 'the inbox counts carry the per-kind rows inbox.counts answers')

        // The installation turns both off: the two fields read `null` — the reading `readRunning` already gives an
        // unserved operation — and every other key stays exactly where it was.
        yield* fs.writeFileString(
          path.join(dirs.home, 'config.json'),
          JSON.stringify({ plugins: { builtin: { inbox: { enabled: false }, models: { enabled: false } } } }),
        )
        const off = yield* notre(['status', '--json'])
        assert.isTrue(off.success, off.output)
        const disabled = decodeStatusJson(off.stdout)
        assert.isNull(disabled.inbox, 'an inbox nobody serves is null, never zeroed counts')
        assert.isNull(disabled.model, 'a model plugin nobody serves is null, never a model')
        assert.deepStrictEqual(Object.keys(disabled).sort(), Object.keys(enabled).sort(), 'the same reading, missing nothing else')

        // And the screen a person reads leaves both rows out rather than printing an empty value.
        const block = yield* notre(['status'])
        assert.isTrue(block.success, block.output)
        assert.notMatch(block.stdout, /^ {2}inbox /mu)
        assert.notMatch(block.stdout, /^ {2}model /mu)
      }),
    40_000,
  )
})
