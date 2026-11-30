import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { parseMentions, resolveMentions } from '../src/mentions.ts'

describe('mentions', () => {
  it.effect('parses @id and @name tokens in order, once each, without trailing prose punctuation', () =>
    Effect.sync(() => {
      assert.deepStrictEqual(parseMentions('hey @alice and @bob, then @alice again'), ['alice', 'bob'])
      assert.deepStrictEqual(parseMentions('@carol. @dave! @zoë'), ['carol', 'dave', 'zoë'])
      assert.deepStrictEqual(parseMentions('nothing here'), [])
    }),
  )

  it.effect('an email address is not a mention: a mention starts a word', () =>
    Effect.sync(() => {
      assert.deepStrictEqual(parseMentions('mail bob@example.com about @alice'), ['alice'])
      assert.deepStrictEqual(parseMentions('ratio 3@4'), [])
    }),
  )

  it.effect('resolves tokens by id or display name, case-insensitively, and ignores unknown tokens', () =>
    Effect.sync(() => {
      const candidates = [
        { id: 'bob', kind: 'human' as const, name: 'Bob' },
        { id: 'claude', kind: 'agent' as const, name: 'Claude' },
      ]
      assert.deepStrictEqual(
        resolveMentions({ text: 'ping @Bob and @claude', candidates }).map(entry => entry.id),
        ['bob', 'claude'],
      )
      assert.deepStrictEqual(resolveMentions({ text: '@nobody', candidates }), [])
      // The id still matches when a name is set.
      assert.deepStrictEqual(
        resolveMentions({ text: '@bob', candidates }).map(entry => entry.id),
        ['bob'],
      )
    }),
  )

  it.effect('an exact id wins over an earlier display-name collision, and over a later one', () =>
    Effect.sync(() => {
      // The collision: `alice` is another participant's display name and the exact id of the agent.
      const nameFirst = [
        { id: 'alice-human', kind: 'human' as const, name: 'alice' },
        { id: 'alice', kind: 'agent' as const },
      ]
      const idFirst = [
        { id: 'alice', kind: 'agent' as const },
        { id: 'alice-human', kind: 'human' as const, name: 'alice' },
      ]
      for (const candidates of [nameFirst, idFirst]) {
        assert.deepStrictEqual(
          resolveMentions({ text: '@alice', candidates }).map(entry => entry.id),
          ['alice'],
        )
      }
    }),
  )
})
