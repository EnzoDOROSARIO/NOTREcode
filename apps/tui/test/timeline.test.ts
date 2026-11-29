import { assert, describe, it } from '@effect/vitest'
import type { Message } from '@maocode/threads/contracts'
import { emptyLive, type Item, timelineItems, type TimelineInput } from '../src/app/timeline.ts'

const message = (author: Message['author'], text: string): Message => ({
  id: `m-${author.id}-${text}`,
  thread: 't1',
  seq: 1,
  parts: [{ _tag: 'Text', text }],
  author,
  onBehalfOf: null,
  correlationId: 'c',
  at: 0,
})

const librarian = { id: 'agent:librarian', kind: 'agent' as const, installation: null }
const local = { id: 'local', kind: 'human' as const, installation: null }

const items = (names?: ReadonlyMap<string, string>): TimelineInput => {
  const base: TimelineInput = {
    messages: [message(librarian, 'Reading.'), message(local, 'Go on.')],
    live: emptyLive,
    toolStatus: {},
    me: 'web-dev',
    busy: false,
    steers: {},
  }
  return names === undefined ? base : { ...base, names }
}

const authorOf = (item: Item | undefined) => (item?._tag === 'Prose' ? item.author : undefined)

describe('tui timeline display names', () => {
  it('prints the participant id it always printed when no name map is given', () => {
    assert.strictEqual(authorOf(timelineItems(items())[0]), 'librarian', '`agent:` is stripped, as before the participants plugin existed')
  })

  it('prints a resolved display name, and changes no row when the name equals its label', () => {
    assert.strictEqual(authorOf(timelineItems(items(new Map([['agent:librarian', 'Librarian']])))[0]), 'Librarian')
    assert.strictEqual(authorOf(timelineItems(items(new Map([['agent:librarian', 'librarian']])))[0]), 'librarian')
  })
})

describe('tui timeline model changes', () => {
  it('draws a model change as a notice row, old → new with the reason', () => {
    const changed: Message = {
      ...message(librarian, 'Done.'),
      parts: [
        {
          _tag: 'Extension',
          kind: 'agent.model',
          data: {
            from: { model: 'scripted/default', provider: 'scripted', effort: null },
            to: { model: 'scripted/fast', provider: 'scripted', effort: null },
            reason: 'selected',
            by: 'local',
            detail: null,
            runId: 'r1',
          },
        },
        { _tag: 'Text', text: 'Done.' },
      ],
    }
    const rows = timelineItems({ ...items(), messages: [changed] })
    assert.deepStrictEqual(rows[0], { _tag: 'Notice', key: `${changed.id}:0`, text: 'Model scripted/default → scripted/fast (selected)' })
  })
})
