import { Kernel, makeKernel, type Participant } from '@maocode/kernel'
import { Effect } from 'effect'
import { type AgentRunOptions, startAgentRun } from './agent-run.ts'
import { presencePlugin, redactionPlugin, threadsPlugin } from './plugins.ts'
import { makePresenceActor } from './presence.ts'
import { serve } from './server.ts'
import { makeThreadStore } from './thread-store.ts'

/** One installation: store, presence actor, kernel with the threads/redaction/presence plugins, the server, and optional agent runs. */
export const startInstallation = Effect.fn('installation start')(function* (options: {
  readonly participants: ReadonlyMap<string, Participant>
  readonly agentRuns?: ReadonlyArray<AgentRunOptions>
}) {
  const store = yield* makeThreadStore
  const presence = yield* makePresenceActor
  const kernel = yield* makeKernel([threadsPlugin(store), redactionPlugin, presencePlugin(presence)])
  const server = yield* serve({ participants: options.participants, presence }).pipe(Effect.provideService(Kernel, kernel))
  yield* Effect.forEach(options.agentRuns ?? [], run => startAgentRun(run), { discard: true }).pipe(Effect.provideService(Kernel, kernel))
  return { ...server, kernel }
})
