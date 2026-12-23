import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { evalsAsk } from '@notrecode/evals/contracts'
import { Effect } from 'effect'
import { accountInstallation, accountView, profileAndRuns } from './account-installation.ts'

describe('a judge on a subscription account', () => {
  it.effect('is one agent turn without tools on that account, in an empty folder that is gone afterwards', () =>
    Effect.gen(function* () {
      const at = yield* profileAndRuns
      const { kernel, asked, purged } = yield* accountInstallation({
        accounts: [accountView('work', { kind: 'claude', profileDir: at.profile })],
        evals: { scratchRoot: at.runs, accounts: ['work'] },
        act: ({ folder }) =>
          Effect.gen(function* () {
            assert.deepStrictEqual(yield* at.fs.readDirectory(folder), [])
            assert.deepStrictEqual(yield* at.loginsUnderRuns, [])

            return '{"winner": "1", "reason": "tests pass"}'
          }).pipe(Effect.orDie),
      })
      const answer = yield* kernel.invoke(evalsAsk, {
        judge: { model: 'opus', account: 'work' },
        system: 'Judge it.',
        content: 'Task and two submissions.',
      })
      assert.strictEqual(answer.text, '{"winner": "1", "reason": "tests pass"}')
      assert.strictEqual(answer.costMicros, 0)
      assert.strictEqual(asked.length, 1)
      assert.deepInclude(asked[0]?.input, {
        agent: 'claude-code',
        route: { model: 'claude-code/opus', account: 'work', effort: null },
        isolation: 'no-tools',
        message: { parts: [{ _tag: 'Text', text: 'Judge it.\n\nTask and two submissions.' }] },
      })
      assert.deepStrictEqual(yield* at.left, [])
      assert.strictEqual(purged.length, 1)
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('refuses an opencode account, which cannot judge', () =>
    Effect.gen(function* () {
      const at = yield* profileAndRuns
      const { kernel } = yield* accountInstallation({
        accounts: [accountView('go', { kind: 'opencode' })],
        evals: { scratchRoot: at.runs, accounts: ['go'] },
      })
      const refused = yield* kernel.invoke(evalsAsk, { judge: { model: 'm', account: 'go' }, system: 's', content: 'c' }).pipe(Effect.flip)
      assert.include(JSON.stringify(refused), 'a judge runs on a claude or codex one')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
