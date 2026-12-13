#!/usr/bin/env node
/**
 * `poc/dsh-headless-route` — one run of the official DeepSeek harness, reduced to the one fact a proof needs: which
 * provider route the shipped `headless` profile actually took, and whether the run completed.
 *
 * The probe is scratch-only by construction. It accepts a binary path the caller reviewed, a DSH home the caller created
 * for this run, and a provider/model pair; it writes an ephemeral `agent-default-model` patch (plus an `llm-deepseek`
 * overlay when the caller points the route at a loopback endpoint), starts
 * `dsh --profile headless --patch <path> --json --permission-mode workspace-write --approval-policy never -` with the
 * task on stdin, and keeps only the public verdict: the opening `session` identity and the terminal `final` reason.
 * Model text, reasoning, tool payloads and stderr diagnostics are drained and dropped, never retained and never printed;
 * the child's environment is built from scratch (`PATH`, the scratch `HOME` and `DSH_HOME`, a scratch `TMPDIR`, no
 * proxy, one placeholder credential), so nothing of the caller's install or of a real key can reach it.
 *
 * What it does not do, on purpose: read or copy a pre-existing home's credentials, guess a flag or a model id, or
 * register any provider as a working feature. A refusal is an answer too — the probe says which precondition failed
 * instead of touching an install that is not its own.
 */
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Command, Flag } from 'effect/cli'
import { Config, Console, Duration, Effect, FileSystem, Option, Path, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { WallClock } from '@notrecode/runtime-contracts/wall-clock'

/**
 * The provider and model a run pins, as identifiers: an id that is not a plain lowercase token is refused before any
 * patch is written, because a typo must not become a route nobody planned.
 */
export const Route = Schema.Struct({
  provider: Schema.String.pipe(Schema.check(Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,63}$/))),
  model: Schema.String.pipe(Schema.check(Schema.isPattern(/^[a-z0-9][a-z0-9.-]{0,63}$/))),
})
export type Route = typeof Route.Type

/**
 * Every route the shipped `headless` profile composes without extra configuration, read from 0.2.2-rc.2: the
 * `deepseek-official` API-key route and the two models in its built-in catalog (`dsh-llm-deepseek-api-key`), which the
 * default `agent-default-model` row pins to `deepseek-flash`. A pair outside this list is not proof material: the
 * profile does not compose it, so a run would fail for a reason unrelated to the question the probe asks.
 */
export const composedRoutes: ReadonlyArray<Route> = [
  { provider: 'deepseek-official', model: 'deepseek-flash' },
  { provider: 'deepseek-official', model: 'deepseek-v4-pro' },
]

/** The placeholder written under the caller's credential reference: a value the provider must reject, not a key. */
export const placeholderCredential = 'probe-dummy-not-a-credential'

/** Why a run cannot be attempted. Each one is a precondition of the proof, not a failure of the harness. */
export type RefusalCode = 'unreviewed-binary' | 'unsafe-home' | 'unsafe-work-dir' | 'credential-in-scratch-home' | 'unsupported-route' | 'base-url-not-loopback'

/**
 * What one run leaves behind. `completed` is the only outcome that claims anything: exit zero *and* a terminal `final`
 * whose reason is `completed` *and* the same public session identity the run opened with. Everything else names the one
 * check that failed — never a transcript.
 */
export type ProbeReport =
  | {
      readonly outcome: 'completed'
      readonly sessionId: string
      readonly reason: 'completed'
      /** Events projected before the terminal one: how much the run said, never what it said. */
      readonly events: number
      /** The ephemeral patch this run wrote; it lives and dies with the scratch home. */
      readonly patch: string
    }
  | { readonly outcome: 'failed'; readonly code: string; readonly sessionId: string | null; readonly reason: string | null }
  | { readonly outcome: 'refused'; readonly code: RefusalCode; readonly detail: string }

export interface ProbeOptions {
  /** The official `dsh` executable, absolute and reviewed by the caller. Never a bare name. */
  readonly binary: string
  /** The caller's scratch DSH home: empty, created for these runs, deleted with them. */
  readonly home: string
  /** The working directory of the run: what the session records, and what a resume must match. */
  readonly workDir: string
  readonly route: Route
  /** The harmless task text, sent verbatim on stdin. */
  readonly prompt: string
  /** The whole `PATH` the child runs with: nothing else of the caller's environment is inherited. */
  readonly searchPath: string
  /** The caller's real home, used only to refuse a scratch home that would be the installation. */
  readonly hostHome: string
  /** A loopback Messages origin, when the proof stands up its own endpoint instead of the provider's. */
  readonly baseURL?: string | undefined
  /** The credential *reference* the overlay names; the probe exports a placeholder under it, never a key. */
  readonly apiKeyEnv?: string | undefined
  /** The Session identity to adopt, for a resume run. */
  readonly sessionId?: string | undefined
  /** How long one run may take. Default: two minutes. */
  readonly timeoutMs?: number | undefined
}

