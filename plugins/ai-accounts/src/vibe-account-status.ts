import { ChildProcess, type ChildProcessSpawner } from 'effect/process'
import { Cause, Duration, Effect, Option, Queue, Ref, Schema, Stream } from 'effect'
import type { AuthState } from './contracts.ts'
import type { ProfileEnvironment } from './drivers.ts'

/**
 * Mistral Vibe's sign-in state, read through its own official `vibe-app-server` (3.1.5+): `initialize`, the connection
 * contract's `initialized` acknowledgement, `session/start` in an empty scratch folder, then `account/read` and
 * `providerAuth/read`, and the session closed without a turn. The shapes come from the app-server's own sources at
 * v3.1.5 (`vibe/app_server/protocol.py`, `_connection_protocol.py`, `_account.py`, `provider_auth.py`); no Vibe auth file
 * is opened and no private HTTP endpoint is called, because the CLI is the only thing that talks to Mistral.
 *
 * A `ready` account view is not evidence of the subscription: a profile signed in with an API key reports `ready` too.
 * The subscription is proven by an OIDC credential source in use, or by a Vibe plan on the account view; signed out is
 * reported only on positive evidence (no credential source at all, or an account service that refused the sign-in).
 * Anything else — an absent binary, an older server, an answer this read cannot decode, a deadline — stays `unknown`
 * with the step that unblocks it. No key preview, identity or account reply ever leaves here.
 */

/** The oldest `vibe-app-server` this exchange is written against: its acknowledgement and its two account reads. */
const minimumVersion = [3, 1, 5] as const

/** The client `initialize` announces. It names maocode, never the account it reads. */
const clientInfo = { name: 'maocode', version: '0.1.0' } as const

/** How much of one line, and of the whole reply, this read keeps: a server that writes more is not answering this. */
const maxLineBytes = 64 * 1024
const maxReplyBytes = 1024 * 1024
const maxLines = 200

/** What one account read answered, as far as this module consumes it: nothing else on the wire is kept. */
const AccountReply = Schema.Struct({
  account: Schema.Struct({
    // `vibe.app_server.models.AccountStatus`, in the order the CLI serializes it.
    status: Schema.Literals(['ready', 'missing_key', 'unauthorized', 'unavailable']),
    // `AccountPlanView.kind`: `api` is an API key's plan, `chat` the Vibe subscription's.
    plan: Schema.optionalKey(Schema.NullOr(Schema.Struct({ kind: Schema.optionalKey(Schema.String) }))),
  }),
})
const decodeAccount = Schema.decodeUnknownOption(AccountReply)

/** The redacted provider snapshot: how the profile authenticates and where its credential comes from, nothing more. */
const ProviderAuthReply = Schema.Struct({
  auth: Schema.Struct({
    auth_kind: Schema.optionalKey(Schema.String),
    sources: Schema.optionalKey(Schema.Array(Schema.Struct({ kind: Schema.optionalKey(Schema.String), state: Schema.optionalKey(Schema.String) }))),
  }),
})
const decodeProviderAuth = Schema.decodeUnknownOption(ProviderAuthReply)

const InitializeReply = Schema.Struct({ server_info: Schema.Struct({ version: Schema.String }) })
const SessionReply = Schema.Struct({ state: Schema.Struct({ session: Schema.Struct({ id: Schema.String }) }) })
const decodeInitialize = Schema.decodeUnknownOption(InitializeReply)
const decodeSession = Schema.decodeUnknownOption(SessionReply)

/** One line the server wrote: a reply to a request (`id` with `result` or `error`) or a notification (`method`). */
const Envelope = Schema.Struct({
  id: Schema.optionalKey(Schema.Union([Schema.Number, Schema.String])),
  method: Schema.optionalKey(Schema.String),
  result: Schema.optionalKey(Schema.Json),
  error: Schema.optionalKey(
    Schema.Struct({ code: Schema.optionalKey(Schema.Union([Schema.Number, Schema.String])), message: Schema.optionalKey(Schema.String) }),
  ),
})
const decodeEnvelope = Schema.decodeUnknownOption(Envelope)
const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json))

/** What a read answers. `method` names how the profile authenticates (`vibe-oidc`, `api-key`), never who it is. */
export interface VibeAccountReading {
  readonly state: AuthState
  readonly method: string | null
  readonly detail: string
}

export interface VibeAccountProbeOptions {
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner['Service']
  /** The `vibe-app-server` program. A test points this at the protocol fixture. */
  readonly binary: string
  /** Its own argv only: the official program needs none. */
  readonly args?: ReadonlyArray<string>
  /** The Vibe home the probe pins: the account's profile, and the only directory the CLI reads. */
  readonly profileDir: string
  /** An empty scratch folder the session opens in, so no project's config, skills or hooks are loaded. */
  readonly cwd: string
  /** The account probe's bound: the same deadline a status read gets from the account loop. */
  readonly deadline: Duration.Input
}

