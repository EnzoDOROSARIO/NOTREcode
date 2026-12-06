#!/usr/bin/env node
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, Path, Runtime, Schema } from 'effect'
import { CaptureFreshness } from './freshness.ts'

/**
 * `node --run captures:check`: the committed scene and panel captures whose view's UI changed since they were taken, each
 * with the command that retakes it. The capture runners write the stamps; nothing here writes.
 */

class CapturesStale extends Schema.TaggedError<CapturesStale>()('CapturesStale', { message: Schema.String }) {
  override readonly [Runtime.errorExitCode] = 1
  override readonly [Runtime.errorReported] = false
}

const program = Effect.gen(function* () {
  const path = yield* Path.Path
  const root = path.resolve(import.meta.dirname, '../..')
  const stale = yield* CaptureFreshness.stale(root)
  if (stale.length === 0) return yield* Console.log('captures: every committed capture shows its current UI')
  for (const group of stale) yield* Console.error(`✗ ${group.key}: its UI changed since its ${group.captures.length} capture(s)`)
  const commands = [...new Set(stale.map(group => group.refresh))]
  yield* Console.error(`\nRetake them, then commit the pictures with ${CaptureFreshness.stampsDir}/:\n${commands.map(command => `  ${command}`).join('\n')}`)
  return yield* new CapturesStale({ message: `${stale.length} capture group(s) are older than their UI` })
})

NodeRuntime.runMain(program.pipe(Effect.provide(NodeServices.layer)))
