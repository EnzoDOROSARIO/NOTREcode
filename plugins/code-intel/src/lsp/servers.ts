import type { SpawnSlotDecision } from '@notrecode/tools-core/spawn-guard'
import { ChildProcessSpawner } from 'effect/process'
import { Clock, Deferred, Effect, Exit, FileSystem, Option, Path, Schedule, Schema, Scope, Semaphore } from 'effect'
import { CodeIntelFailure, type CodeIntelSettings, type LanguageServerSpec, defaults } from '../contracts.ts'
import { WorkspacePaths } from '../workspace.ts'
import { type LspClient, makeLspClient } from './client.ts'

interface ResolvedServer {
  readonly language: string
  readonly extensions: ReadonlyArray<string>
  readonly languageIds: Readonly<Record<string, string>>
  readonly command: ReadonlyArray<string>
  readonly environment: Readonly<Record<string, string>> | undefined
  readonly initializationOptions: typeof Schema.Json.Type
  /** How the command was chosen, so a slow or missing server is explainable. */
  readonly source: string
}

export interface ServerSet {
  readonly servers: ReadonlyArray<ResolvedServer>
  /** Languages that could not be resolved, with the reason to show the model. */
  readonly unavailable: ReadonlyArray<{ readonly language: string; readonly reason: string }>
}

type ClientOutcome =
  | { readonly _tag: 'Client'; readonly client: LspClient; readonly server: ResolvedServer }
  | { readonly _tag: 'Unavailable'; readonly reason: string }

const typescriptExtensions: ReadonlyArray<string> = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']

const typescriptLanguageIds = {
  '.ts': 'typescript',
  '.tsx': 'typescriptreact',
  '.mts': 'typescript',
  '.cts': 'typescript',
  '.js': 'javascript',
  '.jsx': 'javascriptreact',
  '.mjs': 'javascript',
  '.cjs': 'javascript',
} satisfies Readonly<Record<string, string>>

/** Candidates in priority order: the standard client first, then the native TypeScript servers. */
const typescriptCandidates = [
  { binary: 'typescript-language-server', args: ['--stdio'] },
  { binary: 'tsgo', args: ['--lsp', '--stdio'] },
  { binary: 'tsrs', args: ['--lsp', '--stdio'] },
] as const

const normalizeExtension = (extension: string) => {
  const lower = extension.toLowerCase()
  return lower.startsWith('.') ? lower : `.${lower}`
}

export interface ResolveServersInput {
  readonly fs: FileSystem.FileSystem
  readonly path: Path.Path
  readonly root: string
  readonly settings: CodeIntelSettings
}

const localBinaries = Effect.fn('local binaries')(function* (input: ResolveServersInput): Effect.fn.Return<Readonly<Record<string, string>>> {
  const found = yield* Effect.forEach(
    typescriptCandidates,
    candidate =>
      Effect.map(input.fs.exists(input.path.join(input.root, 'node_modules', '.bin', candidate.binary)).pipe(Effect.orElseSucceed(() => false)), exists => ({
        ...candidate,
        exists,
      })),
    { concurrency: 'unbounded' },
  )

  return Object.fromEntries(
    found.flatMap(candidate => (candidate.exists ? [[candidate.binary, input.path.join(input.root, 'node_modules', '.bin', candidate.binary)] as const] : [])),
  )
})

const resolveTypescript = Effect.fn('typescript resolve')(function* (
  input: ResolveServersInput,
  spec: LanguageServerSpec | undefined,
): Effect.fn.Return<ResolvedServer> {
  if (spec?.command !== undefined)
    return {
      language: defaults.symbolsLanguage,
      extensions: (spec.extensions ?? typescriptExtensions).map(normalizeExtension),
      languageIds: spec.languageIds ?? typescriptLanguageIds,
      command: spec.command,
      environment: spec.environment,
      initializationOptions: spec.initializationOptions ?? null,
      source: 'configured',
    }
  const locals = yield* localBinaries(input)

  const local = typescriptCandidates.find(candidate => locals[candidate.binary] !== undefined)
  if (local !== undefined)
    return {
      language: defaults.symbolsLanguage,
      extensions: (spec?.extensions ?? typescriptExtensions).map(normalizeExtension),
      languageIds: spec?.languageIds ?? typescriptLanguageIds,
      command: [locals[local.binary] ?? local.binary, ...local.args],
      environment: spec?.environment,
      initializationOptions: spec?.initializationOptions ?? null,
      source: `local ${local.binary}`,
    }
  // No local binary: try the standard name from PATH once, so a machine-wide install still works.
  return {
    language: defaults.symbolsLanguage,
    extensions: (spec?.extensions ?? typescriptExtensions).map(normalizeExtension),
    languageIds: spec?.languageIds ?? typescriptLanguageIds,
    command: ['typescript-language-server', '--stdio'],
    environment: spec?.environment,
    initializationOptions: spec?.initializationOptions ?? null,
    source: 'PATH typescript-language-server',
  }
})

