import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, FileSystem, Path, Schema } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/**
 * `pnpm run lint:repo-rules`: every notrecode repo rule reports on its `fixtures/bad/<rule>.ts` and stays quiet on
 * `fixtures/good/*`, so a rule that can no longer fail is caught. A `browser-` prefix puts a fixture in browser scope.
 */

class FixtureMismatch extends Schema.TaggedError<FixtureMismatch>()('FixtureMismatch', { message: Schema.String, hint: Schema.String }) {}

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const root = path.join('tooling', 'antislop', 'notrecode')
  const lines = yield* spawner.lines(
    ChildProcess.make('pnpm', ['exec', 'oxlint', '-c', path.join(root, 'oxlint.fixtures.json'), '--format', 'unix', path.join(root, 'fixtures')], {
      stdin: 'ignore',
    }),
  )
  const reported = new Map<string, Set<string>>()
  for (const line of lines) {
    const match = /^(.+?):\d+:\d+: .*\[\w+\/notrecode\(([a-z-]+)\)\]$/.exec(line)
    if (match === null) continue
    const file = path.basename(match[1] ?? '')
    const dir = path.basename(path.dirname(match[1] ?? ''))
    const key = `${dir}/${file}`
    reported.set(key, (reported.get(key) ?? new Set()).add(match[2] ?? ''))
  }
  const bad = yield* fs.readDirectory(path.join(root, 'fixtures', 'bad'))
  const good = yield* fs.readDirectory(path.join(root, 'fixtures', 'good'))
  const failures = [
    ...bad.flatMap(file => {
      const rule = file.replace(/^browser-/, '').replace(/\.ts$/, '')
      return reported.get(`bad/${file}`)?.has(rule) === true ? [] : [`bad/${file} did not report ${rule}`]
    }),
    ...good.flatMap(file => {
      const found = [...(reported.get(`good/${file}`) ?? [])]
      return found.length === 0 ? [] : [`good/${file} reported ${found.join(', ')}`]
    }),
  ]
  if (failures.length > 0)
    return yield* new FixtureMismatch({ message: failures.join('\n'), hint: 'fix the rule in tooling/antislop/notrecode/index.mjs or the fixture, with the reason in the change' })
  yield* Console.log(`notrecode repo rules: ${bad.length} bad fixtures report their rule, ${good.length} good fixtures are clean`)
})

program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
