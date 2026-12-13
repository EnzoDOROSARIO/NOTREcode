import { makeKernel } from '@notrecode/kernel/kernel'
import { type Plugin } from '@notrecode/kernel/plugin'
import * as NodeSocketServer from '@effect/platform-node/NodeSocketServer'
import { Effect, FileSystem, Option, Path } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { makePluginHost, type IsolationGrant, type IsolationOptions, type PluginApiChildModule, PluginApiShimFailed } from '../src/index.ts'
import { basePlugin } from './fixtures.ts'

/**
 * The plugin an isolated child runs: implements `demo.greet` through its `previous`, wraps `demo.explode`, and defines
 * its own operations that probe the sandbox (read a file, invoke an operation, resolve a secret, crash, hang, ping, pid).
 */
const isolatedSource = (options: { readonly id: string; readonly fixtures: string }) => `
import { contribute } from '@notrecode/kernel/contribution'
import { invoke } from '@notrecode/kernel/kernel-service'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import * as NodeSocket from '@effect/platform-node/NodeSocket'
import { Context, Effect, FileSystem, Option, Redacted, Schema } from 'effect'
import { born, explode, greet } from '${options.fixtures}'

// The same key as @notrecode/runtime's Secrets: the child provides it.
const Secrets = Context.Service<{ readonly resolve: (ref: string) => Effect.Effect<Redacted.Redacted<string>, unknown> }>('notrecode/runtime/Secrets')

const read = defineOperation({ id: '${options.id}.read', kind: 'query', input: Schema.Struct({ path: Schema.String }), output: Schema.String })
const call = defineOperation({ id: '${options.id}.call', kind: 'query', input: Schema.Struct({ target: Schema.Literals(['greet', 'born']) }), output: Schema.String })
const secret = defineOperation({ id: '${options.id}.secret', kind: 'query', input: Schema.Struct({ ref: Schema.String }), output: Schema.String })
const crash = defineOperation({ id: '${options.id}.crash', kind: 'query', input: Schema.Struct({}), output: Schema.String })
const hang = defineOperation({ id: '${options.id}.hang', kind: 'query', input: Schema.Struct({}), output: Schema.String })
const ping = defineOperation({ id: '${options.id}.ping', kind: 'query', input: Schema.Struct({}), output: Schema.String })
const pid = defineOperation({ id: '${options.id}.pid', kind: 'query', input: Schema.Struct({}), output: Schema.Number })
const connect = defineOperation({ id: '${options.id}.connect', kind: 'query', input: Schema.Struct({ port: Schema.Int }), output: Schema.String })

/** The errno a failed connect ended with (EPERM under the sandbox, ECONNREFUSED with nothing listening). */
const codeOf = (error: unknown) => {
  const cause = typeof error === 'object' && error !== null && 'reason' in error && typeof error.reason === 'object' && error.reason !== null && 'cause' in error.reason ? error.reason.cause : error
  return typeof cause === 'object' && cause !== null && 'code' in cause ? String(cause.code) : String(cause)
}

const explain = (error: unknown) => 'denied: ' + (typeof error === 'object' && error !== null && 'hint' in error ? String(error.hint) : String(error))

export default definePlugin({
  id: '${options.id}',
  version: '1.0.0',
  operations: [read, call, secret, crash, hang, ping, pid, connect],
  setup: Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const secrets = yield* Secrets
    return [
      contribute(greet).impl({
        name: 'isolated',
        run: (input, previous) =>
          Option.match(previous, { onNone: () => Effect.succeed('alone ' + input.name), onSome: next => Effect.map(next(input), text => 'isolated(' + text + ')') }),
      }),
      contribute(explode).around({ name: 'shout', wrap: next => input => Effect.map(next(input), text => text.toUpperCase()) }),
      contribute(read).impl({ name: 'fs', run: input => fs.readFileString(input.path).pipe(Effect.catch(error => Effect.succeed('denied: ' + error.message))) }),
      contribute(call).impl({
        name: 'call',
        run: input =>
          (input.target === 'greet' ? invoke(greet, { name: 'nested' }) : Effect.map(invoke(born, {}), String)).pipe(Effect.catch(error => Effect.succeed(explain(error)))),
      }),
      contribute(secret).impl({
        name: 'secret',
        run: input => secrets.resolve(input.ref).pipe(Effect.map(Redacted.value), Effect.catch(error => Effect.succeed(explain(error)))),
      }),
      contribute(crash).impl({ name: 'crash', run: () => Effect.sync(() => globalThis.process.exit(3)) }),
      contribute(hang).impl({ name: 'hang', run: () => Effect.never }),
      contribute(ping).impl({ name: 'ping', run: () => Effect.succeed('pong') }),
      contribute(pid).impl({ name: 'pid', run: () => Effect.sync(() => globalThis.process.pid) }),
      contribute(connect).impl({
        name: 'connect',
        run: input =>
          NodeSocket.makeNet({ host: '127.0.0.1', port: input.port, openTimeout: 1_000 }).pipe(
            Effect.flatMap(socket => Effect.scoped(socket.reader)),
            Effect.as('connected'),
            Effect.catch(error => Effect.succeed('failed: ' + codeOf(error))),
          ),
      }),
    ]
  }),
})
`

