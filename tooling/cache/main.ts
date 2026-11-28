#!/usr/bin/env node
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Host, layerNode } from '@maocode/host'
import { Config, Console, Effect, FileSystem, Layer, Path, Schema, Stdio } from 'effect'
import { Digest, SecureRandom, Signature } from 'effect/crypto'
import { FetchHttpClient } from 'effect/http'
import { type CacheContext, runTask, runVitest, type TaskOutcome, taskKey, type VitestOutcome } from './cache.ts'
import { readTree } from './inputs.ts'
import { type Store, Stores, TrustedKeys } from './store.ts'
import { tasks } from './tasks.ts'

const usage = `node tooling/cache/main.ts <command>

  run <task>...                 run typecheck | lint | regen-check unless a result for these exact inputs exists
  vitest [--project <p>]... [filter]...
                                run the test files that have no cached pass for their current imports
  key <task>                    print a task's key and input count
  keygen                        print a new signing seed (keep it secret) and its public key for trusted-keys.json

  --no-read                     run everything, still storing results (the uncached baseline)
  --trust signed                count only entries a key in trusted-keys.json signed (what a gate uses)

Environment: MAOCODE_CACHE_DIR (default ~/.cache/maocode/task-cache), MAOCODE_CACHE_URL + MAOCODE_CACHE_TOKEN
(+ MAOCODE_CACHE_TEAM) for a Turborepo-API remote, MAOCODE_CACHE_SIGNER + MAOCODE_CACHE_SIGNING_KEY to sign and upload.`

class CacheUsage extends Schema.TaggedError<CacheUsage>()('CacheUsage', { message: Schema.String, hint: Schema.String }) {}

const options = Config.all({
  home: Config.String('HOME').pipe(Config.withDefault('.')),
  dir: Config.String('MAOCODE_CACHE_DIR').pipe(Config.withDefault('')),
  url: Config.String('MAOCODE_CACHE_URL').pipe(Config.withDefault('')),
  token: Config.String('MAOCODE_CACHE_TOKEN').pipe(Config.withDefault('')),
  team: Config.String('MAOCODE_CACHE_TEAM').pipe(Config.withDefault('maocode')),
  signer: Config.String('MAOCODE_CACHE_SIGNER').pipe(Config.withDefault('')),
  seed: Config.String('MAOCODE_CACHE_SIGNING_KEY').pipe(Config.withDefault('')),
})

const contextOf = (args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const config = yield* options
    const host = yield* Host
    const signer = config.signer !== '' && config.seed !== '' ? Stores.signerFromSeed({ name: config.signer, seed: config.seed }) : undefined
    const stores: Array<Store> = [Stores.localStore(config.dir === '' ? path.join(config.home, '.cache/maocode/task-cache') : config.dir)]
    if (config.url !== '') stores.push(Stores.httpStore({ url: config.url, token: config.token, team: config.team, canWrite: signer !== undefined }))
    const trustedText = yield* fs.readFileString(path.join(import.meta.dirname, 'trusted-keys.json'))
    const trusted = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(TrustedKeys))(trustedText)
    const trustFlag = args.indexOf('--trust')
    return {
      cwd: path.resolve(import.meta.dirname, '../..'),
      stores,
      trust: trustFlag >= 0 && args[trustFlag + 1] === 'signed' ? 'signed' : 'any',
      trusted,
      signer,
      environment: yield* host.env,
      read: !args.includes('--no-read'),
    } satisfies CacheContext
  })

const positional = (args: ReadonlyArray<string>) =>
  args.filter((arg, index) => !arg.startsWith('--') && args[index - 1] !== '--trust' && args[index - 1] !== '--project')

const taskNamed = (name: string) =>
  Effect.fromNullishOr(tasks.find(task => task.name === name)).pipe(
    Effect.mapError(() => new CacheUsage({ message: `unknown task ${name}`, hint: `Use one of: ${tasks.map(task => task.name).join(', ')}.` })),
  )

/** One JSON line per task, the way `tooling/land` reports its steps. */
type Report =
  | TaskOutcome
  | (VitestOutcome & { readonly task: 'vitest' })
  | { readonly task: string; readonly key: string; readonly inputs: number }
  | { readonly seed: string; readonly publicKey: string }

const report = (line: Report) => Console.log(JSON.stringify(line))

const program = Effect.gen(function* () {
  const host = yield* Host
  const args = (yield* (yield* Stdio.Stdio).args).filter(arg => arg !== '--')
  const [command, ...rest] = args
  switch (command) {
    case 'run': {
      const context = yield* contextOf(rest)
      let failed = false
      for (const name of positional(rest)) {
        const outcome = yield* runTask({ task: yield* taskNamed(name), context })
        failed ||= !outcome.ok
        yield* report({ ...outcome, key: outcome.key.slice(0, 12) })
      }
      if (failed) yield* host.setExitCode(1)
      return
    }
    case 'vitest': {
      const context = yield* contextOf(rest)
      const projects = rest.flatMap((arg, index) => (rest[index - 1] === '--project' ? [arg] : []))
      const outcome = yield* runVitest({ context, projects: projects.length === 0 ? ['unit'] : projects, filters: positional(rest), cacheable: ['unit'] })
      yield* report({ task: 'vitest', ...outcome })
      if (outcome.failed.length > 0) yield* host.setExitCode(1)
      return
    }
    case 'key': {
      const context = yield* contextOf(rest)
      for (const name of positional(rest)) {
        const tree = yield* readTree(context.cwd)
        yield* report({ task: name, ...(yield* taskKey({ task: yield* taskNamed(name), tree, context })) })
      }
      return
    }
    case 'keygen':
      return yield* report(yield* Stores.generateSigner())
    default:
      return yield* new CacheUsage({ message: command === undefined ? 'missing command' : `unknown command ${command}`, hint: usage })
  }
})

const crypto = Layer.mergeAll(Digest.layerWebCrypto, Signature.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto)))

program.pipe(
  Effect.catchTag('CacheUsage', error =>
    Effect.gen(function* () {
      yield* Console.error(`${error.message}\n${error.hint}`)
      yield* (yield* Host).setExitCode(8)
    }),
  ),
  Effect.provide(Layer.mergeAll(NodeServices.layer, layerNode, FetchHttpClient.layer, crypto)),
  NodeRuntime.runMain,
)
