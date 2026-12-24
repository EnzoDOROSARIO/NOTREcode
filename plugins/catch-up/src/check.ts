import type { WireError } from '@notrecode/kernel/errors'
import { CurrentInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { Clock, Effect, Fiber, Option, Ref, Schema, Stream } from 'effect'
import type { InstallationCheck } from './contracts.ts'
import {
  AccountRows,
  AgentRows,
  AskRows,
  changesOf,
  type Fact,
  InstallationFacts,
  LandingQueueRows,
  LandingRows,
  MachineReading,
  MachineTargets,
  MainStatus,
} from './installation.ts'

/** A machine or a plugin that answers later than this is listed as unknown, so one slow host never holds the check. */
const patience = '1500 millis'
/** Landings read per check; the full list shows fewer. */
const landingsRead = 20
/** Lines of one source in the full list. */
const linesPerSource = 10
/** Callers whose last check is kept. */
const callersKept = 200

interface Reading {
  readonly facts: ReadonlyArray<Fact>
  /** The key prefixes that did not answer, each with why. */
  readonly unknown: ReadonlyArray<{ readonly source: string; readonly keys: string; readonly reason: string }>
}

interface LastCheck {
  readonly at: number
  readonly facts: ReadonlyArray<Fact>
}

const PeerWords = Schema.Struct({ message: Schema.String })

/** Why a source did not answer, on one line: an operation's own error travels inside `OperationFailed`, so its words come first. */
const words = (error: WireError | Schema.SchemaError): string => {
  const own = error._tag === 'OperationFailed' ? Schema.decodeUnknownOption(PeerWords)(error.error) : Option.none()
  const message = Option.match(own, { onNone: () => error.message, onSome: inner => inner.message })

  return (message.split('\n')[0] ?? '').slice(0, 200) || error._tag
}

/**
 * The answer, or nothing once the patience is over. A read that is given up on is interrupted without waiting for its
 * end: a program it started can take longer to stop than the whole check may last.
 */
const inTime = Effect.fn('catch-up source read')(function* <A, E, R>(effect: Effect.Effect<A, E, R>) {
  const reading = yield* Effect.forkDetach(effect)

  return yield* Fiber.join(reading).pipe(Effect.timeoutOption(patience), Effect.ensuring(Effect.sync(() => reading.interruptUnsafe())))
})

/** One peer operation, read by id: every source is optional, and one that fails or is slow is unknown. */
const read = Effect.fnUntraced(function* <S extends Schema.Top & { readonly DecodingServices: never }>(input: {
  readonly operation: string
  readonly input: unknown
  /** `first`: the operation is a stream, and its first element is the answer. */
  readonly take?: 'first'
  readonly schema: S
  readonly source: string
  /** The facts this read answers for, by key prefix: they are kept from the last check when it fails. */
  readonly keys: string
  readonly facts: (answer: S['Type']) => ReadonlyArray<Fact>
}) {
  const kernel = yield* Kernel
  const unknown = (reason: string): Reading => ({ facts: [], unknown: [{ source: input.source, keys: input.keys, reason }] })

  const answered =
    input.take === 'first'
      ? kernel.streamEncoded(input.operation, input.input).pipe(Stream.runHead, Effect.map(Option.getOrElse(() => null)))
      : kernel.invokeEncoded(input.operation, input.input)

  return yield* answered.pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(input.schema)),
    Effect.map((answer): Reading => ({ facts: input.facts(answer), unknown: [] })),
    inTime,
    Effect.map(Option.getOrElse(() => unknown(`${input.operation} did not answer in ${patience.replace(' millis', ' ms')}`))),
    Effect.catch(error => Effect.succeed(unknown(words(error)))),
  )
})

const merge = (readings: ReadonlyArray<Reading>): Reading => ({
  facts: readings.flatMap(reading => reading.facts),
  unknown: readings.flatMap(reading => reading.unknown),
})

const machines = Effect.gen(function* () {
  const kernel = yield* Kernel
  const listed = yield* kernel
    .invokeEncoded('host.targets', {})
    .pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(MachineTargets)),
      inTime,
      Effect.map(Option.map(answer => answer.targets)),
      Effect.mapError(words),
      Effect.result,
    )
  if (listed._tag === 'Failure') return { facts: [], unknown: [{ source: 'machines', keys: 'machine:', reason: listed.failure }] } satisfies Reading
  if (Option.isNone(listed.success))
    return { facts: [], unknown: [{ source: 'machines', keys: 'machine:', reason: 'host.targets did not answer in time' }] } satisfies Reading
  const readings = yield* Effect.forEach(
    listed.success.value,
    target => {
      const key = target.id ?? target.host ?? 'local'
      if (target.connected === false) return Effect.succeed<Reading>({ facts: [InstallationFacts.offline(key, target.name)], unknown: [] })

      return read({
        // This machine through the status bar's reading: the full one lists every process, seconds on a busy machine.
        ...(target.id !== undefined
          ? { operation: 'host.metrics', input: { worker: target.id } }
          : target.host !== undefined
            ? { operation: 'host.metrics', input: { host: target.host } }
            : { operation: 'host.status', input: {}, take: 'first' as const }),
        schema: MachineReading,
        source: 'machines',
        keys: `machine:${key}`,
        facts: answer => [InstallationFacts.machine(key, target.name, answer)],
      }).pipe(
        Effect.map((reading): Reading => ({ ...reading, unknown: reading.unknown.map(entry => ({ ...entry, reason: `${target.name}: ${entry.reason}` })) })),
      )
    },
    { concurrency: 8 },
  )

  return merge(readings)
})

