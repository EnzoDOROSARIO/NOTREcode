import * as NodeServices from '@effect/platform-node/NodeServices'
import { describe, it } from '@effect/vitest'
import { Effect, Option } from 'effect'
import { expect } from 'vitest'
import { TestSelectCore } from '../src/test-select.ts'

/**
 * The web build checks (`apps/web/test/bundle-budget.test.ts`, `apps/web/test/scenes-production.test.ts`) call Vite and
 * read the modules it rendered, so a page source is their input although no record names it — the test process imports
 * neither a view nor a shell component. In-process; the record, the sources and the change are given, so each case is
 * one call of the shipped `answer`.
 *
 * Split out of `tree-guards.ts` (2026-12-08): as guards they ran on every landing, 43 recorded seconds of the gate's
 * floor (`results.json`, 84acee08). Now a change to a page source adds them, and every other landing leaves them to
 * main-check's whole unit project after the push.
 */

const root = '/checkout'

const record = JSON.stringify({
  projects: {
    unit: {
      modules: [
        'apps/web/src/web/views/home.ts',
        'tooling/bundle/measure.ts',
        'apps/web/test/view.test.ts',
        'apps/web/test/bundle-budget.test.ts',
        'apps/web/test/scenes-production.test.ts',
      ],
      files: {
        'apps/web/test/view.test.ts': { deps: [2, 0] },
        'apps/web/test/bundle-budget.test.ts': { deps: [3, 1] },
        'apps/web/test/scenes-production.test.ts': { deps: [4, 1] },
      },
    },
  },
})

const bundleChecks = ['apps/web/test/bundle-budget.test.ts', 'apps/web/test/scenes-production.test.ts']

/** `answer` asks for the platform services its readers may use; the sources here are in memory and use none. */
const selected = (path: string) =>
  Effect.gen(function* () {
    const records = yield* TestSelectCore.foldRecords({ cwd: root, texts: [record] })
    const answer = yield* TestSelectCore.answer({
      root,
      changes: [{ status: 'M', path }],
      records,
      traces: Option.none(),
      universe: Effect.succeed(['apps/web/test/view.test.ts', ...bundleChecks]),
      text: () => Effect.succeed(''),
      after: () => Effect.succeed(Option.some('export const home = 1\n')),
      before: () => Effect.succeed(Option.some('export const home = 0\n')),
    })

    return answer
  }).pipe(Effect.provide(NodeServices.layer))

describe('web build inputs', () => {
  it.effect('an edited view selects the two bundle checks, which no record names for it, and the file that loaded it', () =>
    Effect.gen(function* () {
      const answer = yield* selected('apps/web/src/web/views/home.ts')
      if (answer._tag !== 'Selected') return expect.fail(`the view change forced ${answer.reason}`)
      expect(answer.files).toStrictEqual(['apps/web/test/bundle-budget.test.ts', 'apps/web/test/scenes-production.test.ts', 'apps/web/test/view.test.ts'])
      expect('added' in answer ? answer.added : undefined).toContain('web-build-readers')
    }),
  )

  it.effect('an edited module outside the page sources runs only what the record names', () =>
    Effect.gen(function* () {
      const answer = yield* selected('tooling/bundle/measure.ts')
      if (answer._tag !== 'Selected') return expect.fail(`the helper change forced ${answer.reason}`)
      expect(answer.files).toStrictEqual(bundleChecks)
      expect('added' in answer ? answer.added : undefined).toBeUndefined()
    }),
  )
})
