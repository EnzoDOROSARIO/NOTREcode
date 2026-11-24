import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { measureWeb, webBudgets } from '../src/bundle-size.ts'

/** The settings panels whose update and view load with their own chunk (`Bundle.lazy`), not with the page. */
const lazyBodies = ['plugin-manager-body', 'config-body', 'plugins-body', 'usage-body', 'budgets-body']

describe('web bundle budget', () => {
  it.effect(
    'the page loads under its gzip budgets, without the settings bodies, the pairing page or XState',
    () =>
      Effect.gen(function* () {
        const measured = yield* measureWeb()
        const initialModules = measured.chunks.filter(chunk => chunk.initial).flatMap(chunk => chunk.modules.map(module => module.id))
        for (const body of lazyBodies) {
          assert.isTrue(
            measured.chunks.some(chunk => chunk.isDynamicEntry && chunk.fileName.includes(`/${body}-`)),
            `${body} has no lazy chunk: keep the bundle's update and view behind Bundle.lazy`,
          )
          assert.notInclude(initialModules.join('\n'), `/views/${body}.ts`, `${body} is loaded with the page`)
        }
        assert.deepStrictEqual(
          initialModules.filter(id => id.endsWith('/web/pair.ts') || id.includes('/node_modules/xstate/') || id.includes('/relay/src/client.ts')),
          [],
          'the pairing page, the relay client and XState load only when used',
        )
        const sizes = `entry ${measured.entryGzipBytes} B gz, initial ${measured.initialGzipBytes} B gz (run \`node apps/web/src/bundle-size.ts\` for the largest modules)`
        assert.isAtMost(measured.entryGzipBytes, webBudgets.entryGzipBytes, `entry chunk over its budget: ${sizes}`)
        assert.isAtMost(measured.initialGzipBytes, webBudgets.initialGzipBytes, `initial chunks over their budget: ${sizes}`)
      }),
    // A real Vite production build of the whole UI; ~3 s on an M-series laptop, so the 2 s default is too tight.
    30_000,
  )
})
