import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, Option, Path, Stdio } from 'effect'
import { Gates } from '../land/gates.ts'
import { budgetFiles, increasesOf, resolveBase } from './ratchet.ts'

const program = Effect.gen(function* () {
  const [baseArg, tip] = yield* (yield* Stdio.Stdio).args
  const sha = /^[0-9a-f]{40}$/u
  if (tip === undefined || !sha.test(tip)) {
    return yield* Effect.fail(new Error('Usage: node tooling/caps-ratchet/main.ts <base-commit-sha-or-empty> <tip-commit-sha>'))
  }
  const cwd = (yield* Path.Path).resolve('.')
  const git = (args: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const result = yield* Gates.runCommand({ command: 'git', args, cwd, timeout: '30 seconds' })
      if (result.code === 0 && !result.timedOut) return result.stdout
      return yield* Effect.fail(
        new Error(`Cannot inspect the budget history with git ${args.join(' ')}. Fetch the full base and tip history. ${result.stderr.trim()}`),
      )
    })

  // An empty base (a workflow_dispatch, a schedule) compares against the parent of the tip: never "nothing to compare".
  const named = baseArg !== undefined && /^[0-9a-f]{40}$/u.test(baseArg)
  const parentOfTip = named
    ? undefined
    : yield* git(['rev-parse', `${tip}^1`]).pipe(
        Effect.map(output => output.trim()),
        Effect.option,
        Effect.map(Option.getOrUndefined),
      )
  const base = yield* Effect.try({
    try: () => resolveBase({ base: baseArg, tip, parentOfTip }),
    catch: error => new Error(error instanceof Error ? error.message : String(error)),
  })
  if (!named) yield* Console.log(`No base in the event: comparing against ${base}, the parent of ${tip}`)

  const failures: Array<string> = []
  const history = (yield* git(['rev-list', '--reverse', '--parents', `${base}..${tip}`])).trim()
  for (const row of history.split('\n').filter(Boolean)) {
    const [commit = '', parent] = row.split(' ')
    if (parent === undefined) return yield* Effect.fail(new Error(`Missing the parent of ${commit}; fetch the full base and tip history.`))
    const changed = (yield* git(['diff', '--no-renames', '--name-only', parent, commit, '--', ...budgetFiles])).trim().split('\n').filter(Boolean)
    const increases: Array<string> = []
    for (const file of changed) {
      const before = yield* git(['show', `${parent}:${file}`])
      const after = yield* git(['show', `${commit}:${file}`])
      increases.push(...(yield* Effect.try(() => increasesOf({ file, before, after }))))
    }
    if (increases.length === 0) continue
    const trailer = yield* git(['show', '-s', '--format=%(trailers:key=Budget-Raise,valueonly,unfold)', commit])
    if (trailer.trim() === '') failures.push(`${commit.slice(0, 12)}: ${increases.join('; ')}`)
  }
  if (failures.length > 0) {
    return yield* Effect.fail(new Error(`${failures.join('\n')}\nLower the budgets or add a non-empty Budget-Raise: <reason> trailer to each raising commit.`))
  }
  yield* Console.log('Budget ratchet: no unjustified increases.')
})

NodeRuntime.runMain(
  program.pipe(
    Effect.tapError(error => Console.error(error.message)),
    Effect.provide(NodeServices.layer),
  ),
  {
    disableErrorReporting: true,
  },
)
