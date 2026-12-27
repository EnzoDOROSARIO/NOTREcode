import { HostStatusReading } from '@notrecode/host-monitor/contracts'
import { WallClock } from '@notrecode/runtime-contracts/wall-clock'
import { Effect, FileSystem, Option, Schema } from 'effect'
import type { HostAnswer } from './contracts.ts'
import { makeStagedFile } from './staged-file.ts'

/**
 * The last CPU, memory, load and disk each machine answered, so one that is away still shows what it had and when. Taken
 * from what people's pages read anyway and from a low clock, and kept in `<stateDirectory>/fleet/host-readings.json`.
 */

const LastReading = Schema.Struct({ at: Schema.Number, status: HostStatusReading })
type LastReading = typeof LastReading.Type

const ReadingsFile = Schema.fromJsonString(
  Schema.Struct({ version: Schema.Literal(1), hosts: Schema.Array(Schema.Struct({ id: Schema.String, last: LastReading })) }),
)
const encodeReadingsFile = Schema.encodeSync(ReadingsFile)
const decodeReadingsFile = Schema.decodeUnknownOption(ReadingsFile)

const statusOf = (answer: HostAnswer): HostStatusReading | undefined => {
  if (answer._tag === 'Status') return answer.status
  if (answer._tag !== 'Metrics') return undefined
  const { host, cpuPercent, load, memory, disk, unavailable } = answer.metrics
  return { host, cpuPercent, load, memory, disk, unavailable }
}

const make = Effect.fn('fleet host readings load')(function* (options: { readonly file: string | undefined }) {
  const { file } = options
  const fs = yield* FileSystem.FileSystem
  const last = new Map<string, LastReading>()
  if (file !== undefined) {
    const kept = Option.flatMap(yield* fs.readFileString(file).pipe(Effect.option), decodeReadingsFile)
    if (Option.isSome(kept)) for (const host of kept.value.hosts) last.set(host.id, host.last)
  }
  const write = file === undefined ? undefined : yield* makeStagedFile({ file })
  let changed = false

  return {
    /** Keeps what a machine just answered. In memory only: a page reads every few seconds, and `save` writes at its own pace. */
    note: (id: string, answer: HostAnswer) => {
      const status = statusOf(answer)
      if (status === undefined) return
      last.set(id, { at: WallClock.currentTimeMillis(), status })
      changed = true
    },
    of: (id: string): LastReading | undefined => last.get(id),
    forget: (id: string) => {
      changed = last.delete(id) || changed
    },
    save: Effect.suspend(() => {
      if (write === undefined || !changed) return Effect.void
      changed = false
      return write(encodeReadingsFile({ version: 1, hosts: [...last].map(([id, each]) => ({ id, last: each })) })).pipe(
        Effect.catch(error => Effect.logWarning(`fleet: could not write the machines' last readings to ${file} (${error.reason._tag})`)),
      )
    }),
  }
})

export const HostReadings = { make }
