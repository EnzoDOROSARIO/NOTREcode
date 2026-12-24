import * as NodeServices from '@effect/platform-node/NodeServices'
import { describe, it } from '@effect/vitest'
import { Effect, Option } from 'effect'
import { expect } from 'vitest'
import { TestSelectCore } from '../src/test-select.ts'

/**
 * The heavy queue's admission and the leak check's setup, with the host modules it imports, are inputs of the runner, so
 * an edit to any ran the whole project. None decides which files run or what one loads, and every selected file runs
 * through them: their own tests, importers and readers answer for an edit. Every other input keeps the whole project.
 */

const root = '/checkout'
const admit = 'tooling/heavy-queue/admit.ts'
const leakSetup = 'tooling/test-leaks/global.ts'
const leaks = 'tooling/test-leaks/leaks.ts'
const hostModule = 'packages/host/src/node.ts'

const loads = new Map<string, ReadonlyArray<string>>([
  ['tooling/heavy-queue/test/heavy-queue.test.ts', [admit]],
  // Checks the temporary root the setup gives a run, and names the setup nowhere.
  ['tooling/test-leaks/test/run-root.test.ts', []],
  ['packages/a/test/imports-admit.test.ts', [admit]],
  ['packages/a/test/reads-setup.test.ts', []],
  ['packages/a/test/uses-host.test.ts', [hostModule]],
  ['packages/host/test/host.test.ts', []],
  ['packages/a/test/unrelated.test.ts', []],
])
const files = [...loads.keys()]
const inputs = ['vitest.config.ts', admit, leakSetup, leaks, hostModule, 'tooling/database-template/global.ts']
const modules = [...inputs, ...files]
const at = (module: string) => modules.indexOf(module)

const record = JSON.stringify({
  projects: {
    unit: {
      modules,
      config: { deps: [at('vitest.config.ts'), at(admit)] },
      globalSetup: { deps: [at(leakSetup), at(leaks), at(hostModule), at('tooling/database-template/global.ts')] },
      files: Object.fromEntries(files.map(file => [file, { deps: [at(file), ...(loads.get(file) ?? []).map(at)] }])),
    },
  },
})

const trace = Option.some(
  JSON.stringify({
    version: 1,
    files: Object.fromEntries(files.map(file => [file, { read: file.endsWith('reads-setup.test.ts') ? [leakSetup] : [], listed: [], probed: [] }])),
  }),
)

const answerFor = (input: { readonly paths: ReadonlyArray<string>; readonly status?: string; readonly traced?: boolean }) =>
  Effect.gen(function* () {
    const records = yield* TestSelectCore.foldRecords({ cwd: root, texts: [record] })

    return yield* TestSelectCore.answer({
      root,
      changes: input.paths.map(path => ({ status: input.status ?? 'M', path })),
      records,
      traces: input.traced === false ? Option.none() : TestSelectCore.foldTraces({ merged: trace, files: [] }),
      universe: Effect.succeed(files),
      text: () => Effect.succeed(''),
      after: file => Effect.succeed(Option.some(`after ${file}`)),
      before: file => Effect.succeed(Option.some(`before ${file}`)),
    })
  }).pipe(Effect.provide(NodeServices.layer))

describe('an edit to an input that starts or ends a run', () => {
  it.effect('selects the tests beside the admission and the ones that import it', () =>
    Effect.gen(function* () {
      const selection = yield* answerFor({ paths: [admit] })
      expect(selection).toMatchObject({
        _tag: 'Selected',
        files: ['packages/a/test/imports-admit.test.ts', 'tooling/heavy-queue/test/heavy-queue.test.ts'],
      })
    }),
  )

  it.effect('selects the tests beside the leak setup, also one that never names it, and the ones that read it', () =>
    Effect.gen(function* () {
      const selection = yield* answerFor({ paths: [leakSetup] })
      expect(selection).toMatchObject({
        _tag: 'Selected',
        files: ['packages/a/test/reads-setup.test.ts', 'tooling/test-leaks/test/run-root.test.ts'],
      })
    }),
  )

  it.effect('selects the users of a module the leak setup imports, not every file that ran after it', () =>
    Effect.gen(function* () {
      expect(yield* answerFor({ paths: [hostModule] })).toMatchObject({
        _tag: 'Selected',
        files: ['packages/a/test/uses-host.test.ts', 'packages/host/test/host.test.ts'],
      })
      expect(yield* answerFor({ paths: [leaks] })).toMatchObject({ _tag: 'Selected', files: ['tooling/test-leaks/test/run-root.test.ts'] })
    }),
  )

  it.effect('keeps the whole project for every other config or setup input, also beside one of these', () =>
    Effect.gen(function* () {
      for (const path of ['vitest.config.ts', 'tooling/vitest/trace-reads.ts', 'tooling/database-template/global.ts'])
        expect(yield* answerFor({ paths: [admit, path] })).toMatchObject({
          _tag: 'Full',
          reason: 'toolchain',
          paths: [path],
          // What the record knows about the other path is kept, so a cut run starts with it.
          why: { 'packages/a/test/imports-admit.test.ts': [`imports ${admit}`] },
        })
    }),
  )

  it.effect('keeps the whole project for a deleted one, and without a read trace to name its readers', () =>
    Effect.gen(function* () {
      expect(yield* answerFor({ paths: [admit], status: 'D' })).toMatchObject({ _tag: 'Full', reason: 'toolchain' })
      expect(yield* answerFor({ paths: [leakSetup], traced: false })).toMatchObject({ _tag: 'Full', reason: 'toolchain' })
    }),
  )
})