const resolveConfigured = (spec: LanguageServerSpec): Option.Option<ResolvedServer> => {
  if (spec.command === undefined) return Option.none()
  if (spec.extensions === undefined) return Option.none()
  return Option.some({
    language: spec.language,
    extensions: spec.extensions.map(normalizeExtension),
    languageIds: spec.languageIds ?? {},
    command: spec.command,
    environment: spec.environment,
    initializationOptions: spec.initializationOptions ?? null,
    source: 'configured',
  })
}

/**
 * The effective servers: built-in defaults, each replaced by a configured entry with the same `language`. Resolution is
 * per workspace root and cached by the pool, so a project's own `node_modules/.bin` wins over PATH.
 */
export const resolveServers = Effect.fn('servers resolve')(function* (input: ResolveServersInput): Effect.fn.Return<ServerSet> {
  const configured = input.settings.servers ?? []
  const disabled = new Set(configured.filter(spec => spec.disabled === true).map(spec => spec.language))
  const enabled = configured.filter(spec => spec.disabled !== true)
  const typescriptSpec = enabled.find(spec => spec.language === defaults.symbolsLanguage)
  const typescript = disabled.has(defaults.symbolsLanguage) ? [] : [yield* resolveTypescript(input, typescriptSpec)]
  const others = yield* Effect.forEach(
    enabled.filter(spec => spec.language !== defaults.symbolsLanguage),
    spec => Effect.sync(() => resolveConfigured(spec)),
    { concurrency: 'unbounded' },
  )

  const resolved = [...typescript, ...others.flatMap(Option.toArray)]
  const unresolved = enabled.filter(spec => spec.language !== defaults.symbolsLanguage && !resolved.some(server => server.language === spec.language))
  return {
    servers: resolved,
    unavailable: unresolved.map(spec => ({
      language: spec.language,
      reason: `the ${spec.language} server has no command: set servers[].command to the LSP executable and servers[].extensions to the files it handles`,
    })),
  }
})

/** The spawn guard seam, bound to the kernel by the plugin; a pool built without one (a bare test) spawns unlimited. */
export interface ServerGuard {
  readonly claim: (command: string) => Effect.Effect<SpawnSlotDecision>
  readonly release: (ticket: string) => Effect.Effect<void>
}

export interface ServerPool {
  /** Starts (once) or returns the server for a language under this workspace root. */
  readonly clientFor: (input: { readonly root: string; readonly server: ResolvedServer }) => Effect.Effect<LspClient, CodeIntelFailure>
  /** The server and client for a file, or why no server covers it. */
  readonly clientForFile: (input: { readonly root: string; readonly file: string }) => Effect.Effect<ClientOutcome>
  /** The server and client for `language`, used by workspace symbol search. */
  readonly clientForLanguage: (input: { readonly root: string; readonly language: string }) => Effect.Effect<ClientOutcome>
  readonly serversFor: (root: string) => Effect.Effect<ServerSet>
}

interface PooledServer {
  readonly deferred: Deferred.Deferred<LspClient, CodeIntelFailure>
  readonly scope: Scope.Closeable
  lastUsed: number
}

/**
 * Lazy servers, one per workspace root and language. A tsrs server holds the whole program (1.4–1.7 GiB each) and every
 * thread works in its own worktree root, so a pool that kept each one for the plugin scope grew a server per thread and
 * swapped the host (2026-12-16: eight tsrs beside the serve process on a 24 GiB Mac). At most `maxServers` stay alive:
 * starting another stops the least recently used, and one idle for `idleTimeoutMs` stops on its own. A failed start is
 * forgotten so the next edit retries instead of caching a broken server forever.
 */
