import { Effect } from 'effect'
import { inject } from 'vitest'
import { type BuiltFile, buildWeb } from '../src/build.ts'
import type { ProductionBuildMessage } from './production-build-global.ts'

/**
 * How long a test waits for this run's one production build: 120 s bounds a hang, not the build. Measured on build-box:
 * 27.8 s alone at load 27 and 30.1 s under the four-worker shard that refused `l-r107-dd1` on 2026-12-08 18:56, then
 * 47.8 s alone at load 14 on 2026-12-12. A 30 s bound reddened whichever file asked first (`bundle-budget` on
 * 2026-12-08, `scenes-production` 12 times since 2026-12-07) on a timeout, never on an assertion: every gate builds the
 * tree cold, with no `node_modules` and no Vite cache from an earlier run.
 */
export const buildTimeout = 120_000

/** Asks the main process for the run's build and waits for its answer; a peer's question on the channel is not one. */
const askMainProcess = (name: string) =>
  new Promise<ReadonlyArray<BuiltFile>>((resolve, reject) => {
    const channel = new BroadcastChannel(name)
    channel.onmessage = (event: MessageEvent<ProductionBuildMessage>) => {
      if (event.data._tag === 'Wanted') return
      channel.close()
      if (event.data._tag === 'Built') resolve(event.data.files)
      else reject(new Error(event.data.message))
    }
    channel.postMessage({ _tag: 'Wanted' } satisfies ProductionBuildMessage)
  })

/**
 * One in-memory production build of the web UI per run, which five files read (bundle budget, boot preload, production
 * scenes, stylesheet name, styles). They ran eight builds of their own, 6–14 s apiece on a loaded Mac, and under the
 * six-worker unit run they starved each other past their 30 s timeouts (main 72401703). The unit project's global setup
 * (`production-build-global.ts`) builds once for every worker; a project without it builds once per worker. The build
 * runs outside the calling test's fiber: a test that times out does not interrupt the build the next file waits on.
 */
let pending: Promise<ReadonlyArray<BuiltFile>> | undefined

export const productionBuild = Effect.promise(() => {
  if (pending !== undefined) return pending
  const channel = inject('productionBuildChannel')
  pending = channel === undefined ? Effect.runPromise(buildWeb({ write: false })) : askMainProcess(channel)
  return pending
})
