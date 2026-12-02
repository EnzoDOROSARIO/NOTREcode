import { Host } from '@maocode/host'
import { Clock, Effect, FileSystem, Option, Path, Schema } from 'effect'
import type { TestModule, TestSpecification } from 'vitest/node'
import { createVitest } from 'vitest/node'
import { Gates } from '../land/gates.ts'
import { digest, readTree, selectInputs, type Tree } from './inputs.ts'
import { type Entry, type Signer, type Store, Stores, type Trust, type TrustedKeys } from './store.ts'
import { isManifest, type Task, vitestEnv, vitestGlobalRoots } from './tasks.ts'

/**
 * Run a task or a set of test files only when no trusted result exists for exactly these inputs. A key is the sha256 of
 * the task, the toolchain, the environment it reads and the content id of every input file; a result is stored only when
 * it passed and the inputs did not move while it ran, so a hit always describes these bytes.
 */

export interface CacheContext {
  readonly cwd: string
  readonly stores: ReadonlyArray<Store>
  readonly trust: Trust
  readonly trusted: TrustedKeys
  readonly signer: Signer | undefined
  readonly environment: Readonly<Record<string, string | undefined>>
  /** Run everything, still recording results: the "no cache" baseline with the same bookkeeping. */
  readonly read: boolean
}

/**
 * A vitest call that threw: a config error or a run that crashed the runner. A failure a person can act on, so it keeps a
 * `hint` instead of reaching the gate as a defect with a stack.
 */
export class CacheFailed extends Schema.TaggedError<CacheFailed>()('CacheFailed', { message: Schema.String, hint: Schema.String }) {}

/** One vitest call, its rejection mapped into `CacheFailed`: vitest throws where these callers expect a typed failure. */
const vitestCall = <A>(what: string, evaluate: () => Promise<A>, hint: string) =>
  Effect.tryPromise({
    try: evaluate,
    catch: error => new CacheFailed({ message: `${what}: ${error instanceof Error ? error.message : String(error)}`, hint }),
  })

export interface TaskOutcome {
  readonly task: string
  readonly key: string
  readonly ok: boolean
  readonly hit: string | undefined
  readonly millis: number
  readonly detail: string
}

/** What a result depends on besides repository files: the Node binary, the platform, and the installed dependency tree. */
const toolchain = Effect.fn('cache toolchain')(function* (cwd: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const host = yield* Host
  const installed = yield* fs.readFileString(path.join(cwd, 'node_modules/.pnpm/lock.yaml')).pipe(Effect.orElseSucceed(() => 'not installed'))
  return [`node ${host.nodeVersion ?? 'unknown'}`, `${host.platform}-${host.arch}`, `installed ${yield* digest([installed])}`]
})

const envParts = (names: ReadonlyArray<string>, environment: CacheContext['environment']) => names.map(name => `${name}=${environment[name] ?? ''}`)

const fileParts = (inputs: ReadonlyArray<readonly [string, string]>) => inputs.map(([file, id]) => `${file} ${id}`)

/**
 * The command as one framed string: each argument is prefixed by its length, so the positions the runner hands to argv are
 * the positions the key hashes. A plain join would let one value holding spaces collide with two arguments, and lose an
 * empty one.
 */
const argvParts = (command: ReadonlyArray<string>) => command.map(argument => `${argument.length}:${argument}`)

export const taskKey = Effect.fn('cache task key')(function* (input: { readonly task: Task; readonly tree: Tree; readonly context: CacheContext }) {
  const inputs = selectInputs({ tree: input.tree, roots: input.task.roots })
  const key = yield* digest([
    // v2 frames every argument; a v1 key joined argv with spaces and must miss rather than be read back.
    'task v2',
    input.task.name,
    ...argvParts(input.task.command),
    ...(yield* toolchain(input.context.cwd)),
    ...envParts(input.task.env, input.context.environment),
    ...fileParts(inputs),
  ])
  return { key, inputs: inputs.length }
})

