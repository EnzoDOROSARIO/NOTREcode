import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Option, Path } from 'effect'
import { KeeperClient } from '../src/keeper/client.ts'
import { WarmSpool } from '../src/warm-unposted.ts'

const line = (seq: number, text: string) => JSON.stringify({ _tag: 'Line', seq, text })
const assistant = (...texts: ReadonlyArray<string>) => JSON.stringify({ type: 'assistant', message: { content: texts.map(text => ({ type: 'text', text })) } })
const result = (text: string) => JSON.stringify({ type: 'result', subtype: 'success', result: text })

/**
 * A spool shaped like the incident's (2026-12-12-warm-unposted): a turn a server read and acknowledged, then two turns the
 * CLI started on its own (a background task ended) that nobody read, and a torn last line from a keeper that died.
 */
const seededSpool = [
  line(1, assistant('read answer')),
  line(2, result('read answer')),
  JSON.stringify({ _tag: 'Ack', seq: 2 }),
  line(3, JSON.stringify({ type: 'system', subtype: 'task_notification' })),
  line(4, JSON.stringify({ type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'hm' }] } })),
  line(5, assistant('first unread', 'with a second block')),
  line(6, result('first unread')),
  line(7, JSON.stringify({ type: 'system', subtype: 'init' })),
  line(8, result('only the result')),
  '{"_tag":"Line","seq":9,"te',
].join('\n')

describe('recovering what a warm session printed after the last acknowledged line', () => {
  it.effect('a spool file read by path yields each unread turn as one message, its assistant text first', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'warm-unposted-' })
      const file = path.join(directory, 'session-0123abcd.spool.jsonl')
      yield* fs.writeFileString(file, seededSpool)
      const spool = yield* KeeperClient.readSpoolFile(file)
      assert.isTrue(Option.isSome(spool))
      if (Option.isNone(spool)) return
      assert.strictEqual(spool.value.acked, 2)
      assert.deepStrictEqual(
        WarmSpool.unpostedOf(spool.value).map(each => each.seq),
        [6, 8],
      )
      assert.deepStrictEqual(WarmSpool.recoveredOf(spool.value), [
        { seq: 6, text: 'first unread\n\nwith a second block' },
        { seq: 8, text: 'only the result' },
      ])
      assert.isTrue(Option.isNone(yield* KeeperClient.readSpoolFile(path.join(directory, 'missing.spool.jsonl'))))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it('names the keeper from the spool file name, and nothing for another file', () => {
    assert.deepStrictEqual(WarmSpool.keeperIdOfSpool('session-023d4d1be4d02747.spool.jsonl'), Option.some('session-023d4d1be4d02747'))
    assert.isTrue(Option.isNone(WarmSpool.keeperIdOfSpool('passwd')))
    assert.isTrue(Option.isNone(WarmSpool.keeperIdOfSpool('run-1.spool.jsonl')))
  })
})
