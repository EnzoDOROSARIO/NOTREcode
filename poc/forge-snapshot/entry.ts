// Forge snapshot entry: one CJS program holding the whole CLI. Built under `node --build-snapshot`, it evaluates the modules
// a profile's commands load (the warm set) and registers `main` as the deserialize entry, so a forged start skips module
// resolution, parsing, compilation and top-level evaluation. Run plainly (no snapshot) it behaves like `apps/cli/src/main.ts`.
// oxlint-disable-next-line no-restricted-imports -- the snapshot API has no Effect equivalent; PoC only
import * as v8 from 'node:v8'
import { titleProcess } from '@maocode/host/process-name'
import { versionLabel } from '../../apps/cli/src/version.ts'

declare global {
  var __FORGE_WARM__: string | undefined
  var __FORGE_EXEC_WARM__: string | undefined
}

const warm = globalThis.__FORGE_WARM__ ?? 'all'

// The opt-in boot trace, read the way `apps/cli/src/main.ts` reads it: the entry owns it, and `start` takes it as an option.
const bootTrace = (process.env.MAOCODE_BOOT_TRACE ?? '') === '1'

const loadStart = () => import('../../apps/cli/src/start.ts')

// The warm set: modules whose evaluation the snapshot captures. `none` keeps only the entry; `core` adds the CLI start
// path; `all` also evaluates the runtime, the capability profile and the server, the chunks status/turn/serve load.
const warmUp = async () => {
  if (warm === 'none') return
  await loadStart()
  await import('../../apps/cli/src/cli.ts')
  if (warm === 'core') return
  await Promise.all([
    import('../../packages/runtime/src/index.ts'),
    import('../../packages/runtime/src/plugin-api.ts'),
    import('../../packages/runtime/src/plugin-api-modules.ts'),
    import('../../apps/cli/src/profile.ts'),
    import('../../apps/cli/src/runtime.ts'),
    import('@effect/platform-node/NodeChildProcessSpawner'),
    import('@effect/platform-node/NodeTerminal'),
  ])
}

// Executed warm-up: run real commands while building, so the functions they call are compiled and their bytecode lands
// in the snapshot (V8 keeps it; a function first called after deserialisation compiles lazily). Output is discarded and
// the commands run against a scratch home: nothing they write survives into a user's run.
const execWarm = async () => {
  const commands = (globalThis.__FORGE_EXEC_WARM__ ?? '').split(';').filter(Boolean)
  if (commands.length === 0) return
  const { Effect, Fiber } = await import('effect')
  const module = await loadStart()
  const write = { out: process.stdout.write, err: process.stderr.write }
  const argv = process.argv
  const env = { home: process.env.MAOCODE_HOME, project: process.env.MAOCODE_PROJECT }
  process.env.MAOCODE_HOME = process.env.FORGE_WARM_HOME
  process.env.MAOCODE_PROJECT = process.env.FORGE_WARM_PROJECT
  for (const command of commands) {
    process.argv = [argv[0] ?? 'node', 'mao', ...command.split(' ')]
    process.stdout.write = () => true
    process.stderr.write = () => true
    try {
      // `start` returns the command's fiber only in the instrumented build this PoC ran against; otherwise nothing to await.
      const started: unknown = module.start({ onBootFailure: () => {}, bootTrace })
      if (Fiber.isFiber(started)) await Effect.runPromise(Fiber.await(started))
    } finally {
      process.stdout.write = write.out
      process.stderr.write = write.err
    }
    console.error(`forge exec warm: ${command} (exit ${process.exitCode ?? 0})`)
  }
  process.argv = argv
  process.exitCode = undefined
  if (env.home === undefined) delete process.env.MAOCODE_HOME
  else process.env.MAOCODE_HOME = env.home
  if (env.project === undefined) delete process.env.MAOCODE_PROJECT
  else process.env.MAOCODE_PROJECT = env.project
}

const main = () => {
  // A snapshot run (`node --snapshot-blob forged.blob -- <args>`) has no script in argv[1]; every consumer reads argv[2…].
  if (!v8.startupSnapshot?.isBuildingSnapshot() && process.execArgv.some(option => option.startsWith('--snapshot-blob'))) process.argv.splice(1, 0, 'mao')
  if (process.env.FORGE_HEAPSTATS)
    return console.log(
      v8
        .getHeapSpaceStatistics()
        .map(space => `${space.space_name}=${(space.space_used_size / 1048576).toFixed(1)}`)
        .join(' '),
    )
  if (process.env.FORGE_DEBUG) console.error('forge', process.argv, process.execArgv, v8.startupSnapshot?.isBuildingSnapshot())
  const args = process.argv.slice(2)
  const [command] = args
  titleProcess(command === undefined || command.startsWith('-') ? 'mao' : `mao ${command}`)
  if (args.length === 1 && args[0] === '--version') return console.log(`mao ${versionLabel}`)
  const bootFailed = (error: unknown) => {
    console.error(error)
    process.exitCode = 70
  }
  loadStart().then(module => module.start({ onBootFailure: bootFailed, bootTrace }), bootFailed)
}

if (v8.startupSnapshot?.isBuildingSnapshot()) {
  v8.startupSnapshot.setDeserializeMainFunction(main)
  warmUp()
    .then(execWarm)
    .catch(error => {
      console.error('forge warm-up failed', error)
      process.exitCode = 1
    })
} else main()
