import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { PortablePlatform } from '@notrecode/host/portable-platform'
import { Console, Effect, Path, Stdio } from 'effect'
import { KnipGate } from './gate.ts'

/**
 * `node tooling/knip/main.ts [--write]` (`node --run lint:unused`, part of `pnpm run lint`): unused files, exports, types
 * and dependencies from knip (configured in knip.jsonc), each workspace's count per kind held to `caps.json`.
 */

const program = Effect.gen(function* () {
  const path = yield* Path.Path
  const args = yield* (yield* Stdio.Stdio).args
  const root = path.resolve(import.meta.dirname, '../..')
  const summary = yield* KnipGate.check({
    root,
    capsPath: path.join(import.meta.dirname, 'caps.json'),
    knip: path.join(root, 'node_modules/.bin/knip'),
    write: args.includes('--write'),
  }).pipe(
    Effect.tapError(error =>
      Effect.andThen(
        Effect.forEach(error.findings, line => Console.error(line)),
        Console.error(error.hint),
      ),
    ),
  )
  const lowerable = summary.lowerable === 0 ? '' : ` ${summary.lowerable} cap(s) can go down: run with --write.`
  return yield* Console.log(`knip: ${summary.total} unused files, exports, types and dependencies, all within caps.${lowerable}`)
})

NodeRuntime.runMain(program.pipe(Effect.provide(PortablePlatform.layer(NodeServices.layer))))
