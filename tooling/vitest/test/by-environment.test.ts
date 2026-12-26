import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import type { TestSpecification } from 'vitest/node'
import { ByEnvironment } from '../by-environment.ts'

interface TestProject {
  readonly name: string
  readonly config: {
    readonly environment: string
    readonly isolate: boolean
    readonly sequence: { readonly groupOrder: number }
  }
}

const projectOf = (name: string, environment = 'node'): TestProject => ({
  name,
  config: { environment, isolate: false, sequence: { groupOrder: 0 } },
})

// SAFETY: BaseSequencer.sort and the grouping only read moduleId, project.name and these config fields.
const specification = (moduleId: string, project: TestProject): TestSpecification => ({ moduleId, project }) as TestSpecification

const context = (root: string, options: { readonly durations: ReadonlyMap<string, number>; readonly failed: ReadonlySet<string> | undefined }) =>
  ({
    config: { root },
    cache: {
      getTestSpecificationResult: (spec: TestSpecification) => ({
        failed: options.failed?.has(spec.moduleId) ?? false,
        duration: options.durations.get(spec.moduleId) ?? 0,
      }),
    },
  }) as never

const sortSpecifications = async (input: {
  readonly root: string
  readonly specs: ReadonlyArray<TestSpecification>
  readonly durations?: ReadonlyMap<string, number>
  readonly failed?: ReadonlySet<string>
  readonly redFirst?: ReadonlyArray<string> | undefined
}) => {
  const Sequencer = ByEnvironment.sequencer(input.redFirst ?? [])
  const durations = input.durations ?? new Map<string, number>()

  return new Sequencer(context(input.root, { durations, failed: input.failed })).sort([...input.specs])
}

const sort = async (input: {
  readonly root: string
  readonly files: Readonly<Record<string, string>>
  readonly durations: Readonly<Record<string, number>>
  readonly environment?: string
  readonly redFirst?: ReadonlyArray<string>
}) => {
  const root = input.root.endsWith('/') ? input.root.slice(0, -1) : input.root
  const project = projectOf('unit', input.environment ?? 'node')
  const specs = Object.keys(input.files).map(file => specification(`${root}/${file}`, project))
  const durations = new Map(Object.entries(input.durations).map(([file, duration]) => [`${root}/${file}`, duration] as const))

  return sortSpecifications({ root, specs, durations, redFirst: input.redFirst })
}

const names = (sorted: ReadonlyArray<TestSpecification>): Array<string> => sorted.map(({ moduleId }) => moduleId.slice(moduleId.lastIndexOf('/') + 1))

