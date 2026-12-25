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
  it.effect('a spool file read by path yields each unread text under its own line, a result only when its turn printed none', () =>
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
        { seq: 5, text: 'first unread\n\nwith a second block' },
        { seq: 8, text: 'only the result' },
      ])
      assert.isTrue(Option.isNone(yield* KeeperClient.readSpoolFile(path.join(directory, 'missing.spool.jsonl'))))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  const readAs = (acked: number, ...texts: ReadonlyArray<string>) =>
    WarmSpool.recoveredOf({ lines: texts.map((text, index) => ({ seq: index + 1, text })), token: 'token', acked, exit: null })

  it('leaves out a result whose answer was stored before the mark', () => {
    const lines = [assistant('the answer'), result('the answer'), result('only the result')]
    assert.deepStrictEqual(
      [0, 1, 2, 3].map(acked => readAs(acked, ...lines).map(each => each.seq)),
      [[1, 3], [3], [3], []],
    )
  })

  it("tells a subagent's text from the session's own, and still reads the result of a turn that said nothing itself", () => {
    const helper = JSON.stringify({ type: 'assistant', parent_tool_use_id: 'toolu_1', message: { content: [{ type: 'text', text: 'helper found it' }] } })
    const texts = readAs(0, assistant('main words'), result('main words'), helper, result('only the result'))
    assert.deepStrictEqual(texts, [
      { seq: 1, text: 'main words' },
      { seq: 3, text: 'helper found it', parent: 'toolu_1' },
      { seq: 4, text: 'only the result' },
    ])
    const spool = { token: 'token', lines: [], acked: 0, exit: null }
    assert.deepStrictEqual(
      texts.map(each => WarmSpool.postedAs('session-1', spool, each).once),
      ['session-1:token:1.0/parts', 'session-1:token:3.0/subagent', 'session-1:token:4.0/parts'],
    )
  })

  it("leaves out a notice the CLI wrote in the model's place, as a turn that reads it does", () => {
    const notice = JSON.stringify({ type: 'assistant', message: { model: '<synthetic>', content: [{ type: 'text', text: 'limit reached' }] } })
    assert.deepStrictEqual(readAs(0, notice, result('limit reached'), assistant('main words')), [{ seq: 3, text: 'main words' }])
  })

  it('tells two CLIs of one session apart at the same line', () => {
    const [first, second] = ['a', 'b'].map(uuid =>
      WarmSpool.recoveredOf({
        lines: [{ seq: 1, text: JSON.stringify({ type: 'assistant', uuid, message: { content: [{ type: 'text', text: 'done' }] } }) }],
        token: null,
        acked: 0,
        exit: null,
      }).map(answer => WarmSpool.postedAs('session-1', { token: null, lines: [], acked: 0, exit: null }, answer).key),
    )
    assert.notDeepEqual(first, second)
    const places = [
      { keeperId: 'session-1', cli: 41, after: 1 },
      { keeperId: 'session-1', cli: 42, after: 1 },
      { keeperId: 'session-1', after: 1 },
    ]
    assert.strictEqual(new Set(places.map(WarmSpool.wakeRunIdOf)).size, 3)
    assert.deepStrictEqual(
      places.map(place => WarmSpool.wakePlaceOf('session-1', WarmSpool.wakeFileOf(place))),
      places.map(place => Option.some(place)),
    )
    assert.isTrue(Option.isNone(WarmSpool.wakePlaceOf('session-1', 'session-1.spool.jsonl')))
  })

  it('names the keeper from the spool file name, and nothing for another file', () => {
    assert.deepStrictEqual(WarmSpool.keeperIdOfSpool('session-023d4d1be4d02747.spool.jsonl'), Option.some('session-023d4d1be4d02747'))
    assert.isTrue(Option.isNone(WarmSpool.keeperIdOfSpool('passwd')))
    assert.isTrue(Option.isNone(WarmSpool.keeperIdOfSpool('run-1.spool.jsonl')))
  })
})