/**
 * What the app-server is handed: it reads this profile and nothing else, `vibe --setup`'s browser sign-in is forced (an
 * API key would otherwise win over it), and an inherited key is removed rather than passed on.
 */
export const vibeProbeEnvironment = (profileDir: string): ProfileEnvironment => ({
  VIBE_HOME: profileDir,
  VIBE_CLI_OIDC_ENABLED: '1',
  MISTRAL_API_KEY: null,
})

/**
 * One line the probe writes: a request with its id and params, or the `initialized` acknowledgement, which carries no id.
 * The shapes here are the documented request envelopes, so nothing a caller hands over reaches the wire untyped.
 */
interface Outgoing {
  readonly jsonrpc: '2.0'
  readonly id?: number
  readonly method: string
  readonly params?: Schema.Json
}

const reading = (state: AuthState, method: string | null, detail: string): VibeAccountReading => ({ state, method, detail })

const unknown = (detail: string, method: string | null = null) => reading('unknown', method, detail)

/** The read could not use the answer it got: the exchange stops instead of guessing, and the caller reports `unknown`. */
class VibeProbeUnsupported extends Schema.TaggedError<VibeProbeUnsupported>()('VibeProbeUnsupported', {
  detail: Schema.String,
  hint: Schema.String,
}) {}

const unsupported = (detail: string) =>
  Effect.fail(new VibeProbeUnsupported({ detail, hint: 'Upgrade or install the Vibe CLI (`vibe --setup`), then run `mao accounts status` again.' }))

const signInHint = 'run accounts.login (vibe --setup) and choose the browser sign-in.'

const ambiguous = `vibe-app-server answered something this read cannot use: upgrade the Vibe CLI to 3.1.5 or newer, then run accounts.status again.`

const failedRead = unknown(
  'the read of vibe-app-server failed before it answered: run accounts.status again, and upgrade the Vibe CLI to 3.1.5 or newer if it repeats.',
)

/** The reply's own error, reduced to its code: never its message, which a server may fill with the account it read. */
const refusalOf = (error: { readonly code?: number | string | undefined }): string => (error.code === undefined ? 'an error' : `error ${String(error.code)}`)

