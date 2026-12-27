import { assert, describe, it } from '@effect/vitest'
import { processLines, processLinesAnswer } from '../src/status-lines.ts'

const now = 1_764_000_000_000

/** The rows `notre status` prints under Activity for the supervisor's processes: the running ones, each with `notre ps`. */
describe('processes status lines', () => {
  it('lists the running processes with their age and leaves the stopped ones out', () => {
    assert.deepStrictEqual(
      processLines(
        [
          { name: 'ticker', status: 'running', startedAt: now },
          { name: 'old', status: 'exited', startedAt: now },
        ],
        now,
      ),
      ['process ticker running · just now · notre ps'],
    )
  })

  it('counts the listed processes in words', () => {
    const one = processLinesAnswer([{ name: 'ticker', status: 'running', startedAt: now }], now)
    const two = processLinesAnswer(
      [
        { name: 'ticker', status: 'running', startedAt: now },
        { name: 'watcher', status: 'running', startedAt: now },
      ],
      now,
    )

    assert.strictEqual(one.words, '1 process')
    assert.strictEqual(two.words, '2 processes')
  })
})