const refuse = (code: RefusalCode, detail: string): ProbeReport => ({ outcome: 'refused', code, detail })

const isExecutableFile = (fs: FileSystem.FileSystem, candidate: string) =>
  fs.stat(candidate).pipe(
    Effect.map(metadata => metadata.type === 'File' && (Number(metadata.mode) & 0o111) !== 0),
    Effect.orElseSucceed(() => false),
  )

const isDirectory = (fs: FileSystem.FileSystem, candidate: string) =>
  fs.stat(candidate).pipe(
    Effect.map(metadata => metadata.type === 'Directory'),
    Effect.orElseSucceed(() => false),
  )

const contains = (directory: string, candidate: string) => candidate === directory || candidate.startsWith(`${directory}/`)

/** A Messages origin is only an isolation claim when it cannot leave the machine. */
const isLoopback = (url: URL) => url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]', '::1'].includes(url.hostname)

/** The one patch layer a run adds: the default model pin, and an endpoint only when the proof owns it. */
export const patchFor = (route: Route, endpoint?: { readonly baseURL: string; readonly apiKeyEnv: string } | undefined): string => {
  const lines = [
    '# Written by poc/dsh-headless-route/probe.ts for one run: an ephemeral overlay, deleted with the scratch home.',
    '- id: agent-default-model',
    '  config:',
    `    provider: ${route.provider}`,
    `    model: ${route.model}`,
  ]
  if (endpoint !== undefined) {
    lines.push('- id: llm-deepseek', '  config:', `    baseURL: ${endpoint.baseURL}`, `    apiKeyEnv: ${endpoint.apiKeyEnv}`)
  }
  return `${lines.join('\n')}\n`
}

/** What the probe keeps from one NDJSON stream: identities and counts, no text. */
interface Projection {
  readonly sessionId: string | null
  readonly final: { readonly sessionId: string | null; readonly reason: string | null } | null
  readonly events: number
}

const emptyProjection: Projection = { sessionId: null, final: null, events: 0 }

/**
 * The two fields of a projected event this probe is allowed to read. Everything else a `--json` line may carry — `text`,
 * `thinking`, tool calls and results, diagnostics — is absent from the schema, so decoding drops it before any code can
 * keep it: the boundary is a decode, not a lookup into an open dictionary.
 */
const Event = Schema.Struct({
  type: Schema.optionalKey(Schema.String),
  sessionId: Schema.optionalKey(Schema.String),
  reason: Schema.optionalKey(Schema.Struct({ kind: Schema.optionalKey(Schema.String) })),
})
const decodeEvent = Schema.decodeUnknownOption(Schema.fromJsonString(Event))

/**
 * Fold one event line into the projection. A line that is not an event (a loader diagnostic on stdout, a partial write)
 * decodes to nothing and is dropped with no trace; a `text`, `thinking`, `tool_call`, `tool_result` or `error` event
 * contributes only its count.
 */
const fold = (projection: Projection, line: string): Projection => {
  const decoded = Option.getOrUndefined(decodeEvent(line))
  if (decoded === undefined) return projection
  const events = projection.events + 1
  if (decoded.type === 'session' && projection.sessionId === null) {
    return { ...projection, sessionId: decoded.sessionId ?? null, events }
  }
  if (decoded.type === 'final') {
    return { ...projection, final: { sessionId: decoded.sessionId ?? null, reason: decoded.reason?.kind ?? null }, events }
  }
  return { ...projection, events }
}

