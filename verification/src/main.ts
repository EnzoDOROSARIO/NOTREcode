import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, Path, Stdio } from 'effect'
import { checks } from './checks/index.ts'
import { Periodic } from './periodic.ts'

/**
 * `pnpm run verify:periodic`: the checks that cannot be part of `pnpm test` — a real provider, a real CLI, a real host, a
 * packaged bundle, another process. Each check declares what it requires; a missing requirement is a *skip with the
 * reason*, recorded in `verification/results/<date>.json` and the markdown summary beside it, never a failure.
 *
 * `--dry` lists the checks and the reasons they would skip, without running anything and without writing results. A run
 * needs `--only` or `--all`: without either it lists the checks with their spend class and exits 2.
 */
const program = Effect.gen(function* () {
  const path = yield* Path.Path
  const stdio = yield* Stdio.Stdio
  // `verification/src/main.ts` → `verification/src` → `verification` → the repository root.
  const repoRoot = path.dirname(path.dirname(path.dirname(yield* path.fromFileUrl(new URL(import.meta.url)))))
  return yield* Periodic.run({ args: yield* stdio.args, checks, repoRoot })
}).pipe(
  Effect.tapError(error => (error._tag === 'UsageError' || error._tag === 'UnfilteredRun' ? Console.error(`${error.message}\n\n${error.hint}`) : Effect.void)),
)

program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