export const makeServerPool = Effect.fn('language server pool')(function* (input: {
  readonly fs: FileSystem.FileSystem
  readonly path: Path.Path
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner['Service']
  readonly settings: CodeIntelSettings
  readonly scope: Scope.Scope
  readonly guard?: ServerGuard | undefined
}) {
  const sets = new Map<string, Effect.Effect<ServerSet>>()
  const servers = new Map<string, PooledServer>()
  // Eviction and the start it makes room for are one pool transaction: two workspace roots racing must never close a
  // scope that is about to spawn, nor spawn the new server before the evicted one has exited (2026-12-16: a serve process
  // with maxServers 1 kept an old tsrs alive beside a fresh one).
  const poolLock = yield* Semaphore.make(1)
  const startTimeoutMs = input.settings.diagnostics?.startTimeoutMs ?? defaults.startTimeoutMs
  const maxServers = input.settings.diagnostics?.maxServers ?? defaults.maxServers
  const idleTimeoutMs = input.settings.diagnostics?.idleTimeoutMs ?? defaults.idleTimeoutMs

  const stop = (key: string) =>
    Effect.suspend(() => {
      const pooled = servers.get(key)
      if (pooled === undefined) return Effect.void
      servers.delete(key)
      return Scope.close(pooled.scope, Exit.void)
    })

  const leastRecentlyUsed = () =>
    [...servers.entries()].reduce<[string, PooledServer] | undefined>(
      (oldest, entry) => (oldest === undefined || entry[1].lastUsed < oldest[1].lastUsed ? entry : oldest),
      undefined,
    )?.[0]

  const stopIdle = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis
    const idle = [...servers.entries()].filter(([, pooled]) => now - pooled.lastUsed >= idleTimeoutMs).map(([key]) => key)
    yield* Effect.forEach(idle, stop, { discard: true })
  })
  yield* stopIdle.pipe(Effect.repeat(Schedule.spaced(Math.min(idleTimeoutMs, 60_000))), Effect.forkIn(input.scope))

  const serversFor = (root: string): Effect.Effect<ServerSet> => {
    const cached = sets.get(root)
    if (cached !== undefined) return cached
    const resolved = resolveServers({ fs: input.fs, path: input.path, root, settings: input.settings })
    sets.set(root, resolved)
    return resolved
  }

  const clientFor: ServerPool['clientFor'] = ({ root, server }) =>
    Effect.gen(function* () {
      const key = `${root}\u0000${server.language}`
      const now = yield* Clock.currentTimeMillis
      const existing = servers.get(key)
      if (existing !== undefined) {
        existing.lastUsed = now
        return yield* Deferred.await(existing.deferred)
      }
      return yield* poolLock.withPermit(
        Effect.gen(function* () {
          const raced = servers.get(key)
          if (raced !== undefined) {
            raced.lastUsed = yield* Clock.currentTimeMillis
            return yield* Deferred.await(raced.deferred)
          }
          while (servers.size >= maxServers) {
            const oldest = leastRecentlyUsed()
            if (oldest === undefined) break
            yield* stop(oldest)
          }
          const rootUri = yield* WorkspacePaths.uriOf({ path: input.path, absolute: root })
          const pooled: PooledServer = {
            deferred: Deferred.makeUnsafe<LspClient, CodeIntelFailure>(),
            scope: Scope.forkUnsafe(input.scope),
            lastUsed: yield* Clock.currentTimeMillis,
          }
          servers.set(key, pooled)
          const start = Effect.gen(function* () {
            if (input.guard !== undefined) {
              const decision = yield* input.guard.claim(server.command.join(' '))
              if (decision._tag === 'Refused') return yield* new CodeIntelFailure({ message: decision.message, server: server.language, hint: decision.hint })
              if (decision._tag === 'Granted') yield* Scope.addFinalizer(pooled.scope, input.guard.release(decision.ticket))
            }
            return yield* makeLspClient({
              language: server.language,
              root,
              rootUri,
              command: server.command,
              environment: server.environment,
              initializationOptions: server.initializationOptions,
              startTimeoutMs,
            }).pipe(Effect.provideService(Scope.Scope, pooled.scope), Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, input.spawner))
          })
          yield* start.pipe(
            Effect.flatMap(client => Deferred.succeed(pooled.deferred, client)),
            Effect.catchCause(cause =>
              Effect.gen(function* () {
                if (servers.get(key) === pooled) yield* stop(key)
                yield* Deferred.failCause(pooled.deferred, cause)
              }),
            ),
            Effect.forkIn(input.scope),
          )
          return yield* Deferred.await(pooled.deferred)
        }),
      )
    })

  const outcome = (servers: ServerSet, server: ResolvedServer | undefined, root: string) =>
    Effect.gen(function* () {
      if (server === undefined)
        return {
          _tag: 'Unavailable' as const,
          reason: `no language server covers this file; add one with code-intel \`servers\` (${servers.servers.map(entry => entry.extensions.join('/')).join(', ') || 'none configured'})`,
        }
      return yield* clientFor({ root, server }).pipe(
        Effect.map((client): ClientOutcome => ({ _tag: 'Client', client, server })),
        Effect.catch(error => Effect.succeed<ClientOutcome>({ _tag: 'Unavailable', reason: `${error.message}. ${error.hint}` })),
      )
    })

  const clientForFile: ServerPool['clientForFile'] = ({ root, file }) =>
    Effect.gen(function* () {
      const servers = yield* serversFor(root)
      const extension = input.path.extname(file).toLowerCase()
      const server = servers.servers.find(entry => entry.extensions.includes(extension))
      return yield* outcome(servers, server, root)
    })

  const clientForLanguage: ServerPool['clientForLanguage'] = ({ root, language }) =>
    Effect.gen(function* () {
      const servers = yield* serversFor(root)
      const server = servers.servers.find(entry => entry.language === language)
      if (server !== undefined) return yield* outcome(servers, server, root)

      const missing = servers.unavailable.find(entry => entry.language === language)
      return {
        _tag: 'Unavailable' as const,
        reason: missing?.reason ?? `no ${language} language server is configured; add one with code-intel \`servers\``,
      }
    })

  return { clientFor, clientForFile, clientForLanguage, serversFor } satisfies ServerPool
})