const verdict = (options: ProbeOptions, patch: string, projection: Projection, exitCode: Option.Option<number>): ProbeReport => {
  const code = Option.getOrUndefined(exitCode)
  const sessionId = projection.sessionId
  if (code === undefined) return { outcome: 'failed', code: 'timeout', sessionId, reason: projection.final?.reason ?? null }
  if (code !== 0) return { outcome: 'failed', code: `exit-${code}`, sessionId, reason: projection.final?.reason ?? null }
  // Exit zero is not a claim: a well-formed stream can describe a failed run, and a failure outside a turn ends it
  // without a `final` at all (`dsh-headless`: the `dsh:` diagnostics on stderr, an `error` event on stdout).
  if (projection.final === null) return { outcome: 'failed', code: 'final-missing', sessionId, reason: null }
  if (projection.final.reason !== 'completed')
    return { outcome: 'failed', code: `final-${projection.final.reason ?? 'unknown'}`, sessionId, reason: projection.final.reason }
  // The terminal event repeats the exact identity: a run whose two halves disagree proves nothing about one session.
  if (projection.final.sessionId === null || projection.final.sessionId !== sessionId) {
    return { outcome: 'failed', code: 'session-mismatch', sessionId, reason: projection.final.reason }
  }
  if (sessionId === null) return { outcome: 'failed', code: 'session-missing', sessionId: null, reason: projection.final.reason }
  return { outcome: 'completed', sessionId, reason: 'completed', events: projection.events, patch }
}

/**
 * Run the official binary once, or refuse to. The report is data: the caller decides what it means, and the fixture
 * child in `test/probe.test.ts` is the only thing that can stand in for the binary — never a passing run.
 */
export const probe = (options: ProbeOptions) =>
  // One scope per run: the child is killed with it, and the caller needs none.
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner

      // 1. The binary is a path a reviewer chose, not a name looked up in whatever PATH happens to be.
      const binary = path.resolve(options.binary)
      if (!path.isAbsolute(options.binary) || !(yield* isExecutableFile(fs, binary))) {
        return refuse('unreviewed-binary', 'the binary must be an absolute path to an executable regular file')
      }

      // 2. The home is scratch: never the installation the caller is signed into, and never inside it.
      const home = path.resolve(options.home)
      const realHome = path.join(options.hostHome, '.dsh')
      if (!path.isAbsolute(options.home) || !(yield* isDirectory(fs, home)) || contains(realHome, home) || contains(options.hostHome, home)) {
        return refuse('unsafe-home', "the home must be an existing directory outside the caller's home and their .dsh install")
      }
      const workDir = path.resolve(options.workDir)
      if (!path.isAbsolute(options.workDir) || !(yield* isDirectory(fs, workDir))) {
        return refuse('unsafe-work-dir', 'the working directory must be an existing absolute directory')
      }
      // 3. A scratch home starts empty: a `.env` there is a credential, and the probe copies none.
      if (yield* fs.exists(path.join(home, '.env'))) {
        return refuse('credential-in-scratch-home', 'the scratch home already holds a .env; start from an empty directory')
      }

      // 4. The route is one the profile composes, and a loopback endpoint stays on the machine.
      if (!composedRoutes.some(composed => composed.provider === options.route.provider && composed.model === options.route.model)) {
        return refuse(
          'unsupported-route',
          `the shipped headless profile composes ${composedRoutes.map(route => `${route.provider}/${route.model}`).join(', ')}`,
        )
      }
      const endpoint =
        options.baseURL === undefined
          ? undefined
          : (() => {
              const parsed = URL.parse(options.baseURL)
              return parsed !== null && isLoopback(parsed) ? { baseURL: options.baseURL, apiKeyEnv: options.apiKeyEnv ?? 'PROBE_API_KEY' } : null
            })()
      if (endpoint === null) return refuse('base-url-not-loopback', 'the base URL must be an http origin on 127.0.0.1, localhost or ::1')

      // 5. One ephemeral patch, one scratch tmp: both inside the home and the work directory the caller owns.
      const patches = path.join(home, 'probe')
      yield* fs.makeDirectory(patches, { recursive: true, mode: 0o700 })
      const patch = path.join(patches, `patch-${WallClock.randomId()}.yml`)
      yield* fs.writeFileString(patch, patchFor(options.route, endpoint), { mode: 0o600 })
      const temporary = path.join(workDir, 'tmp')
      yield* fs.makeDirectory(temporary, { recursive: true })

      const child = yield* spawner.spawn(
        ChildProcess.make(
          binary,
          [
            '--profile',
            'headless',
            '--patch',
            patch,
            '--json',
            // The documented supervision defaults: the workspace stays the only writable root and nothing waits for a
            // person who is not there.
            '--permission-mode',
            'workspace-write',
            '--approval-policy',
            'never',
            ...(options.sessionId === undefined ? [] : ['--session-id', options.sessionId]),
            '-',
          ],
          {
            cwd: workDir,
            // Built from nothing: no caller variable, so no real key, proxy or stored install can reach the run.
            env: {
              PATH: options.searchPath,
              HOME: home,
              DSH_HOME: home,
              TMPDIR: temporary,
              NO_PROXY: '127.0.0.1,localhost,::1',
              no_proxy: '127.0.0.1,localhost,::1',
              ...(options.apiKeyEnv === undefined ? {} : { [options.apiKeyEnv]: placeholderCredential }),
            },
            extendEnv: false,
            stdin: Stream.encodeText(Stream.make(`${options.prompt}\n`)),
            forceKillAfter: '2 seconds',
          },
        ),
      )

      const ran = Effect.all(
        [
          Stream.runFold(Stream.splitLines(Stream.decodeText(child.stdout)), () => emptyProjection, fold),
          // Drained and dropped: reasoning and diagnostics are the child's business, and stderr is where model text leaks.
          Stream.runDrain(Stream.decodeText(child.stderr)),
          child.exitCode,
        ],
        { concurrency: 'unbounded' },
      )
      const outcome = yield* Effect.timeoutOption(ran, Duration.millis(options.timeoutMs ?? 120_000))

      if (Option.isNone(outcome)) return verdict(options, patch, emptyProjection, Option.none())
      const [projection, , exitCode] = outcome.value
      return verdict(options, patch, projection, Option.some(exitCode))
    }),
  ).pipe(
    Effect.catchTag('PlatformError', error => Effect.succeed<ProbeReport>({ outcome: 'failed', code: 'spawn-failed', sessionId: null, reason: error.message })),
  )

