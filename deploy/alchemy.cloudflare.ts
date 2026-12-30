import * as Cloudflare from '@alchemy.run/cloudflare'
import * as Alchemy from 'alchemy'
import { Config, Effect } from 'effect'
import { keepSideEffects } from './src/bundle.ts'
import { StateStore } from '@notrecode/work-service/state-store'

/**
 * Cloudflare profile: one async Worker routes every installation to its own `ThreadsObject` Durable Object, which hosts
 * the NOTREcode kernel with the threads plugin on the object's SQLite database and serves the transport over Fetch.
 *
 * `main` is a plain module (no Alchemy imports at runtime), so the same file is bundled by `src/build-worker.ts` for the
 * local workerd test. `build.input.treeshake` mirrors that build: without it the transport barrel keeps `node:http`.
 *
 * Deploy records live in NOTREcode's own store, `notrecode-state` (made once with `node --run state -- bootstrap
 * notrecode-state` in `apps/work-service`), never in the account's default one. Nothing here runs against a real account
 * without credentials. See README.md for the exact commands.
 */
const ThreadsWorker = Cloudflare.Worker('NotrecodeThreads', {
  main: './src/worker.ts',
  compatibility: { date: '2026-11-01' },
  build: { input: { treeshake: { moduleSideEffects: keepSideEffects } } },
  env: {
    THREADS: Cloudflare.DurableObject('ThreadsObject'),
    // One relay room per rendezvous id: phones reach installations behind NAT through it, end-to-end encrypted.
    RELAY: Cloudflare.DurableObject('RelayRoom'),
    // Counted per caller's address before a relay room is reached. Ids are per account, so this one differs from the work
    // service's (2711).
    ROOM_THROTTLE: Cloudflare.RateLimit('NotrecodeRoomThrottle', { namespaceId: 2712, simple: { limit: 20, period: 60 } }),
    // Resolved at deploy time from the environment and bound as a `secret_text`: never in state, never in the repo.
    NOTRECODE_TOKEN: Config.Redacted('NOTRECODE_TOKEN'),
    NOTRECODE_PARTICIPANT: Config.String('NOTRECODE_PARTICIPANT').pipe(Config.withDefault('cloudflare-worker')),
    // Pairing by code through this Worker's own relay room: off unless `on`, and then offers name NOTRECODE_RELAY_URL
    // (`wss://<this worker's host>`), read from the environment so no address lives in the repository.
    NOTRECODE_PAIRING: Config.String('NOTRECODE_PAIRING').pipe(Config.withDefault('off')),
    NOTRECODE_RELAY_URL: Config.String('NOTRECODE_RELAY_URL').pipe(Config.withDefault('')),
  },
})

export default Alchemy.Stack(
  'notrecode-cloudflare',
  { providers: Cloudflare.providers(), state: Cloudflare.state({ workerName: StateStore.workerName }) },
  Effect.gen(function* () {
    const worker = yield* ThreadsWorker

    return { url: worker.url }
  }),
)
