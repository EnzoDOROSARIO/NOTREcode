/**
 * The disk walk in a process of its own (`walk-child.ts`): reads the request as JSON on stdin, prints the answer as JSON
 * lines. Reading a folder synchronously is several times faster and holds the thread, which here nobody else needs.
 *
 *   node walk-main.ts            (a source checkout)
 *   notre __disk-walk            (a shipped bundle, re-entering itself)
 */
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, Schema, Stdio, Stream } from 'effect'
import { readFolderSync } from './folder-sync.ts'
import { WalkLine, WalkRequest, walkLines } from './walk-lines.ts'
import { walkRoots } from './walk.ts'

const encodeLine = Schema.encodeEffect(Schema.fromJsonString(WalkLine))

const program = Effect.gen(function* () {
  const input = yield* (yield* Stdio.Stdio).stdin.pipe(Stream.decodeText(), Stream.mkString)
  const request = yield* Schema.decodeEffect(Schema.fromJsonString(WalkRequest))(input)
  const walk = yield* walkRoots({ ...request, readFolder: readFolderSync })
  yield* Effect.forEach(walkLines(walk), line => Effect.flatMap(encodeLine(line), Console.log), { discard: true })
})

/** Runs this child in the process it is the entry of. Exported, so a bundle re-enters it as `notre __disk-walk`. */
export const runDiskWalk = () => NodeRuntime.runMain(program.pipe(Effect.provide(NodeServices.layer)))

// A source checkout runs this file (`walk-child.ts`); a bundle loads it as an entry and calls `runDiskWalk` itself.
if (globalThis.process?.argv[1]?.endsWith('walk-main.ts') === true) runDiskWalk()