/** A loopback TCP server that accepts and closes each connection: what an isolated plugin tries to reach. */
export const loopbackServer = Effect.gen(function* () {
  const server = yield* NodeSocketServer.make({ host: '127.0.0.1', port: 0 })
  yield* Effect.forkScoped(server.run(() => Effect.void))
  if (server.address._tag !== 'InetAddressV4') return yield* Effect.die(new Error('the loopback server has no TCP port'))

  return server.address.port
})

/**
 * Whether a network-deny prefix can actually run here. `unshare --user` exists on a host whose unprivileged user
 * namespaces are restricted (Ubuntu 23.10+ AppArmor, the GitHub runner) and dies there, so a test that hands the prefix
 * over has to probe it the way the host does before it claims what its child reaches.
 */
export const prefixRuns = (prefix: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const [program, ...rest] = prefix
    if (program === undefined) return false
    const ran = Effect.scoped(Effect.flatMap(spawner.spawn(ChildProcess.make(program, [...rest, 'true'], { stdin: 'ignore' })), child => child.exitCode)).pipe(
      Effect.orElseSucceed(() => 'spawn failed'),
    )
    const outcome = yield* Effect.timeoutOption(ran, '5 seconds')

    // Zero is the only answer that keeps the wrapper: a refusal writes why to stderr and exits 1.
    return Option.isSome(outcome) && Number(outcome.value) === 0
  })

export const emptyGrant: IsolationGrant = { read: [], write: [], childProcess: false, net: false, secrets: [], operations: [] }

/**
 * A plugin source holding one generated shim (`<id>.plugin.ts`, exporting `isolated`) and the plugin's content next to
 * it, inside this package so the child resolves `@notrecode/kernel` and `effect` like an installed plugin does.
 */
export const isolatedWorkspace = (options: {
  readonly id: string
  readonly grant: IsolationGrant
  readonly isolation?: IsolationOptions
  /** The isolated plugin's module; defaults to `isolatedSource`. */
  readonly source?: (options: { readonly id: string; readonly fixtures: string }) => string
  /** The plugins that never reload; defaults to `basePlugin`. */
  readonly base?: ReadonlyArray<Plugin>
  /**
   * A directory the workspace is reached through (a symlink to where it really lives). The child's `--allow-fs-read` roots
   * must be real paths, so a workspace only reachable under another spelling is the case that proves it.
   */
  readonly reachableThrough?: string | undefined
  /** Where the workspace really lives. Default: beside this package, where notrecode's packages resolve anyway. */
  readonly directory?: string | undefined
  /** Writes the plugin API shims beside the plugin, as the CLI does: what an outside-the-repo workspace needs. */
  readonly prepareSource?:
    | ((directory: string) => Effect.Effect<ReadonlyArray<PluginApiChildModule>, PluginApiShimFailed, FileSystem.FileSystem | Path.Path>)
    | undefined
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const runtime = path.join(import.meta.dirname, '..', '.runtime')
    yield* fs.makeDirectory(runtime, { recursive: true })
    const real = options.directory ?? (yield* fs.makeTempDirectory({ directory: runtime }))
    yield* fs.makeDirectory(path.join(real, 'installed', 'content'), { recursive: true })
    const link = options.reachableThrough
    if (link !== undefined) yield* fs.symlink(real, link)
    const root = link ?? real
    const source = path.join(root, 'installed')
    yield* Effect.addFinalizer(() => Effect.ignore(fs.remove(real, { recursive: true })))
    if (link !== undefined) yield* Effect.addFinalizer(() => Effect.ignore(fs.remove(link, { recursive: true })))
    const fixtures = (yield* path.toFileUrl(path.join(import.meta.dirname, 'fixtures.ts'))).href
    yield* fs.writeFileString(path.join(source, 'content', 'plugin.ts'), (options.source ?? isolatedSource)({ id: options.id, fixtures }))
    const writeShim = (grant: IsolationGrant) =>
      fs.writeFileString(
        path.join(source, `${options.id}.plugin.ts`),
        `export const isolated = ${JSON.stringify({ id: options.id, version: '1.0.0', root: './content', entry: 'plugin.ts', grant })}\n`,
      )
    yield* writeShim(options.grant)
    const base = options.base ?? [basePlugin]
    const kernel = yield* makeKernel(base)
    const hostOptions = {
      kernel,
      sources: [{ name: 'installed', directory: source }],
      historyDirectory: path.join(root, 'history'),
      base,
      ...(options.isolation === undefined ? {} : { isolation: options.isolation }),
    }
    const host = yield* makePluginHost(options.prepareSource === undefined ? hostOptions : { ...hostOptions, prepareSource: options.prepareSource })

    return { kernel, host, writeShim, owner: (hash: string) => `${options.id}@1.0.0+${hash.slice(0, 12)}` }
  })
