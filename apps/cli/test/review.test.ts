import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { recordOutput, runCliIn, scratch } from './harness.ts'

/**
 * Write a file and stop: the gate holds the turn. Every `mao` command is its own process and reads the script from its
 * start, so the turn `review changes` resumes in that process replays the same two calls (the rewrite is refused for
 * lack of a read receipt) and stops again: the second round.
 */
const modelScript = JSON.stringify([
  { toolCalls: [{ name: 'fs_write', params: { path: 'greeting.txt', content: 'hello\nworld\n' } }] },
  { text: ['Added greeting.txt.'] },
])

describe('mao review / mao envelopes', () => {
  it.live(
    'a gated turn waits for review; comment, request changes, accept; approve an envelope and revoke it',
    () =>
      Effect.gen(function* () {
        const dir = yield* scratch
        yield* dir.writeFile(`${dir.root}/script.json`, modelScript)
        yield* dir.writeFile(
          `${dir.home}/config.json`,
          JSON.stringify({ approvals: { mode: 'auto-edit' }, plugins: { builtin: { reviews: { config: { mode: 'human' } } } } }),
        )
        const env = { MAOCODE_SCRIPTED_MODEL: `${dir.root}/script.json` }
        const transcript: Array<string> = []
        const mao = (...args: ReadonlyArray<string>) =>
          Effect.tap(runCliIn({ home: dir.home, project: dir.project, args, env }), result =>
            Effect.sync(() =>
              transcript.push(
                `$ mao ${args.map(arg => (/\s/.test(arg) ? `'${arg}'` : arg)).join(' ')}\n${result.output}${result.failure === undefined ? '' : `error: ${result.failure.message}\nhint: ${result.failure.hint}\n`}`,
              ),
            ),
          )

        const turn = yield* mao('-p', 'add a greeting file', '--output-format', 'json')
        assert.include(turn.stdout, 'error_waiting_review', 'the headless result says the run waits for review')

        const pending = yield* mao('review', 'list')
        assert.isTrue(pending.success, pending.output)
        const reviewId = /^(\S+-r1)\tpending/m.exec(pending.stdout)?.[1] ?? ''
        assert.notStrictEqual(reviewId, '')
        const thread = /\t([0-9a-f-]{36})$/m.exec(pending.stdout)?.[1] ?? ''

        const shown = yield* mao('review', 'show', reviewId)
        assert.include(shown.stdout, 'Added greeting.txt.')
        assert.include(shown.stdout, 'greeting.txt')
        assert.include(shown.stdout, `mao review accept ${reviewId}`)

        const badLine = yield* mao('review', 'comment', reviewId, 'greeting', 'no line')
        assert.isFalse(badLine.success)
        assert.include(badLine.failure?.hint ?? '', 'path:line')
        const commented = yield* mao('review', 'comment', reviewId, 'greeting.txt:1', 'Capitalize it')
        assert.isTrue(commented.success, commented.output)
        const commentId = /^([0-9a-f-]{36})\t/.exec(commented.stdout)?.[1] ?? '<none>'

        const changes = yield* mao('review', 'changes', reviewId, '--text', 'Use title case.')
        assert.isTrue(changes.success, changes.output)
        assert.include(changes.stdout, 'changes-requested')

        const second = yield* mao('review', 'list')
        const secondId = /^(\S+-r2)\tpending/m.exec(second.stdout)?.[1] ?? ''
        assert.notStrictEqual(secondId, '', 'the agent answered and the gate holds the next round')
        const accepted = yield* mao('review', 'accept', secondId)
        assert.isTrue(accepted.success, accepted.output)
        assert.include(accepted.stdout, 'accepted')
        const decided = yield* mao('review', 'list', '--all')
        assert.lengthOf(decided.stdout.trim().split('\n'), 2)

        const created = yield* mao(
          'envelopes',
          'create',
          '--thread',
          thread,
          '--op',
          'fs.write',
          '--path',
          'src/**',
          '--command',
          'pnpm test*',
          '--for',
          '30 minutes',
        )
        assert.isTrue(created.success, created.output)
        const envelopeId = /^([0-9a-f-]{36})\t/m.exec(created.stdout)?.[1] ?? ''
        const noOps = yield* mao('envelopes', 'create', '--thread', thread)
        assert.isFalse(noOps.success)
        const listed = yield* mao('envelopes', 'list')
        assert.include(listed.stdout, envelopeId)
        yield* mao('envelopes', 'show', envelopeId)
        const revoked = yield* mao('envelopes', 'revoke', envelopeId)
        assert.include(revoked.stdout, 'revoked')
        const active = yield* mao('envelopes', 'list')
        assert.include(active.stdout, 'no active envelopes')

        const runId = /^([0-9a-f-]{36})-r1/.exec(reviewId)?.[1] ?? ''
        yield* recordOutput({
          name: 'review',
          command: '# one session: a review gate holds a turn; comment a line, request changes, accept the next round; approve an envelope and revoke it',
          text: transcript.join('\n'),
          replace: [
            [runId, '<run>'],
            [thread, '<thread>'],
            [envelopeId, '<envelope>'],
            [commentId, '<comment>'],
            [dir.root, '<tmp>'],
          ],
        })
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Seven in-process CLI boots with the full capability set (each ~400 ms here).
    20_000,
  )
})
