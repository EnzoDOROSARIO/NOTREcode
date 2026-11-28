import { Effect, FileSystem, Option } from 'effect'

/** One engine's run: the columns the README's table is built from, and null where the engine has no such surface. */
export interface EngineResult {
  readonly engine: string
  readonly version: string
  readonly binaryBytes: number | null
  readonly launchMs: number | null
  readonly idleRssMb: number | null
  readonly pageRssMb: number | null
  readonly domBytes: number | null
  readonly ariaBytes: number | null
  readonly ariaNodes: number | null
  readonly consoleEntries: number | null
  readonly networkRequests: number | null
  readonly screenshotBytes: number | null
  readonly actMs: number | null
  readonly actTarget: string | null
  readonly blockedExternal: boolean | null
  readonly allowedDevServer: boolean | null
  readonly guard: string
  readonly leftoverPids: number
  readonly unsupported: ReadonlyArray<string>
  readonly note: string
}

/** A surface the engine does not answer: recorded in `unsupported` instead of failing the run. */
export const optional = <A, E, R>(unsupported: Array<string>, label: string, effect: Effect.Effect<A, E, R>): Effect.Effect<Option.Option<A>, never, R> =>
  effect.pipe(
    Effect.map(Option.some),
    Effect.catch(error =>
      Effect.sync(() => {
        unsupported.push(`${label}: ${String(error).split('\n')[0]?.slice(0, 160)}`)
        return Option.none<A>()
      }),
    ),
  )

/** Load and memory at the moment of the run: a latency number means nothing without them on a shared box. */
export const machineState = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const load = yield* fs.readFileString('/proc/loadavg').pipe(
    Effect.map(text => text.trim().split(' ').slice(0, 3).join(' ')),
    Effect.orElseSucceed(() => 'unknown'),
  )
  const memory = yield* fs.readFileString('/proc/meminfo').pipe(
    Effect.map(text => {
      const total = Number(/MemTotal:\s+(\d+)/u.exec(text)?.[1] ?? 0) / 1024 / 1024
      const available = Number(/MemAvailable:\s+(\d+)/u.exec(text)?.[1] ?? 0) / 1024 / 1024
      return `${total.toFixed(1)} GiB total, ${available.toFixed(1)} GiB available`
    }),
    Effect.orElseSucceed(() => 'unknown'),
  )
  return { load, memory }
})

export const round = (value: number) => Math.round(value * 10) / 10
