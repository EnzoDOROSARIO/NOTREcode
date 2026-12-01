import { CallerGrant, CallerOwner, CallerSession, CurrentInvocation, Kernel } from '@maocode/kernel'
import { Effect, Schema } from 'effect'
import { ElsewhereCacheRow, type ElsewhereProbe, type ElsewhereProbes, type ElsewhereReport, RunState } from './contracts.ts'
import { type ElsewhereProbeBudgets, elsewhereShareProbe } from './elsewhere-probe.ts'

/**
 * One read of an operation another plugin serves, by id: a plugin this installation leaves off, a server that does
 * not serve it, or a read it refuses this caller all cost one failed lookup and answer `null`. A status screen is
 * never worth failing the command for.
 */
const read = <A>(id: string, input: Schema.Json, schema: Schema.Codec<A, Schema.Json, never, never>) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    return yield* kernel.invokeEncoded(id, input).pipe(
      Effect.flatMap(output => Schema.decodeUnknownEffect(schema)(output)),
      Effect.orElseSucceed(() => null),
    )
  })

/** The `web-app.servers` entry as `config.get` answers it: the value, or `null` when nothing sets the setting. */
const ServersSetting = Schema.Struct({
  settings: Schema.Array(Schema.Struct({ value: Schema.NullOr(Schema.Array(Schema.Struct({ name: Schema.String }))) })),
})

/** What `fleet.workers` answers, in the fields a status line reads. */
const Workers = Schema.Array(Schema.Struct({ id: Schema.String, slots: Schema.Int, outstanding: Schema.Int, draining: Schema.Boolean }))

/**
 * The servers this installation pairs, by name: the setting holds each address and token reference, and a status
 * screen is not a credential store.
 */
const servers = read('config.get', { key: 'web-app.servers' }, ServersSetting).pipe(
  Effect.map(answer => (answer === null ? null : answer.settings.flatMap(setting => setting.value ?? []))),
)

/** The enrolled machines, from `harness.peers`: an admin read, so a caller that is not the owner installation is `null`. */
const machines = read(
  'harness.peers',
  {},
  Schema.Array(Schema.Struct({ peerId: Schema.String, kind: Schema.Literals(['worker', 'server']), machineId: Schema.String })),
)

const workers = read('fleet.workers', {}, Workers)

/** The threads this installation already holds, as the federation cache answers them. Never a peer call. */
const cache = read('federation.remoteThreads.cached', {}, Schema.Array(ElsewhereCacheRow))

/**
 * Whether this caller may read this installation's own inventory and spend a credential it stores: the person at this
 * keyboard, or the owner's own credential as a server knows it. A transport caller that carries a grant or a live
 * session is a paired device, an agent or a guest; a participant acting for another installation, or on someone's
 * behalf, is a delegation. Neither borrows the owner's `harness.peers` answer or its paired-server token. What a caller
 * holds under its own grant — the shares the cache names, and a check signed as itself — is not the owner's to lend, so
 * that stays readable.
 */
const ownerCaller: Effect.Effect<boolean> = Effect.gen(function* () {
  if (yield* CallerOwner) return true
  if ((yield* CallerGrant) !== undefined) return false
  if ((yield* CallerSession) !== undefined) return false
  const { participant } = yield* CurrentInvocation
  if (participant.installation !== undefined || participant.onBehalfOf !== undefined) return false
  return participant.kind === 'human'
})

/** The place ids a check supplied by the composition answers for, merged over the ones this plugin can check itself. */
const supplied = (probes: ElsewhereProbes | undefined): Effect.Effect<Readonly<Record<string, ElsewhereProbe>>> =>
  probes === undefined ? Effect.succeed({}) : probes.read

/** A cached run's reported status as a run state, or `null` when it is not one this installation knows. */
const cachedState = (row: ElsewhereCacheRow): RunState | null => {
  const status = row.run?.status
  if (status === undefined) return null
  return Schema.is(RunState)(status) ? status : null
}