const store = (input: { readonly context: CacheContext; readonly entry: Entry }) =>
  Effect.gen(function* () {
    const entry = input.context.signer === undefined ? input.entry : yield* Stores.sign({ entry: input.entry, signer: input.context.signer })
    yield* Effect.forEach(input.context.stores, target => target.put(entry), { concurrency: 'unbounded', discard: true })
  })

const tail = (text: string, lines = 40) => text.split('\n').slice(-lines).join('\n')

export const runTask = Effect.fn('cache task run')(function* (input: { readonly task: Task; readonly context: CacheContext }) {
  const started = yield* Clock.currentTimeMillis
  const before = yield* readTree(input.context.cwd)
  const { key } = yield* taskKey({ task: input.task, tree: before, context: input.context })
  const found = input.context.read
    ? yield* Stores.lookup({ stores: input.context.stores, key, trust: input.context.trust, trusted: input.context.trusted })
    : Option.none()
  if (Option.isSome(found)) {
    const earned = found.value.entry
    return {
      task: input.task.name,
      key,
      ok: true,
      hit: found.value.from,
      millis: (yield* Clock.currentTimeMillis) - started,
      detail: `passed in ${Math.round(earned.millis)} ms at ${earned.at}${earned.signer === undefined ? '' : ` by ${earned.signer}`}`,
    } satisfies TaskOutcome
  }
  const [command = '', ...args] = input.task.command
  const ran = yield* Clock.currentTimeMillis
  const result = yield* Gates.runCommand({ command, args, cwd: input.context.cwd, timeout: '1800 seconds' })
  const millis = (yield* Clock.currentTimeMillis) - ran
  const ok = result.code === 0 && !result.timedOut
  const log = tail(`${result.stdout}\n${result.stderr}`.trim())
  const after = yield* taskKey({ task: input.task, tree: yield* readTree(input.context.cwd), context: input.context })
  const stable = after.key === key
  if (ok && stable) {
    yield* store({ context: input.context, entry: { version: 1, key, task: input.task.name, ok, millis, at: new Date().toISOString(), log } })
  }
  return {
    task: input.task.name,
    key,
    ok,
    hit: undefined,
    millis: (yield* Clock.currentTimeMillis) - started,
    detail: ok ? (stable ? 'stored' : 'not stored: its inputs changed while it ran') : log,
  } satisfies TaskOutcome
})

/**
 * Files a test module imported, from the server's module graph: every repository file reachable from the test file. The
 * graph is shared by every file of the run, so a dynamic import another file resolved adds an edge this file's walk then
 * follows: the set grows with what ran alongside it. A manifest therefore keeps the union of its passes (more inputs
 * can only cause a miss, never a wrong hit), which also makes the key stable from one run to the next.
 */
const importedFiles = (input: { readonly module: TestModule; readonly cwd: string }): ReadonlyArray<string> | undefined => {
  const graph = input.module.project.vite.environments['ssr']?.moduleGraph
  const root = graph?.getModuleById(input.module.moduleId)
  if (root === undefined) return undefined
  const seen = new Set<string>()
  const stack = [root]
  for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
    const file = node.file
    if (file === null || seen.has(file)) continue
    seen.add(file)
    stack.push(...node.importedModules)
  }
  return [...seen].filter(file => file.startsWith(`${input.cwd}/`) && !file.includes('/node_modules/')).map(file => file.slice(input.cwd.length + 1))
}

const flaky = (module: TestModule) => [...module.children.allTests()].some(test => test.diagnostic()?.flaky === true)

export interface VitestOutcome {
  readonly files: number
  readonly hits: number
  readonly ran: number
  /** The first files that ran, to see what an edit invalidated. */
  readonly ranFiles: ReadonlyArray<string>
  readonly failed: ReadonlyArray<string>
  /**
   * Errors Vitest reports outside any test: an unhandled rejection, a crash while a file loaded. Nothing from such a run
   * is stored, so its verdict is not a pass however many assertions passed — the run's own decision reads this count,
   * rather than inheriting the exit status Vitest sets as a side effect.
   */
  readonly unhandled: number
  readonly stored: number
  readonly millis: number
  readonly notes: ReadonlyArray<string>
}

