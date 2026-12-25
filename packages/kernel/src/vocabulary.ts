import type { Channel, ParticipantKind, ScopeLevel, ScopeModel } from './invocation.ts'

/**
 * notrecode's core vocabulary: scope level names in authority order and the participant kinds its plugins use. This is
 * data the runtime registers with `makeKernel({ scopes })`; the dispatcher only sees ranks and opaque kinds. A kernel
 * built without a scope model falls back to it, so a standalone kernel (tests, a peer node) ranks scopes the same way.
 */
export const scopeLevels = ['installation', 'org', 'user', 'project', 'thread'] as const satisfies ReadonlyArray<ScopeLevel>
export type CoreScopeLevel = (typeof scopeLevels)[number]

/** `force` is an installation/org policy, not a per-project convenience. */
export const coreScopeModel: ScopeModel = { levels: scopeLevels, forceFloor: 'org' }

export const participantKinds = ['human', 'agent', 'bot', 'service', 'webhook', 'mcp', 'automation', 'worker'] as const satisfies ReadonlyArray<ParticipantKind>
export type CoreParticipantKind = (typeof participantKinds)[number]

/**
 * The surfaces a call can arrive on, as a transport's client kind names them: what a run records as where its stop came
 * from (`stoppedBy.via`), so a reader on a page is never told it stopped something a terminal did.
 * `automation` is a page a program drives: a person's sign-in, and nobody in front of it.
 */
export const channels = ['cli', 'web', 'automation', 'tui', 'mcp', 'worker', 'sdk', 'other'] as const satisfies ReadonlyArray<Channel>
export type CoreChannel = (typeof channels)[number]

declare module './invocation.ts' {
  interface ScopeLevelRegistry {
    installation: true
    org: true
    user: true
    project: true
    thread: true
  }
  interface ParticipantKindRegistry {
    human: true
    agent: true
    bot: true
    service: true
    webhook: true
    mcp: true
    automation: true
    worker: true
  }
  interface ChannelRegistry {
    cli: true
    web: true
    automation: true
    tui: true
    mcp: true
    worker: true
    sdk: true
    other: true
  }
}
