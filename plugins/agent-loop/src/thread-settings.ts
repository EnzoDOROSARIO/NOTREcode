import { resolveSetting } from '@maocode/runtime/config-resolve'
import { Effect, Option, Schema } from 'effect'
import { CompactionSettings, DeferredMode } from './contracts.ts'
import type { ResolvedAgent, ResolvedCompaction, Settings } from './settings.ts'

/**
 * The agent-loop settings a thread may override (`mao config set agent-loop.<field> <value> --thread <id>`), read per
 * turn through `config.resolve`. Only the thread's own value counts: the plugin's generation already holds the project
 * and installation values, and a kernel without `config.resolve` keeps them.
 */
const fields = ['defaultAgent', 'defaultModel', 'deferred', 'compaction'] as const

export interface ThreadOverrides {
  readonly agent: Option.Option<string>
  readonly model: Option.Option<string>
  readonly deferred: Option.Option<DeferredMode>
  readonly compaction: Option.Option<CompactionSettings>
}

const overridesOf = (threadId: string) =>
  Effect.all(
    {
      agent: resolveSetting({ key: 'agent-loop.defaultAgent', threadId, schema: Schema.String, threadOnly: true }),
      model: resolveSetting({ key: 'agent-loop.defaultModel', threadId, schema: Schema.String, threadOnly: true }),
      deferred: resolveSetting({ key: 'agent-loop.deferred', threadId, schema: DeferredMode, threadOnly: true }),
      compaction: resolveSetting({ key: 'agent-loop.compaction', threadId, schema: CompactionSettings, threadOnly: true }),
    },
    { concurrency: 'unbounded' },
  ).pipe(Effect.withSpan('agent thread settings', { attributes: { threadId } }))

/** The agent as this thread runs it: its deferred-tools mode replaced when the thread sets one. */
const agentFor = (agent: ResolvedAgent, overrides: ThreadOverrides): ResolvedAgent =>
  Option.match(overrides.deferred, { onNone: () => agent, onSome: mode => ({ ...agent, deferral: { ...agent.deferral, mode } }) })

/** A thread's `compaction` replaces the plugin's whole (like a project's built-in config does). */
const compactionFor = (settings: Settings, overrides: ThreadOverrides): ResolvedCompaction =>
  Option.match(overrides.compaction, { onNone: () => settings.compaction, onSome: settings.compactionOf })

export class ThreadSettings {
  /** Top-level agent-loop fields a thread may set: the built-in entry's `threadSettings`. */
  static readonly fields = fields
  static readonly overrides = overridesOf
  static readonly agentFor = agentFor
  static readonly compactionFor = compactionFor
}