/**
 * The report rows a cache read yields, split by source: `shared` for a thread this installation holds a grant on, `team`
 * for a row a team feed listed. A thread appears once, under the source that named it.
 */
const cacheRows = (rows: ReadonlyArray<ElsewhereCacheRow>) => {
  const mapped = rows.map(row => ({
    team: row.team,
    thread: { owner: row.owner, threadId: row.resource, title: row.title, state: cachedState(row), updatedAt: row.fetchedAt },
  }))
  return {
    shared: mapped.flatMap(each => (each.team === null ? [each.thread] : [])),
    team: mapped.flatMap(each => (each.team === null ? [] : [each.thread])),
  }
}

export interface ElsewhereOptions {
  /**
   * A check the runtime supplies: it reads this installation's paired servers with their stored credentials. Absent, a
   * check covers only the shares this installation holds, and no stored bearer is spent.
   */
  readonly probes?: ElsewhereProbes | undefined
  /** The share check's budgets (4 at once, 2 s per peer, 5 s in all by default). */
  readonly budgets?: ElsewhereProbeBudgets | undefined
}

/**
 * The runs side of "what runs elsewhere", from sources kept apart on purpose:
 *
 * - this installation's own inventory — the servers it pairs (names only), the machines it may coordinate, the
 *   connected fleet workers — read by operation id, so a plugin this home leaves off costs one lookup;
 * - what it already holds from other installations, from the federation cache: a share it holds a grant on, split from
 *   a row a team feed listed. This is still local data and opens no socket;
 * - a check, only when the caller asks for one, and only for the owner: each held share is asked once through the signed
 *   peer route, and each paired server once with its own stored token.
 *
 * `null` is a source that answered nothing or was not checked — never "nothing runs there". A local read performs zero
 * networking, so a one-shot `mao status` still answers when nothing is reachable.
 */
const elsewhere = () =>
  Effect.gen(function* () {
    const owner = yield* ownerCaller
    // `harness.peers` is the owner's own inventory: a restricted caller reads `null` rather than an admin answer.
    const [paired, coordinated, connected, held] = yield* Effect.all([servers, owner ? machines : Effect.succeed(null), workers, cache], {
      concurrency: 'unbounded',
    })
    const rows = held === null ? null : cacheRows(held)
    return {
      servers: paired,
      machines: coordinated,
      workers: connected,
      shared: rows === null ? null : rows.shared,
      team: rows === null ? null : rows.team,
      runs: null,
      unreachable: [],
    } satisfies ElsewhereReport
  })

/**
 * `runs.elsewhere`: the local read above, plus — when the caller asks for a check and is the owner — one bounded ask per
 * held share and per paired server. The shares keep their cached rows; the ones that answered with an active run are the
 * report's `runs`, and `probes` carries what each place answered, so a refusal, a host that did not answer and a check
 * that stopped early are all readable as themselves.
 */
export const elsewhereChecked = (input: { readonly probe?: boolean | undefined }, options: ElsewhereOptions = {}) =>
  Effect.gen(function* () {
    const local = yield* elsewhere()
    const owner = yield* ownerCaller
    if (input.probe !== true || !owner) return local
    const [shares, extra] = yield* Effect.all([elsewhereShareProbe(options.budgets), supplied(options.probes)], { concurrency: 'unbounded' })
    const running = shares.running.map(row => ({
      owner: row.owner,
      threadId: row.threadId,
      title: row.title,
      state: 'running' as const,
      updatedAt: row.updatedAt,
    }))
    const probes = { ...extra, ...shares.probes } satisfies Readonly<Record<string, ElsewhereProbe>>
    return {
      ...local,
      // A check has run: `runs` names what it found running, which is an answer even when it found nothing.
      runs: running,
      probes,
    } satisfies ElsewhereReport
  })
