// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import { type SteerWait, TimelineRead, timelineItems } from '@notrecode/threads/timeline'
import { CommandNames, SteerWaitWords } from '@notrecode/threads/web/steer-lines'

/**
 * The words beside a queued steering message (owner 2026-12-22: a steer sat "queued for the next step" for an hour beside
 * a long command, and nothing said which, nor for how long). The rows carry the call the turn is in; these are the words
 * and the gate, read against a fixed clock.
 */
const now = 1_000_000
const title = () => 'Clean up bookmarks'
const call = (since: number, state: SteerWait['state'] = 'running'): SteerWait => ({
  tool: 'bash',
  input: { command: 'Clean up bookmarks' },
  since,
  state,
})
const words = (wait: ReturnType<typeof call>, at = now) => SteerWaitWords.of({ wait, at, now, title })

describe('what a queued steering message waits for', () => {
  it('names the call it waits on once that call has run 10 s, with the call’s own clock', () => {
    assert.deepStrictEqual(words(call(now - 12 * 60_000)), { state: 'running', words: 'Waiting for: Clean up bookmarks, 12m 00s' })
  })

  it('keeps the words it always had under 10 s', () => {
    assert.strictEqual(words(call(now - 9_999)), null)
    assert.deepStrictEqual(words(call(now - 10_000)), { state: 'running', words: 'Waiting for: Clean up bookmarks, 10s' })
  })

  it('reads the message’s own post when this page never saw the call start', () => {
    assert.strictEqual(words(call(0), now - 2_000), null)
    assert.deepStrictEqual(words(call(0), now - 60_000)?.words, 'Waiting for: Clean up bookmarks, 1m 00s')
  })

  it('says a person is what the turn waits on, and no clock', () => {
    assert.deepStrictEqual(words(call(now - 12 * 60_000, 'approval')), { state: 'approval', words: 'Waiting for your approval' })
    assert.deepStrictEqual(words(call(now - 12 * 60_000, 'question')), { state: 'question', words: 'Waiting for your answer' })
  })

  it('says nothing before this page knows the call', () => {
    assert.strictEqual(SteerWaitWords.of({ wait: null, at: now, now, title }), null)
    assert.strictEqual(SteerWaitWords.of({ wait: undefined, at: now, now, title }), null)
    assert.strictEqual(words(call(0), 0), null)
  })
})

describe('the call a running turn is in, read from the rows as drawn', () => {
  const rows = (status: 'running' | 'done') =>
    timelineItems({
      messages: [],
      live: { runId: 'run-1', step: 0, text: '', calls: [{ callId: 'c1', operationId: 'shell.run', input: { command: 'pnpm test' } }] },
      toolStatus: { c1: status },
      me: 'web-dev',
      defaultAuthor: 'agent:default',
      busy: true,
      runId: 'run-1',
    })

  it('is found inside its group of calls, where a running call is always drawn', () => {
    const drawn = rows('running')
    assert.isTrue(drawn.some(item => item._tag === 'Calls'))
    assert.deepStrictEqual(TimelineRead.inFlight(drawn), { tool: 'shell.run', input: { command: 'pnpm test' }, since: 0, state: 'running' })
  })

  it('is nothing once that call ended', () => {
    assert.strictEqual(TimelineRead.inFlight(rows('done')), undefined)
  })
})

describe('a running command’s short name', () => {
  const short = (command: string, description?: string) => CommandNames.short(description === undefined ? { command } : { command, description })

  it('is what the agent called it, else its program and the plain words after it, never the raw line', () => {
    assert.strictEqual(short('find . -name "*.ts" | xargs wc -l', 'Count the lines'), 'Count the lines')
    assert.strictEqual(short('cd /srv/app && CI=1 FOO="a b" pnpm run test -- --grep x'), 'pnpm run test')
    assert.strictEqual(short('# the slow one\nset -e; cd /srv\n/usr/bin/git status | head'), 'git status')
    assert.strictEqual(short('node --run test:remote -- unit a.test.ts'), 'node --run test:remote')
    assert.strictEqual(short('grep -rn "secret words" src'), 'grep')
    assert.strictEqual(short('while [ ! -e /tmp/gate ]; do sleep 1; done'), 'a shell script')
    assert.strictEqual(short('(cd a; ls)'), 'a shell script')
  })

  it('is nothing for a call that runs no command', () => {
    assert.strictEqual(CommandNames.short({ path: 'src/a.ts' }), undefined)
    assert.strictEqual(CommandNames.short('text'), undefined)
    assert.strictEqual(CommandNames.short({ command: '  ' }), undefined)
  })
})
