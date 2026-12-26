import * as NodeServices from '@effect/platform-node/NodeServices'
import { Effect, FileSystem } from 'effect'
import { BaseSequencer, type TestSpecification } from 'vitest/node'
import { RedFirst } from './red-first.ts'

/** What Vitest reads from a test file's text: the environment pragma, else the project's environment, else node. */
const pragma = /@(?:vitest|jest)-environment\s+([\w-]+)\b/u

const environmentOf = (text: string, fallback: string | undefined): string =>
  pragma.exec(text)?.[1] ?? (fallback === undefined || fallback === '' ? 'node' : fallback)

const grouped = <A>(input: { readonly items: ReadonlyArray<A>; readonly environmentOf: (item: A) => string }): Array<A> => {
  const groups = new Map<string, Array<A>>()
  for (const item of input.items) {
    const environment = input.environmentOf(item)
    const group = groups.get(environment)
    if (group === undefined) groups.set(environment, [item])
    else group.push(item)
  }
  const node = groups.get('node') ?? []
  groups.delete('node')

  return [...node, ...Array.from(groups.values()).flat()]
}

const partitionByProject = <A, P>(input: { readonly items: ReadonlyArray<A>; readonly projectOf: (item: A) => P }): Array<Array<A>> => {
  const blocks: Array<{ readonly project: P; readonly items: Array<A> }> = []
  for (const item of input.items) {
    const project = input.projectOf(item)
    const last = blocks.at(-1)
    if (last !== undefined && last.project === project) last.items.push(item)
    else blocks.push({ project, items: [item] })
  }

  return blocks.map(({ items }) => items)
}

const shuffleFlag = /^--sequence\.shuffle(?:\.(?:files|tests))?(?:=(.*))?$/u

const shuffleRequested = (argv: ReadonlyArray<string>): boolean => {
  const end = argv.indexOf('--', 2)
  const args = argv.slice(2, end === -1 ? undefined : end)

  return args.some((argument, index) => {
    const match = shuffleFlag.exec(argument)
    if (match === null) return false
    if (match[1] !== undefined) return match[1] !== 'false'

    return args[index + 1] !== 'false'
  })
}

const readTexts = (files: ReadonlyArray<string>): Promise<Map<string, string>> =>
  Effect.runPromise(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const entries = yield* Effect.forEach(
        files,
        file =>
          fs.readFileString(file).pipe(
            Effect.orElseSucceed(() => ''),
            Effect.map(text => [file, text] as const),
          ),
        { concurrency: 16 },
      )

      return new Map(entries)
    }).pipe(Effect.provide(NodeServices.layer)),
  )

/**
 * Inside each project block (the blocks keep Vitest's order): files that failed last time first, then the others, each
 * part grouped by environment with node first and Vitest's own order inside a group; red-first files stay in front in
 * the order named. Only `sort` is overridden, so `--shard` keeps its hash split.
 */
const sequencer = (redFirst: ReadonlyArray<string> = []) =>
  class extends BaseSequencer {
    override async sort(specifications: Array<TestSpecification>): Promise<Array<TestSpecification>> {
      const sorted = await super.sort(specifications)
      const texts = await readTexts([...new Set(sorted.map(({ moduleId }) => moduleId))])
      const environmentFor = ({ moduleId, project }: TestSpecification) => environmentOf(texts.get(moduleId) ?? '', project.config.environment)
      const groups = partitionByProject({ items: sorted, projectOf: specification => specification.project }).flatMap(block => {
        const failed: Array<TestSpecification> = []
        const rest: Array<TestSpecification> = []
        for (const specification of block) {
          if (this.ctx.cache.getTestSpecificationResult(specification)?.failed === true) failed.push(specification)
          else rest.push(specification)
        }

        return [...grouped({ items: failed, environmentOf: environmentFor }), ...grouped({ items: rest, environmentOf: environmentFor })]
      })
      const root = `${this.ctx.config.root}/`

      return RedFirst.namedFirst({
        items: groups,
        named: redFirst,
        fileOf: ({ moduleId }) => (moduleId.startsWith(root) ? moduleId.slice(root.length) : moduleId),
      })
    }
  }

export const ByEnvironment = { environmentOf, grouped, shuffleRequested, sequencer } as const
