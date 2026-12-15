/**
 * A real MCP stdio server over a real kernel, for `obvious.test.ts`: the `obvious` plugin's failing, denied and
 * malformed calls go through the same `notre mcp serve` code path (`layerStdio`) as the CLI's, so the text an agent reads
 * is the text the tests assert. Run with `node obvious-server.ts`.
 */
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Effect, Layer } from 'effect'
import { layerStdio, mcpPlugin } from '../../src/index.ts'
import { services } from '../harness.ts'
import { obviousPlugin } from './obvious.ts'

const local = { id: 'alice', kind: 'human' as const }

const program = Effect.gen(function* () {
  const kernel = yield* makeKernel([mcpPlugin(), obviousPlugin])
  return yield* Layer.launch(layerStdio({ kernel, onBehalfOf: local }))
})

NodeRuntime.runMain(program.pipe(Effect.scoped, Effect.provide(services())))
