import { ChildProcessSpawner } from 'effect/process'
import { Deferred, Effect, FileSystem, Option, Path, Schema, Scope } from 'effect'
import { CodeIntelFailure, type CodeIntelSettings, type LanguageServerSpec, defaults } from '../contracts.ts'
import { WorkspacePaths } from '../workspace.ts'
import { type LspClient, makeLspClient } from './client.ts'

export interface ResolvedServer {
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

export type ClientOutcome =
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

const localBinaries = (input: ResolveServersInput): Effect.Effect<Readonly<Record<string, string>>> =>
  Effect.gen(function* () {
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
      found.flatMap(candidate =>
        candidate.exists ? [[candidate.binary, input.path.join(input.root, 'node_modules', '.bin', candidate.binary)] as const] : [],
      ),
    )
  })

const resolveTypescript = (input: ResolveServersInput, spec: LanguageServerSpec | undefined): Effect.Effect<ResolvedServer> =>
  Effect.gen(function* () {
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
export const resolveServers = (input: ResolveServersInput): Effect.Effect<ServerSet> =>
  Effect.gen(function* () {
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

export interface ServerPool {
  /** Starts (once) or returns the server for a language under this workspace root. */
  readonly clientFor: (input: { readonly root: string; readonly server: ResolvedServer }) => Effect.Effect<LspClient, CodeIntelFailure>
  /** The server and client for a file, or why no server covers it. */
  readonly clientForFile: (input: { readonly root: string; readonly file: string }) => Effect.Effect<ClientOutcome>
  /** The server and client for `language`, used by workspace symbol search. */
  readonly clientForLanguage: (input: { readonly root: string; readonly language: string }) => Effect.Effect<ClientOutcome>
  readonly serversFor: (root: string) => Effect.Effect<ServerSet>
}

/**
 * Lazy servers, one per workspace root and language, alive for the plugin scope. A failed start is forgotten so the
 * next edit retries instead of caching a broken server forever.
 */
export const makeServerPool = (input: {
  readonly fs: FileSystem.FileSystem
  readonly path: Path.Path
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner['Service']
  readonly settings: CodeIntelSettings
  readonly scope: Scope.Scope
}): ServerPool => {
  const sets = new Map<string, Effect.Effect<ServerSet>>()
  const clients = new Map<string, Deferred.Deferred<LspClient, CodeIntelFailure>>()
  const startTimeoutMs = input.settings.diagnostics?.startTimeoutMs ?? defaults.startTimeoutMs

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
      const deferred = clients.get(key) ?? (yield* Deferred.make<LspClient, CodeIntelFailure>())
      if (!clients.has(key)) {
        clients.set(key, deferred)
        const rootUri = yield* WorkspacePaths.uriOf({ path: input.path, absolute: root })
        const start = makeLspClient({
          language: server.language,
          root,
          rootUri,
          command: server.command,
          environment: server.environment,
          initializationOptions: server.initializationOptions,
          startTimeoutMs,
        }).pipe(Effect.provideService(Scope.Scope, input.scope), Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, input.spawner))
        yield* start.pipe(
          Effect.flatMap(client => Deferred.succeed(deferred, client)),
          Effect.catchCause(cause =>
            Effect.gen(function* () {
              clients.delete(key)
              yield* Deferred.failCause(deferred, cause)
            }),
          ),
          Effect.forkIn(input.scope),
        )
      }
      return yield* Deferred.await(deferred)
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

  return { clientFor, clientForFile, clientForLanguage, serversFor }
}