/** Whether a run proved anything: no failed file, and no error outside a test. */
export const vitestOk = (outcome: VitestOutcome) => outcome.failed.length === 0 && outcome.unhandled === 0

/**
 * Per-file test results. A file is looked up in two steps, the way ccache's direct mode does: its manifest (keyed by the
 * file itself and the global inputs) names the files its last passing run imported, and the result key hashes those
 * files' current content. A file whose imports changed misses and runs; a pass records its new imports.
 *
 * The global inputs are what every file of the run shares: the toolchain, the environment, and the tree outside the
 * module graph — every VCS-visible file that is not module-shaped, because a lane reads its fixtures through the
 * FileSystem and the graph only holds imports. They are recomputed after the run: a lane that rewrote one of them earned
 * a verdict about bytes that are gone, so nothing from that run is stored.
 */
/** Whether a path is source a module graph can reach, by extension: a data file is read, never imported, so it is never listed. */
const moduleShaped = /\.(?:[cm]?[jt]sx?)$/u

/**
 * The inputs every test file shares: the toolchain, the environment allowlist, and the whole tree outside the module
 * graph — every file git tracks that is not module-shaped, plus every top-level file, every `package.json` and the
 * harness roots. A lane that reads a fixture through the FileSystem reads a file no import edge names, so the plain
 * module graph cannot make its pass miss when that fixture changes.
 */
const globalKey = Effect.fn('cache vitest global key')(function* (input: {
  readonly tree: Tree
  readonly cwd: string
  readonly environment: CacheContext['environment']
}) {
  return yield* digest([
    // v2 hashes the data files too; a v1 manifest was keyed without them and must miss rather than be read back.
    'vitest v2',
    ...(yield* toolchain(input.cwd)),
    ...envParts(vitestEnv(input.environment), input.environment),
    ...fileParts(
      [...input.tree]
        .filter(([file]) => !file.includes('/') || isManifest(file) || !moduleShaped.test(file) || vitestGlobalRoots.some(root => file.startsWith(`${root}/`)))
        .sort(),
    ),
  ])
})

