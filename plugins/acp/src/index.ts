import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { Deferred, Effect, Path, Stdio } from 'effect'
import { makeAgentHandlers } from './agent.ts'
import { makePeer, type AcpPeer } from './json-rpc.ts'

export interface AcpServeOptions {
  readonly kernel: KernelShape
  /** Absolute; a session's `cwd` must equal it or sit inside it. */
  readonly project: string
  /** Forwarded to `agent.run` for every prompt. */
  readonly agent?: string
  /** Forwarded to `agent.run` for every prompt. */
  readonly model?: string
}

/**
 * Serves an ACP v1 agent on the process stdio until stdin ends: the editor (Zed, Cursor, Goose, …) spawns
 * `notre acp` and talks NDJSON JSON-RPC 2.0. Diagnostics go to stderr; stdout carries only JSON-RPC lines.
 */
export const serveStdio = (options: AcpServeOptions): Effect.Effect<void, never, Stdio.Stdio | Path.Path> =>
  Effect.gen(function* () {
    const stdio = yield* Stdio.Stdio
    const path = yield* Path.Path
    // The handlers are built before the peer because the peer needs them, and the prompt handler needs the peer back.
    const ready = yield* Deferred.make<AcpPeer>()
    const peer = yield* makePeer({
      input: stdio.stdin,
      output: stdio.stdout(),
      ...makeAgentHandlers({ kernel: options.kernel, project: options.project, agent: options.agent, model: options.model, peer: Deferred.await(ready), path }),
    })
    yield* Deferred.succeed(ready, peer)
    yield* peer.done
  }).pipe(Effect.scoped)
