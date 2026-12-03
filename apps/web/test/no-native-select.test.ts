import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'

/**
 * No native `select` in the web UI (owner round 3: \"we should ban using native select; always prefer ours\"): a view
 * draws `SelectField` (`@maocode/web-plugin/select-field`, ui-kit's Select). The files below still draw one and are
 * being moved; the list only shrinks, and a file that no longer needs its place fails until it is removed.
 */
const stillNative: ReadonlyArray<string> = [
  'apps/web/src/web/gallery-page.ts',
  'apps/web/src/web/replay/replay-page.ts',
  'apps/web/src/web/views/backlog-component.ts',
  'apps/web/src/web/views/budgets-component.ts',
  'apps/web/src/web/views/islands/members-component.ts',
  'apps/web/src/web/views/islands/portals-component.ts',
  'apps/web/src/web/views/onboarding-component.ts',
  'apps/web/src/web/views/palette-component.ts',
  'apps/web/src/web/views/profiles-component.ts',
  'apps/web/src/web/views/setting-controls.ts',
  'apps/web/src/web/views/traces-component.ts',
  'plugins/goals/src/ui/goals.ts',
  'plugins/thread-notify/src/ui/subscriptions.ts',
]

/** A native select drawn by a view: `h.select`, `context.h.select`, a `<select` in markup or `createElement('select')`. */
const nativeSelect = /\bh\.select\b|<select\b|createElement\('select'\)/u

describe('the web UI draws no native select', () => {
  it.effect('every select is the SelectField, apart from the files still being moved', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = path.resolve(import.meta.dirname, '..', '..', '..')
      const walk = (directory: string): Effect.Effect<ReadonlyArray<string>, unknown, FileSystem.FileSystem> =>
        Effect.gen(function* () {
          if (!(yield* fs.exists(directory))) return []
          const entries = yield* fs.readDirectory(directory)
          const nested = yield* Effect.forEach(entries, entry =>
            Effect.gen(function* () {
              const full = path.join(directory, entry)
              const stat = yield* fs.stat(full)
              if (stat.type === 'Directory') return entry === 'node_modules' ? [] : yield* walk(full)
              return /\.(ts|js)$/u.test(entry) ? [full] : []
            }),
          )
          return nested.flat()
        })
      const plugins = yield* fs.readDirectory(path.join(root, 'plugins'))
      const roots = [
        path.join(root, 'apps/web/src'),
        ...plugins.flatMap(plugin => [path.join(root, 'plugins', plugin, 'src/ui'), path.join(root, 'plugins', plugin, 'ui')]),
      ]
      const files = (yield* Effect.forEach(roots, walk)).flat()
      const offenders: Array<string> = []
      for (const file of files) if (nativeSelect.test(yield* fs.readFileString(file))) offenders.push(path.relative(root, file))
      assert.deepStrictEqual(
        offenders.toSorted(),
        [...stillNative].toSorted(),
        'a view draws SelectField, not a native select; shrink stillNative as files move',
      )
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