describe('by environment', () => {
  it('reads the environment Vitest reads: the pragma, else the project environment, else node', () => {
    assert.strictEqual(ByEnvironment.environmentOf('// @vitest-environment happy-dom\nexport {}\n', 'node'), 'happy-dom')
    assert.strictEqual(ByEnvironment.environmentOf('/* @jest-environment jsdom */\n', 'happy-dom'), 'jsdom')
    assert.strictEqual(ByEnvironment.environmentOf('export {}\n', 'happy-dom'), 'happy-dom')
    assert.strictEqual(ByEnvironment.environmentOf('export {}\n', undefined), 'node')
    assert.strictEqual(ByEnvironment.environmentOf('', 'happy-dom'), 'happy-dom')
  })

  it('puts node files first, then each other environment as it first appears, stable inside a group', () => {
    const items = [
      { name: 'happy-a', environment: 'happy-dom' },
      { name: 'node-a', environment: 'node' },
      { name: 'custom-a', environment: 'my-env' },
      { name: 'happy-b', environment: 'happy-dom' },
      { name: 'jsdom-a', environment: 'jsdom' },
      { name: 'custom-b', environment: 'my-env' },
      { name: 'node-b', environment: 'node' },
    ]

    assert.deepStrictEqual(
      ByEnvironment.grouped({ items, environmentOf: item => item.environment }).map(({ name }) => name),
      ['node-a', 'node-b', 'happy-a', 'happy-b', 'custom-a', 'custom-b', 'jsdom-a'],
    )
  })

  it('leaves any --sequence.shuffle form to Vitest, and nothing after `--`', () => {
    const argv = (...args: Array<string>) => ['node', 'vitest.mjs', 'run', ...args]
    for (const flag of [
      '--sequence.shuffle',
      '--sequence.shuffle=true',
      '--sequence.shuffle.files',
      '--sequence.shuffle.tests',
      '--sequence.shuffle.files=true',
    ]) {
      assert.isTrue(ByEnvironment.shuffleRequested(argv(flag)), flag)
    }
    assert.isFalse(ByEnvironment.shuffleRequested(argv()))
    assert.isFalse(ByEnvironment.shuffleRequested(argv('--sequence.seed=1')))
    assert.isFalse(ByEnvironment.shuffleRequested(argv('--no-sequence.shuffle')))
    assert.isFalse(ByEnvironment.shuffleRequested(argv('--', '--sequence.shuffle.files')))
  })

  it('keeps grouping on when --sequence.shuffle, .files or .tests is set to false', () => {
    const argv = (...args: Array<string>) => ['node', 'vitest.mjs', 'run', ...args]
    for (const flag of ['--sequence.shuffle=false', '--sequence.shuffle.files=false', '--sequence.shuffle.tests=false']) {
      assert.isFalse(ByEnvironment.shuffleRequested(argv(flag)), flag)
    }
    for (const flag of ['--sequence.shuffle', '--sequence.shuffle.files', '--sequence.shuffle.tests']) {
      assert.isFalse(ByEnvironment.shuffleRequested(argv(flag, 'false')), `${flag} false`)
    }
    for (const flag of ['--sequence.shuffle=true', '--sequence.shuffle.files=true', '--sequence.shuffle.tests=true']) {
      assert.isTrue(ByEnvironment.shuffleRequested(argv(flag)), flag)
    }
  })

  it.effect('groups the files of a run by the environment read from them, node first, keeping BaseSequencer order inside a group', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped({ prefix: 'by-environment-' })
      const files = {
        'happy-a.test.ts': '// @vitest-environment happy-dom\nexport {}\n',
        'node-a.test.ts': 'export {}\n',
        'happy-b.test.ts': '// @vitest-environment happy-dom\nexport {}\n',
        'jsdom-a.test.ts': '// @vitest-environment jsdom\nexport {}\n',
        'node-b.test.ts': 'export {}\n',
        'custom.test.ts': '// @jest-environment my-env\nexport {}\n',
      }
      for (const [file, text] of Object.entries(files)) yield* fs.writeFileString(path.join(root, file), text)
      const sorted = yield* Effect.promise(() =>
        sort({
          root,
          files,
          durations: {
            'happy-a.test.ts': 60,
            'node-a.test.ts': 50,
            'happy-b.test.ts': 40,
            'jsdom-a.test.ts': 30,
            'node-b.test.ts': 20,
            'custom.test.ts': 10,
          },
        }),
      )

      assert.deepStrictEqual(names(sorted), ['node-a.test.ts', 'node-b.test.ts', 'happy-a.test.ts', 'happy-b.test.ts', 'jsdom-a.test.ts', 'custom.test.ts'])
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('falls back to the project environment when a file has no pragma or cannot be read', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped({ prefix: 'by-environment-' })
      const files = {
        'node-a.test.ts': '// @vitest-environment node\nexport {}\n',
        'happy.test.ts': 'export {}\n',
        'jest.test.ts': '// @jest-environment jsdom\nexport {}\n',
        'missing.test.ts': 'export {}\n',
      }
      for (const file of ['node-a.test.ts', 'happy.test.ts', 'jest.test.ts'] as const) yield* fs.writeFileString(path.join(root, file), files[file])
      const sorted = yield* Effect.promise(() =>
        sort({
          root,
          files,
          environment: 'happy-dom',
          durations: { 'missing.test.ts': 60, 'node-a.test.ts': 50, 'happy.test.ts': 40, 'jest.test.ts': 30 },
        }),
      )

      assert.deepStrictEqual(names(sorted), ['node-a.test.ts', 'missing.test.ts', 'happy.test.ts', 'jest.test.ts'])
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('keeps red-first files in front, in the order named, then the grouped order', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped({ prefix: 'by-environment-' })
      const files = {
        'happy-red1.test.ts': '// @vitest-environment happy-dom\nexport {}\n',
        'node-a.test.ts': 'export {}\n',
        'happy-a.test.ts': '// @vitest-environment happy-dom\nexport {}\n',
        'happy-red2.test.ts': '// @vitest-environment happy-dom\nexport {}\n',
      }
      for (const [file, text] of Object.entries(files)) yield* fs.writeFileString(path.join(root, file), text)
      const sorted = yield* Effect.promise(() =>
        sort({
          root,
          files,
          durations: { 'happy-red1.test.ts': 40, 'node-a.test.ts': 30, 'happy-a.test.ts': 20, 'happy-red2.test.ts': 10 },
          redFirst: ['happy-red2.test.ts', 'happy-red1.test.ts'],
        }),
      )

      assert.deepStrictEqual(names(sorted), ['happy-red2.test.ts', 'happy-red1.test.ts', 'node-a.test.ts', 'happy-a.test.ts'])
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('keeps each project block together, in order, grouping environments inside the block', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped({ prefix: 'by-environment-' })
      const files = {
        'first-page-a.test.ts': '// @vitest-environment happy-dom\nexport {}\n',
        'first-node.test.ts': 'export {}\n',
        'first-page-b.test.ts': '// @vitest-environment happy-dom\nexport {}\n',
        'second-node.test.ts': 'export {}\n',
        'second-page.test.ts': '// @vitest-environment happy-dom\nexport {}\n',
      }
      for (const [file, text] of Object.entries(files)) yield* fs.writeFileString(path.join(root, file), text)
      const first = projectOf('first', 'node')
      const second = projectOf('second', 'node')
      const durations = new Map([
        [path.join(root, 'first-page-a.test.ts'), 50],
        [path.join(root, 'first-node.test.ts'), 40],
        [path.join(root, 'first-page-b.test.ts'), 30],
        [path.join(root, 'second-node.test.ts'), 20],
        [path.join(root, 'second-page.test.ts'), 10],
      ])
      const specs = [
        specification(path.join(root, 'first-page-a.test.ts'), first),
        specification(path.join(root, 'first-node.test.ts'), first),
        specification(path.join(root, 'first-page-b.test.ts'), first),
        specification(path.join(root, 'second-node.test.ts'), second),
        specification(path.join(root, 'second-page.test.ts'), second),
      ]
      const sorted = yield* Effect.promise(() => sortSpecifications({ root, specs, durations }))

      assert.deepStrictEqual(names(sorted), [
        'first-node.test.ts',
        'first-page-a.test.ts',
        'first-page-b.test.ts',
        'second-node.test.ts',
        'second-page.test.ts',
      ])
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('keeps a failed page file first in its project, after every file of an earlier project', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped({ prefix: 'by-environment-' })
      const files = {
        'first-node.test.ts': 'export {}\n',
        'first-page.test.ts': '// @vitest-environment happy-dom\nexport {}\n',
        'second-failed-page.test.ts': '// @vitest-environment happy-dom\nexport {}\n',
        'second-node.test.ts': 'export {}\n',
        'second-page.test.ts': '// @vitest-environment happy-dom\nexport {}\n',
      }
      for (const [file, text] of Object.entries(files)) yield* fs.writeFileString(path.join(root, file), text)
      const first = projectOf('first', 'node')
      const second = projectOf('second', 'node')
      const failed = new Set([path.join(root, 'second-failed-page.test.ts')])
      const durations = new Map([
        [path.join(root, 'first-node.test.ts'), 70],
        [path.join(root, 'first-page.test.ts'), 60],
        [path.join(root, 'second-failed-page.test.ts'), 10],
        [path.join(root, 'second-node.test.ts'), 50],
        [path.join(root, 'second-page.test.ts'), 30],
      ])
      const specs = [
        specification(path.join(root, 'first-node.test.ts'), first),
        specification(path.join(root, 'first-page.test.ts'), first),
        specification(path.join(root, 'second-failed-page.test.ts'), second),
        specification(path.join(root, 'second-node.test.ts'), second),
        specification(path.join(root, 'second-page.test.ts'), second),
      ]
      const sorted = yield* Effect.promise(() => sortSpecifications({ root, specs, durations, failed }))

      assert.deepStrictEqual(names(sorted), [
        'first-node.test.ts',
        'first-page.test.ts',
        'second-failed-page.test.ts',
        'second-node.test.ts',
        'second-page.test.ts',
      ])
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
