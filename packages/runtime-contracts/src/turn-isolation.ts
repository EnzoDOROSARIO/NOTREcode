import { Schema } from 'effect'

/**
 * A turn that must not see the installation around it, asked for with `agent.run { isolation }`: a comparison's
 * contestant or judge. `workspace` works in the thread's directory only, `no-tools` answers from its prompt alone. Either
 * way the CLI gets no MCP gateway, no added project, no goals and no session of an earlier turn, asks nobody, and starts
 * without the skills, plugins, hooks and instructions of its profile, through its own switches.
 */
export const TurnIsolation = Schema.Literals(['workspace', 'no-tools'])
export type TurnIsolation = typeof TurnIsolation.Type

/**
 * What `agent` still reads from its profile under isolation, in words a result shows; undefined when nothing is left.
 * Measured on the real CLIs against a local endpoint that records the request (2026-12-23: claude, codex 0.179.0,
 * opencode).
 */
export const keptUnderIsolation = (agent: string): string | undefined => (agent === 'codex' ? 'the AGENTS.md of the Codex profile' : undefined)