export const runVitest = Effect.fn('cache vitest run')(function* (input: {
  readonly context: CacheContext
  readonly projects: ReadonlyArray<string>
  readonly filters: ReadonlyArray<string>
  readonly cacheable: ReadonlyArray<string>
}) {
  const started = yield* Clock.currentTimeMillis
  const cwd = input.context.cwd
  const tree = yield* readTree(cwd)
  const global = yield* globalKey({ tree, cwd, environment: input.context.environment })
  const vitest = yield* vitestCall(
    'starting vitest',
    () => createVitest('test', { root: cwd, run: true, watch: false, project: [...input.projects], passWithNoTests: true, reporters: ['dot'] }),
    'Check vitest.config.ts: every --project name must be a project it declares, and the file must load on its own.',
  )
  return yield* Effect.gen(function* () {
    yield* vitestCall('running vitest', () => vitest.standalone(), 'A vitest config hook threw: fix vitest.config.ts and rerun.')
    const specifications = yield* vitestCall(
      'collecting test files',
      () => vitest.globTestSpecifications([...input.filters]),
      'Check that the filters name files of the projects vitest.config.ts declares.',
    )
    const relative = (file: string) => (file.startsWith(`${cwd}/`) ? file.slice(cwd.length + 1) : file)
    const manifestKeyOf = (specification: TestSpecification) =>
      digest(['vitest manifest', global, specification.project.name, relative(specification.moduleId), tree.get(relative(specification.moduleId)) ?? 'missing'])
    const resultKeyOf = (input: { readonly manifestKey: string; readonly deps: ReadonlyArray<string> }) =>
      digest(['vitest result', input.manifestKey, ...input.deps.map(file => `${file} ${tree.get(file) ?? 'missing'}`)])
    const misses: Array<TestSpecification> = []
    /** The imports a file's manifest already lists: a new pass only adds to them (see `importedFiles`). */
    const recorded = new Map<string, ReadonlyArray<string>>()
    let hits = 0
    yield* Effect.forEach(
      specifications,
      specification =>
        Effect.gen(function* () {
          if (!input.cacheable.includes(specification.project.name) || !input.context.read) return misses.push(specification)
          const manifestKey = yield* manifestKeyOf(specification)
          const manifest = yield* Stores.lookup({ stores: input.context.stores, key: manifestKey, trust: input.context.trust, trusted: input.context.trusted })
          if (Option.isNone(manifest)) return misses.push(specification)
          recorded.set(specification.moduleId, manifest.value.entry.deps ?? [])
          const resultKey = yield* resultKeyOf({ manifestKey, deps: manifest.value.entry.deps ?? [] })
          const result = yield* Stores.lookup({ stores: input.context.stores, key: resultKey, trust: input.context.trust, trusted: input.context.trusted })
          if (Option.isNone(result)) return misses.push(specification)
          hits++
        }),
      { concurrency: 16, discard: true },
    )
    const run =
      misses.length === 0
        ? { testModules: [], unhandledErrors: [] }
        : yield* vitestCall(
            'running the missed test files',
            () => vitest.runTestSpecifications(misses),
            'A test file crashed the runner itself: run it alone with `pnpm exec vitest run <file>` to see why.',
          )
    const unhandled = run.unhandledErrors.length
    const failed: Array<string> = []
    const notes: Array<string> = []
    let stored = 0
    const after = yield* readTree(cwd)
    const globalMoved = (yield* globalKey({ tree: after, cwd, environment: input.context.environment })) !== global
    if (globalMoved) notes.push('global inputs changed while the tests ran: nothing from this run was cached')
    for (const module of run.testModules) {
      const file = relative(module.moduleId)
      if (module.state() !== 'passed') {
        if (module.state() === 'failed') failed.push(file)
        continue
      }
      if (unhandled > 0 || globalMoved || !input.cacheable.includes(module.project.name)) continue
      if (flaky(module)) {
        notes.push(`${file}: passed after a retry, not cached`)
        continue
      }
      const deps = importedFiles({ module, cwd })
      if (deps === undefined || deps.some(dep => !tree.has(dep))) {
        notes.push(`${file}: imports a file git does not track or the graph lost it, not cached`)
        continue
      }
      if ([file, ...deps].some(dep => after.get(dep) !== tree.get(dep))) {
        notes.push(`${file}: an input changed while it ran, not cached`)
        continue
      }
      const specification = misses.find(candidate => candidate.moduleId === module.moduleId && candidate.project.name === module.project.name)
      if (specification === undefined) continue
      const manifestKey = yield* manifestKeyOf(specification)
      const sorted = [...new Set([file, ...deps, ...(recorded.get(module.moduleId) ?? [])])].sort()
      const resultKey = yield* resultKeyOf({ manifestKey, deps: sorted })
      const at = new Date().toISOString()
      const millis = module.diagnostic().duration
      yield* store({
        context: input.context,
        entry: { version: 1, key: manifestKey, task: `vitest-manifest ${file}`, ok: true, millis, at, log: '', deps: sorted },
      })
      yield* store({ context: input.context, entry: { version: 1, key: resultKey, task: `vitest ${file}`, ok: true, millis, at, log: '' } })
      stored++
    }
    if (unhandled > 0) notes.push(`${unhandled} unhandled error(s): nothing from this run was cached`)
    return {
      files: specifications.length,
      hits,
      ran: misses.length,
      ranFiles: misses.slice(0, 15).map(specification => relative(specification.moduleId)),
      failed,
      unhandled,
      stored,
      millis: (yield* Clock.currentTimeMillis) - started,
      notes,
    } satisfies VitestOutcome
  }).pipe(Effect.ensuring(Effect.promise(() => vitest.close())))
})
