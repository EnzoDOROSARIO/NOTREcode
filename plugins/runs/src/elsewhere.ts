import { Kernel } from '@maocode/kernel'
import { Effect, Schema } from 'effect'
import type { ElsewhereReport } from './contracts.ts'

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

/**
 * The runs side of "what runs elsewhere": one read per source, all from this installation's own data — no server, no
 * peer, no DNS lookup, so a one-shot `mao status` still answers when nothing is reachable. A source no plugin here
 * serves is `null`, which the reader takes as "not checked" rather than "nothing runs".
 *
 * The two caches (federation's shared threads, the team feed) and the peer probe are not served yet, so they stay
 * `null` until the plugins holding them land: an unprobed report is only honest if it says so.
 */
export const elsewhere: Effect.Effect<ElsewhereReport, never, Kernel> = Effect.gen(function* () {
  const [paired, coordinated, connected] = yield* Effect.all([servers, machines, workers], { concurrency: 'unbounded' })
  return { servers: paired, machines: coordinated, workers: connected, shared: null, team: null, runs: null, unreachable: [] }
})
