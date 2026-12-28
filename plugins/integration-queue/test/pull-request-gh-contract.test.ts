import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { captureProcess } from '@notrecode/kernel/bounded-output'
import { Effect } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { readPullRequest } from '../src/pull-request-check.ts'

/**
 * One read-only contract read of the real `gh pr view --json` against a merged pull request of a public repository
 * (`cli/cli#1`), skipped by name where `gh` has no login. Never writes anything to GitHub.
 */

const login = await Effect.runPromise(
  captureProcess({
    command: 'gh',
    args: ['auth', 'status'],
    timeout: '10 seconds',
    maxBytes: 16 * 1024,
  }).pipe(
    Effect.map(ran => ran.exitCode === 0),
    Effect.orElseSucceed(() => false),
    Effect.provide(NodeServices.layer),
  ),
)

const skip = login ? undefined : 'gh has no login here (gh auth status exited non-zero)'

describe('the real gh pull request reader', () => {
  it.live.skipIf(skip !== undefined)('reads a merged public pull request of cli/cli', () =>
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const answer = yield* readPullRequest({ spawner, repository: { host: 'github.com', owner: 'cli', name: 'cli' }, number: 1 })
      assert.isTrue(answer.ok, answer.reason ?? 'gh pr view answered')
      if (!answer.ok || answer.pr === undefined) return assert.fail(answer.reason ?? 'no pull request')
      assert.strictEqual(answer.pr.number, 1)
      assert.strictEqual(answer.pr.state.toUpperCase(), 'MERGED')
      assert.isFalse(answer.pr.isDraft)
      assert.match(answer.pr.headRefOid, /^[0-9a-f]{40}$/u)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
