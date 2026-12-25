import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, Stream } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { LaunchPriority } from '../../src/index.ts'
import { nodeHost } from '../../src/node.ts'
import { niceOfShell } from './nice-of-shell.ts'

/** Stands for a server that runs lowered: prints its own niceness, then that of a command launched at the setting 10. */
const program = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const child = yield* spawner.spawn(yield* LaunchPriority.launchScript({ priority: 10, script: niceOfShell, options: { stdin: 'ignore', stdout: 'pipe' } }))
  const seen = yield* child.stdout.pipe(Stream.decodeText, Stream.mkString)
  yield* Console.log(`${String(yield* nodeHost.niceness(nodeHost.pid))} ${seen.trim()}`)
})

NodeRuntime.runMain(program.pipe(Effect.scoped, Effect.provide(NodeServices.layer)))