/**
 * The asks nobody started and the ones that wait for the owner, from one read: the list filters for both at once or for
 * neither, and each read walks every project's work files.
 */
const asks = read({
  operation: 'workstream.asks.list',
  input: { stage: ['queued', 'in-progress', 'built'] },
  schema: AskRows,
  source: 'asks',
  keys: 'ask:',
  facts: answer => InstallationFacts.asks(answer.rows),
})

const readInstallation = Effect.fn('catch-up installation read')(function* (thread: string | undefined) {
  const readings = yield* Effect.all(
    [
      read({ operation: 'landing.main', input: {}, schema: MainStatus, source: 'main', keys: 'main', facts: InstallationFacts.main }),
      read({ operation: 'landing.queue', input: {}, schema: LandingQueueRows, source: 'landing', keys: 'queue', facts: InstallationFacts.queue }),
      read({
        operation: 'landing.history',
        input: { limit: landingsRead },
        schema: LandingRows,
        source: 'landing',
        keys: 'landing:',
        facts: answer => InstallationFacts.landings(answer.rows),
      }),
      machines,
      read({
        operation: 'accounts.list',
        input: { enabled: true },
        schema: AccountRows,
        source: 'accounts',
        keys: 'account:',
        facts: InstallationFacts.accounts,
      }),
      ...(thread === undefined
        ? []
        : [
            read({
              operation: 'agent.children',
              input: { threadId: thread, live: true, limit: 500 },
              schema: AgentRows,
              source: 'agents',
              keys: 'agent:',
              facts: InstallationFacts.agents,
            }),
          ]),
      asks,
    ],
    { concurrency: 'unbounded' },
  )

  return merge(readings)
})

/** At most `linesPerSource` lines a source, then how many were left out. */
const listed = (facts: ReadonlyArray<Fact>) => {
  const sources = [...new Set(facts.map(fact => fact.source))]

  return sources.flatMap(source => {
    const lines = facts.filter(fact => fact.source === source)
    const rest = lines.length - linesPerSource

    return [...lines.slice(0, linesPerSource).map(fact => ({ source, text: fact.text })), ...(rest > 0 ? [{ source, text: `and ${String(rest)} more` }] : [])]
  })
}

/** One line per source and reason: the queue and its history often fail for the same one. */
const unanswered = (reading: Reading) => [
  ...new Map(reading.unknown.map(({ source, reason }) => [`${source} ${reason}`, { source, reason }] as const)).values(),
]

const stateOf = (check: { readonly last: LastCheck | undefined; readonly changes: number; readonly unknown: number }): InstallationCheck['state'] => {
  if (check.last === undefined) return 'first'
  if (check.changes > 0) return 'changed'

  return check.unknown > 0 ? 'incomplete' : 'unchanged'
}

/**
 * `catchUp.installation`: reads every source at once and compares with what this caller saw last. The last check lives in
 * memory, per participant and thread: after a restart the next check lists everything and says so.
 */
export const makeInstallationCheck = Effect.gen(function* () {
  const seen = yield* Ref.make<ReadonlyMap<string, LastCheck>>(new Map())

  return Effect.fn('catch-up installation')(function* (input: { readonly full?: boolean; readonly threadId?: string }) {
    const invocation = yield* CurrentInvocation
    const thread = input.threadId ?? invocation.scope.thread
    const caller = `${invocation.participant.id} ${thread ?? ''}`
    const reading = yield* readInstallation(thread)
    const at = yield* Clock.currentTimeMillis
    const last = (yield* Ref.get(seen)).get(caller)
    const silent = (fact: Fact) => reading.unknown.some(entry => fact.key.startsWith(entry.keys))
    // What did not answer keeps what the last check knew, so the next one still compares with it.
    const kept = (last?.facts ?? []).filter(fact => silent(fact) && !reading.facts.some(now => now.key === fact.key))
    yield* Ref.update(seen, before => {
      const next = new Map(before)
      next.delete(caller)
      next.set(caller, { at, facts: [...reading.facts, ...kept] })
      return new Map([...next].slice(-callersKept))
    })
    const changes = last === undefined ? [] : changesOf(last.facts, reading.facts, silent)

    return {
      state: stateOf({ last, changes: changes.length, unknown: reading.unknown.length }),
      since: last?.at ?? null,
      changes,
      unknown: unanswered(reading),
      now: last === undefined || input.full === true ? listed(reading.facts) : [],
    } satisfies InstallationCheck
  })
})