/** A version this exchange needs, or `null` when the server did not name three numbers. */
const versionOf = (text: string): readonly [number, number, number] | null => {
  const match = /^(\d+)\.(\d+)\.(\d+)/u.exec(text.trim())
  if (match === null) return null
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

const atLeastMinimum = (version: readonly [number, number, number]): boolean => {
  for (const index of [0, 1, 2] as const) {
    if (version[index] > minimumVersion[index]) return true
    if (version[index] < minimumVersion[index]) return false
  }
  return true
}

/** A line-splitting buffer that keeps at most one line's cap: a longer line is dropped, not accumulated. */
interface Pending {
  readonly line: Uint8Array
  readonly dropped: boolean
}

interface Split {
  readonly lines: ReadonlyArray<string>
  /** Lines dropped for going past `maxLineBytes`: the server wrote something this read refuses to keep. */
  readonly dropped: number
}

const emptyPending: Pending = { line: new Uint8Array(0), dropped: false }

const concatBytes = (left: Uint8Array, right: Uint8Array) => {
  const merged = new Uint8Array(left.length + right.length)
  merged.set(left)
  merged.set(right, left.length)
  return merged
}

const splitBounded = (state: Pending, chunk: Uint8Array): readonly [Pending, Split] => {
  const lines: string[] = []
  let dropped = 0
  let line = state.line
  let overlong = state.dropped
  let offset = 0
  while (offset < chunk.length) {
    const newline = chunk.indexOf(10, offset)
    const end = newline === -1 ? chunk.length : newline
    if (!overlong) {
      const segment = chunk.subarray(offset, end)
      if (segment.length > maxLineBytes - line.length) overlong = true
      else line = concatBytes(line, segment)
    }
    if (newline === -1) break
    if (overlong) dropped += 1
    else if (line.length > 0) lines.push(new TextDecoder().decode(line))
    line = new Uint8Array(0)
    overlong = false
    offset = newline + 1
  }
  return [
    { line, dropped: overlong },
    { lines, dropped },
  ]
}

/**
 * The account the CLI reported, as this read may state it. Only an OIDC credential source in use, or a Vibe plan on a
 * ready account, proves the subscription; a missing source and a refusing account service prove a sign-out; everything
 * else is ambiguous and stays unknown.
 */
const decide = (account: typeof AccountReply.Type.account, auth: typeof ProviderAuthReply.Type.auth): VibeAccountReading => {
  const planKind = account.plan?.kind ?? null
  const oidcSource = (auth.sources ?? []).find(source => source.kind === 'cli_oidc')
  if (oidcSource?.state === 'in_use')
    return reading('authenticated', 'vibe-oidc', "Mistral Vibe is signed in with the CLI's own browser sign-in (OIDC), so turns bill the subscription.")
  if (account.status === 'ready' && planKind === 'chat')
    return reading('authenticated', 'vibe-oidc', 'Mistral Vibe is signed in and reports a Vibe plan, so the subscription is in use.')
  if (account.status === 'unauthorized')
    return reading('unauthenticated', null, `Mistral Vibe's account service refused this profile, so it is signed out: ${signInHint}`)
  if (account.status === 'missing_key')
    return oidcSource === undefined
      ? reading('unauthenticated', null, `Mistral Vibe has no sign-in in this profile: ${signInHint}`)
      : unknown(
          `Mistral Vibe holds a browser sign-in this account read did not use, so the read cannot say whether the subscription is in use: run accounts.status again, and ${signInHint}`,
          'vibe-oidc',
        )
  if (account.status === 'ready')
    return unknown(
      planKind === 'api'
        ? `This Vibe profile signs in with an API key, not the subscription: ${signInHint} to bill Vibe & Studio from the plan.`
        : `This Vibe profile is ready for another provider's plan, so its Mistral subscription sign-in cannot be confirmed: ${signInHint}`,
      planKind === 'api' ? 'api-key' : null,
    )
  return unknown('vibe-app-server could not read the account (the account service answered unavailable): check the network, then run accounts.status again.')
}

const tooLate = (deadline: Duration.Input) =>
  unknown(
    `vibe-app-server did not answer within ${Duration.format(Duration.fromInputUnsafe(deadline))}: run it by hand in the account's profile to see what it waits for (a first-run prompt, an update, a proxy), or raise the plugin's probeDeadlineMs option.`,
  )

const absent = (binary: string) =>
  `could not start ${binary}: install Mistral Vibe 3.1.5 or newer, so its vibe-app-server is on PATH, then run accounts.status again.`

const lineTooLong = unknown(
  `vibe-app-server answered with a line longer than the ${Math.round(maxLineBytes / 1024)} KiB this read keeps, so the answer was dropped: upgrade the Vibe CLI to 3.1.5 or newer, then run accounts.status again.`,
)

/**
 * One exchange with the profile's app-server, from `initialize` to the closed session. It ends the process however the
 * exchange ends, opens no turn, and answers only what the two reads and the CLI's own version justify.
 */
const exchange = (options: VibeAccountProbeOptions) =>
  Effect.gen(function* () {
    const handle = yield* options.spawner
      .spawn(
        ChildProcess.make(options.binary, [...(options.args ?? [])], {
          cwd: options.cwd,
          env: Object.fromEntries(Object.entries(vibeProbeEnvironment(options.profileDir)).map(([name, value]) => [name, value ?? undefined])),
          extendEnv: true,
          stdin: 'pipe',
          stdout: 'pipe',
          stderr: 'pipe',
          forceKillAfter: '1 second',
        }),
      )
      .pipe(
        Effect.mapError(
          () =>
            new VibeProbeUnsupported({
              detail: absent(options.binary),
              hint: 'Upgrade or install the Vibe CLI (`vibe --setup`), then run `mao accounts status` again.',
            }),
        ),
      )
    // The process goes with the exchange: a deadline, an interruption and a clean answer all close it the same way.
    yield* Effect.addFinalizer(() => Effect.ignore(handle.kill()))

    const lines = yield* Queue.unbounded<string, Cause.Done>()
    const pending = yield* Ref.make<Pending>(emptyPending)
    const dropped = yield* Ref.make(0)
    const seen = yield* Ref.make({ bytes: 0, lines: 0 })
    const closeLines = Effect.ignore(Queue.end(lines))
    const encoder = new TextEncoder()
    const writes = yield* Queue.unbounded<string>()
    const write = (message: Outgoing) => Queue.offer(writes, `${JSON.stringify(message)}\n`)

    // One sink for the whole exchange: a sink per line would close the server's input after the first request.
    yield* Effect.forkScoped(Stream.run(Stream.fromQueue(writes).pipe(Stream.map(line => encoder.encode(line))), handle.stdin).pipe(Effect.ignore))
    // Bounded, in bytes and in lines: a server that writes megabytes keeps neither this process's heap nor a reply.
    yield* Effect.forkScoped(
      handle.stdout.pipe(
        Stream.runForEach(chunk =>
          Effect.gen(function* () {
            const [next, split] = splitBounded(yield* Ref.get(pending), chunk)
            yield* Ref.set(pending, next)
            // A line past the cap is the end of the answer, not something to wait behind: the read reports it at once.
            if (split.dropped > 0) {
              yield* Ref.update(dropped, count => count + split.dropped)
              return yield* closeLines
            }
            for (const line of split.lines) {
              const counts = yield* Ref.updateAndGet(seen, current => ({ bytes: current.bytes + line.length, lines: current.lines + 1 }))
              if (counts.bytes > maxReplyBytes || counts.lines > maxLines) return yield* closeLines
              yield* Queue.offer(lines, line)
            }
          }),
        ),
        Effect.andThen(closeLines),
        Effect.catchCause(() => closeLines),
      ),
    )
    // The server's exit ends the read too: a line it never wrote cannot arrive later.
    yield* Effect.forkScoped(handle.exitCode.pipe(Effect.ignore, Effect.andThen(closeLines)))

    /** One line from the server, or none once it is gone or past the cap. */
    const takeLine = Queue.take(lines).pipe(
      Effect.map(Option.some<string>),
      Effect.catchCause(() => Effect.succeed(Option.none<string>())),
    )

    /** The reply to `id`: notifications that arrive before it are skipped, and its refusal ends the read. */
    const replyTo = (id: number, method: string): Effect.Effect<Schema.Json, VibeProbeUnsupported> =>
      Effect.flatMap(takeLine, line => {
        if (Option.isNone(line))
          return Effect.flatMap(Ref.get(dropped), count =>
            unsupported(
              count > 0
                ? lineTooLong.detail
                : `vibe-app-server stopped before it answered ${method}: run it by hand in the account's profile to see why, then run accounts.status again.`,
            ),
          )
        const message = Option.flatMap(decodeJson(line.value), decodeEnvelope)
        if (Option.isNone(message)) return unsupported(ambiguous)
        const value = message.value
        if (value.method !== undefined || value.id !== id) return replyTo(id, method)
        if (value.error !== undefined)
          return unsupported(`${method} was refused (${refusalOf(value.error)}): upgrade the Vibe CLI to 3.1.5 or newer, then run accounts.status again.`)
        return Effect.succeed<Schema.Json>(value.result ?? null)
      })

    const asked = (id: number, method: string, params: Schema.Json) => Effect.andThen(write({ jsonrpc: '2.0', id, method, params }), replyTo(id, method))

    const hello = decodeInitialize(yield* asked(1, 'initialize', { client_info: { ...clientInfo }, capabilities: {} }))
    if (Option.isNone(hello)) return yield* unsupported(ambiguous)
    const version = versionOf(hello.value.server_info.version)
    if (version === null) return yield* unsupported(ambiguous)
    if (!atLeastMinimum(version))
      return yield* unsupported(
        `vibe-app-server ${hello.value.server_info.version} is older than the 3.1.5 this read needs: upgrade the Vibe CLI, then run accounts.status again.`,
      )
    // The connection contract: the server accepts no other request until its `initialize` is acknowledged.
    yield* write({ jsonrpc: '2.0', method: 'initialized', params: {} })

    const started = decodeSession(yield* asked(2, 'session/start', { agent_config: { cwd: options.cwd }, history_limit: 1 }))
    if (Option.isNone(started)) return yield* unsupported(ambiguous)
    const sessionId = started.value.state.session.id

    const account = decodeAccount(yield* asked(3, 'account/read', { session_id: sessionId }))
    if (Option.isNone(account)) return yield* unsupported(ambiguous)
    // Where the account view alone cannot tell a subscription from an API key, the redacted provider snapshot can. A
    // refusal here is not fatal: the account view alone still decides, at worst as unknown.
    const authWire = yield* Effect.option(asked(4, 'providerAuth/read', { session_id: sessionId }))
    const auth = Option.isSome(authWire) ? decodeProviderAuth(authWire.value) : Option.none()
    const outcome = decide(account.value.account, Option.isNone(auth) ? {} : auth.value.auth)
    // The close is the last line on the wire — no turn ever preceded it — and a failed close does not lose the answer.
    yield* Effect.ignore(asked(5, 'session/stop', { session_id: sessionId }))
    return outcome
  }).pipe(Effect.scoped, Effect.withSpan('vibe account probe', { attributes: { binary: options.binary } }))

/**
 * The account's sign-in state as the Vibe CLI sees it. Never fails: every way the exchange can go wrong is a reading of
 * `unknown` that names the step which unblocks it, so a slow or missing CLI never signs an account out.
 */
export const readVibeAccountStatus = (options: VibeAccountProbeOptions): Effect.Effect<VibeAccountReading> =>
  Effect.catchCauseIf(
    Effect.catchTag(exchange(options), 'VibeProbeUnsupported', error => Effect.succeed(unknown(error.detail))),
    cause => !Cause.hasInterrupts(cause),
    () => Effect.succeed(failedRead),
  ).pipe(Effect.timeoutOrElse({ duration: options.deadline, orElse: () => Effect.succeed(tooLate(options.deadline)) }))