const exitCodeOf = (report: ProbeReport) => (report.outcome === 'completed' ? 0 : report.outcome === 'refused' ? 2 : 1)

const inspect = Command.make(
  'probe',
  {
    dsh: Flag.String('dsh').pipe(Flag.withDescription('Absolute path to the reviewed, installed dsh executable.')),
    home: Flag.String('home').pipe(Flag.withDescription('Scratch DSH home for these runs: empty, outside your own install.')),
    work: Flag.String('work').pipe(Flag.withDescription('Working directory the run records, and a resume must match.')),
    provider: Flag.String('provider').pipe(Flag.withDescription(`Route provider (${composedRoutes[0]?.provider ?? ''}).`)),
    model: Flag.String('model').pipe(Flag.withDescription(`Route model (${composedRoutes.map(route => route.model).join(', ')}).`)),
    prompt: Flag.String('prompt').pipe(Flag.withDescription('The harmless task, sent verbatim on stdin.')),
    baseUrl: Flag.optional(Flag.String('base-url')).pipe(Flag.withDescription('Loopback Messages origin, when the proof serves its own endpoint.')),
    apiKeyEnv: Flag.optional(Flag.String('api-key-env')).pipe(
      Flag.withDescription('Credential reference the overlay names; a placeholder is exported under it.'),
    ),
    session: Flag.optional(Flag.String('session')).pipe(Flag.withDescription('Session identity to adopt, for a resume run.')),
    path: Flag.String('path').pipe(Flag.withFallbackConfig(Config.String('PATH')), Flag.withDescription('The whole PATH the child runs with.')),
    hostHome: Flag.String('host-home').pipe(
      Flag.withFallbackConfig(Config.String('HOME')),
      Flag.withDescription('Your real home, used only to refuse a scratch home that is the installation.'),
    ),
  },
  config =>
    Effect.gen(function* () {
      const report = yield* probe({
        binary: config.dsh,
        home: config.home,
        workDir: config.work,
        route: { provider: config.provider, model: config.model },
        prompt: config.prompt,
        searchPath: config.path,
        hostHome: config.hostHome,
        baseURL: Option.getOrUndefined(config.baseUrl),
        apiKeyEnv: Option.getOrUndefined(config.apiKeyEnv),
        sessionId: Option.getOrUndefined(config.session),
      })
      yield* Console.log(JSON.stringify(report))
      // 0 completed, 1 failed, 2 refused: a script can tell "it worked" from "it did not run" without parsing the line.
      yield* Effect.sync(() => {
        process.exitCode = exitCodeOf(report)
      })
    }),
)

if (import.meta.main) Command.run(inspect, { version: '0.0.0' }).pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
