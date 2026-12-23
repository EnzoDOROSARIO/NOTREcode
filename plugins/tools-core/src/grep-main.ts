/**
 * One `fs.grep` search in a process the server can kill (`grep-child.ts`): reads the request as JSON on stdin, prints the
 * answer as JSON.
 *
 *   node grep-main.ts            (a source checkout)
 *   notre __grep                 (a shipped bundle, re-entering itself)
 */
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, Schema, Stdio, Stream } from 'effect'
import { GrepAnswer, GrepRequest, GrepSearch } from './grep-search.ts'

const program = Effect.gen(function* () {
  const input = yield* (yield* Stdio.Stdio).stdin.pipe(Stream.decodeText(), Stream.mkString)
  const request = yield* Schema.decodeEffect(Schema.fromJsonString(GrepRequest))(input)
  const answer = yield* GrepSearch.run(request)
  yield* Console.log(yield* Schema.encodeEffect(Schema.fromJsonString(GrepAnswer))(answer))
})

/** Runs this child in the process it is the entry of. Exported, so a bundle re-enters it as `notre __grep`. */
export const runGrep = () => NodeRuntime.runMain(program.pipe(Effect.provide(NodeServices.layer)))

// A source checkout runs this file (`grep-child.ts`); a bundle loads it as an entry and calls `runGrep` itself.
if (globalThis.process?.argv[1]?.endsWith('grep-main.ts') === true) runGrep()
