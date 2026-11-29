import { assert, describe, it } from '@effect/vitest'
import type { Message as ThreadMessage, MessagePart, ModelChange, ParticipantRef } from '@maocode/threads/contracts'
import { Scene } from 'foldkit/test'
import { Format } from '../src/web/format.ts'
import { parseBlocks } from '@maocode/docklayout/markdown'
import { authorChip, type AuthorName } from '../src/web/participant-chip.ts'
import { timelineItems, timelinePage, windowItems, type TimelineInput } from '../src/web/timeline.ts'

const message = (seq: number, author: ThreadMessage['author'], parts: ReadonlyArray<MessagePart>, chain?: ReadonlyArray<ParticipantRef>): ThreadMessage => {
  const base: ThreadMessage = {
    id: `m${seq}`,
    thread: 't1',
    seq,
    parts,
    author,
    onBehalfOf: chain?.at(0) ?? null,
    correlationId: `c${seq}`,
    at: seq,
  }
  return chain === undefined ? base : { ...base, chain }
}

const me = { id: 'web-dev', kind: 'human', installation: null } as const
const agent = { id: 'agent:default', kind: 'agent', installation: null } as const

const input = (overrides: Partial<TimelineInput>): TimelineInput => ({
  messages: [],
  live: { runId: '', step: 0, text: '', calls: [] },
  toolStatus: {},
  me: 'web-dev',
  defaultAuthor: 'agent:default',
  busy: false,
  ...overrides,
})

const stamped = (seq: number, runId: string, step: number, text: string) =>
  message(seq, agent, [
    { _tag: 'Text', text },
    { _tag: 'Extension', kind: 'agent.step', data: { runId, step, promptThrough: seq } },
  ])

describe('timeline', () => {
  it('ends each finished agent turn with a footer row, not the one still running', () => {
    const messages = [
      message(1, me, [{ _tag: 'Text', text: 'One' }]),
      stamped(2, 'r1', 1, 'First step'),
      stamped(3, 'r1', 2, 'Second step'),
      message(4, me, [{ _tag: 'Text', text: 'Two' }]),
      stamped(5, 'r2', 1, 'Working'),
    ]
    const tags = (busy: boolean) =>
      timelineItems(input({ messages, busy, live: { runId: busy ? 'r2' : '', step: 2, text: '', calls: [] } })).map(item =>
        item._tag === 'TurnEnd' ? `end:${item.runId}` : item._tag,
      )
    assert.deepStrictEqual(tags(true), ['User', 'Prose', 'Prose', 'end:r1', 'User', 'Prose'])
    assert.deepStrictEqual(tags(false), ['User', 'Prose', 'Prose', 'end:r1', 'User', 'Prose', 'end:r2'])
  })

  it('a human message inside a run (a steer, a request for changes) leaves that run one footer, after its last step', () => {
    const messages = [
      message(1, me, [{ _tag: 'Text', text: 'One' }]),
      stamped(2, 'r1', 1, 'Before the steer'),
      message(3, me, [{ _tag: 'Text', text: 'One more thing' }]),
      stamped(4, 'r1', 2, 'After the steer'),
    ]
    const tags = (busy: boolean) =>
      timelineItems(input({ messages, busy, live: { runId: busy ? 'r1' : '', step: 3, text: '', calls: [] } })).map(item =>
        item._tag === 'TurnEnd' ? `end:${item.runId}` : item._tag,
      )
    assert.deepStrictEqual(tags(false), ['User', 'Prose', 'User', 'Prose', 'end:r1'], 'one footer, so one turn-footer slot')
    assert.deepStrictEqual(tags(true), ['User', 'Prose', 'User', 'Prose'], 'no footer while the run goes on')
  })

  it('draws the streamed step until its posted message arrives, then only the message', () => {
    const live = { runId: 'r1', step: 1, text: 'Hello', calls: [] }
    const asked = message(1, me, [{ _tag: 'Text', text: 'Say hi' }])
    const streaming = timelineItems(input({ messages: [asked], live, busy: true }))
    assert.deepStrictEqual(
      streaming.map(item => item._tag === 'Prose' && item.live),
      [false, true],
    )

    const posted = message(2, agent, [
      { _tag: 'Extension', kind: 'agent.step', data: { runId: 'r1', step: 1, promptThrough: 1 } },
      { _tag: 'Text', text: 'Hello' },
    ])
    const settled = timelineItems(input({ messages: [asked, posted], live, busy: true }))
    assert.deepStrictEqual(
      settled.map(item => item._tag),
      ['User', 'Prose'],
    )
    assert.isTrue(settled.every(item => !(item._tag === 'Prose' && item.live)))
  })

  it('draws one row per call when a durable call without a step stamp posts while its call is still live', () => {
    const posted = message(2, agent, [
      { _tag: 'ToolCall', callId: 'c1', tool: 'demo.write', input: {} },
      { _tag: 'ToolResult', callId: 'c1', output: {}, isError: false },
    ])
    const items = timelineItems(
      input({
        messages: [posted],
        busy: true,
        live: {
          runId: 'r1',
          step: 2,
          text: 'Still working',
          calls: [
            { callId: 'c1', operationId: 'demo.write', input: {} },
            { callId: 'c2', operationId: 'demo.read', input: {} },
          ],
        },
      }),
    )
    assert.deepStrictEqual(
      items.filter(item => item._tag === 'Tool').map(item => item.callId),
      ['c1', 'c2'],
    )
    assert.isTrue(items.some(item => item._tag === 'Prose' && item.live))
  })

  it('does not hide a live call from a different run', () => {
    const posted = message(2, agent, [
      { _tag: 'Extension', kind: 'agent.step', data: { runId: 'other', step: 1 } },
      { _tag: 'ToolCall', callId: 'c1', tool: 'demo.write', input: {} },
    ])
    const items = timelineItems(
      input({
        messages: [posted],
        busy: true,
        live: {
          runId: 'r1',
          step: 2,
          text: '',
          calls: [{ callId: 'c1', operationId: 'demo.write', input: {} }],
        },
      }),
    )
    assert.strictEqual(items.filter(item => item._tag === 'Tool').length, 2)
  })

  it('folds a tool result into its call row and names only participants other than me and the default agent', () => {
    const items = timelineItems(
      input({
        messages: [
          message(1, { id: 'alice', kind: 'human', installation: null }, [{ _tag: 'Text', text: 'Write it' }]),
          message(2, agent, [{ _tag: 'ToolCall', callId: 'c1', tool: 'demo.write', input: { text: 'hello' } }]),
          message(3, agent, [{ _tag: 'ToolResult', callId: 'c1', output: { written: 'hello' }, isError: false }]),
          message(4, { id: 'agent:reviewer', kind: 'agent', installation: null }, [{ _tag: 'Text', text: 'Looks fine.' }]),
        ],
      }),
    )
    assert.deepStrictEqual(
      items.map(item => [item._tag, item._tag === 'Tool' ? item.status : item._tag === 'Notice' || item._tag === 'TurnEnd' ? '' : (item.author ?? '')]),
      [
        ['User', 'alice'],
        ['Tool', 'done'],
        ['Prose', 'reviewer'],
      ],
    )
  })

  it('names who the author acts for, from the person at the root of its delegation chain', () => {
    const auditor = { id: 'agent:auditor', kind: 'agent', installation: null } as const
    const coordinator = { id: 'agent:coordinator', kind: 'agent', installation: null } as const
    const alice = { id: 'alice', kind: 'human', installation: null } as const
    const bob = { id: 'bob', kind: 'human', installation: null } as const
    const labels = (messages: ReadonlyArray<ThreadMessage>) =>
      timelineItems(input({ messages })).map(item => (item._tag === 'Prose' || item._tag === 'User' ? (item.author ?? '') : item._tag))
    const said = [{ _tag: 'Text', text: 'Checked.' }] as const

    assert.deepStrictEqual(labels([message(1, auditor, said, [coordinator, alice])]), ['auditor for alice'], 'the root person names the chain')
    assert.deepStrictEqual(labels([message(1, bob, said, [alice])]), ['bob for alice'], 'a human acting for someone gets the same suffix')
    assert.deepStrictEqual(labels([message(1, auditor, said)]), ['auditor'], 'no chain, no suffix')
    assert.deepStrictEqual(
      labels([message(1, auditor, said, [coordinator, { id: 'web-dev', kind: 'human', installation: null }])]),
      ['auditor'],
      'never names me as who the author acts for',
    )
    assert.deepStrictEqual(labels([message(1, auditor, said, [bob])]), ['auditor for bob'], 'the nearest-to-principal hop is not the label')
  })

  it('draws the resolved display name instead of the id, and the same label when the two agree', () => {
    const librarian = { id: 'agent:librarian', kind: 'agent', installation: null } as const
    const names = new Map<string, AuthorName>([
      ['agent:librarian', { name: 'Librarian', kind: 'agent', initials: 'LI', color: 'cobalt' }],
      ['agent:reviewer', { name: 'reviewer', kind: 'agent', initials: 'RE', color: 'green' }],
    ])
    const items = (mapped: ReadonlyMap<string, AuthorName> | undefined) => {
      const base = input({ messages: [message(1, librarian, [{ _tag: 'Text', text: 'Reading.' }])] })
      return timelineItems(mapped === undefined ? base : { ...base, names: mapped })
    }
    const label = (item: ReturnType<typeof items>[number]) => (item._tag === 'Prose' ? (item.author ?? '') : item._tag)
    const authorName = (item: ReturnType<typeof items>[number]) => (item._tag === 'Prose' || item._tag === 'User' ? item.authorName : undefined)

    assert.deepStrictEqual(items(undefined).map(label), ['librarian'], 'no map: the id the timeline always printed')
    assert.deepStrictEqual(items(names).map(label), ['Librarian'], 'a resolved name replaces it')
    assert.deepStrictEqual(
      items(new Map([['agent:librarian', { name: 'reviewer', kind: 'agent', initials: 'RE', color: 'green' } as const]])).map(label),
      ['reviewer'],
      'the map decides the label, not the id shape',
    )
    const [withoutNames] = items(undefined)
    assert.isTrue(withoutNames?._tag === 'Prose' && withoutNames.authorName === undefined, 'no map, no chip: the view keeps its text author line')
    assert.deepStrictEqual(
      authorName(items(names)[0] ?? withoutNames ?? { _tag: 'Notice', key: '', text: '' }),
      names.get('agent:librarian'),
      'the chip draws the resolved author',
    )
  })

  it('names the principal of a delegation chain too, so a chip shows the display name at both ends', () => {
    const auditor = { id: 'agent:auditor', kind: 'agent', installation: null } as const
    const alice = { id: 'alice', kind: 'human', installation: null } as const
    const names = new Map<string, AuthorName>([
      ['agent:auditor', { name: 'Auditor', kind: 'agent', initials: 'AU', color: 'cobalt' }],
      ['alice', { name: 'Alex', kind: 'human', initials: 'AL', color: 'ink' }],
    ])
    const [item] = timelineItems(input({ messages: [message(1, auditor, [{ _tag: 'Text', text: 'Checked.' }], [alice])], names }))
    assert.strictEqual(item?._tag === 'Prose' ? item.author : undefined, 'Auditor for Alex')
  })

  it('marks the call a run waits on', () => {
    const items = timelineItems(
      input({ messages: [message(1, agent, [{ _tag: 'ToolCall', callId: 'c1', tool: 'demo.write', input: {} }])], toolStatus: { c1: 'approval' }, busy: true }),
    )
    assert.strictEqual(items[0]?._tag === 'Tool' ? items[0].status : undefined, 'approval')
  })

  it('draws the last page of rows and counts the earlier ones it hides', () => {
    const many = Array.from({ length: 200 }, (_, index) => message(index + 1, me, [{ _tag: 'Text', text: `#${index + 1}` }]))
    const windowed = windowItems({ items: timelineItems(input({ messages: many })), shown: timelinePage })
    assert.strictEqual(windowed.items.length, 80)
    assert.strictEqual(windowed.earlier, 120)
    assert.strictEqual(windowed.items.at(-1)?.key, 'm200', 'the newest row is the last one drawn')

    const short = windowItems({ items: timelineItems(input({ messages: many.slice(0, 10) })), shown: timelinePage })
    assert.strictEqual(short.items.length, 10)
    assert.strictEqual(short.earlier, 0)
  })
})

describe('author chip', () => {
  const librarian: AuthorName = { name: 'Librarian', kind: 'agent', initials: 'LI', color: 'cobalt' }

  /** The chip alone in a view: the Scene reads the same VNode the thread view will draw. */
  const chipScene = (author: AuthorName, ...steps: ReadonlyArray<Scene.SceneStep<Record<string, never>, never, undefined>>) =>
    Scene.scene<Record<string, never>, never>(
      { update: model => ({ model }), view: (_model, h) => authorChip(h, { author, label: author.name }) },
      Scene.given({}),
      ...steps,
    )

  it('circles the initials and badges a non-human kind, with the name as the accessible label', () => {
    chipScene(
      librarian,
      Scene.expect(Scene.text('LI')).toExist(),
      Scene.expect(Scene.selector('[data-kind="agent"]')).toHaveAttr('aria-label', 'Librarian'),
      Scene.expect(Scene.text('agent')).toExist(),
      Scene.expect(Scene.text('Librarian')).toExist(),
    )
  })

  it('draws no kind badge for a human, and the cached avatar instead of the initials', () => {
    chipScene(
      { name: 'Alex', kind: 'human', initials: 'AL', color: 'ink', avatar: 'data:image/png;base64,AA==' },
      Scene.expect(Scene.selector('img')).toHaveAttr('src', 'data:image/png;base64,AA=='),
      Scene.expect(Scene.text('AL')).not.toExist(),
      Scene.expect(Scene.text('human')).not.toExist(),
      Scene.expect(Scene.selector('[data-kind="human"]')).toHaveAttr('aria-label', 'Alex'),
    )
  })
})

describe('markdown', () => {
  it('splits paragraphs, lists and fenced code, and keeps an unclosed fence as code', () => {
    assert.deepStrictEqual(parseBlocks('Intro line\n\n- one\n- two\n\n```ts\nconst a = 1\n```\nAfter\n\n```sh\necho'), [
      { _tag: 'Paragraph', text: 'Intro line' },
      { _tag: 'List', ordered: false, items: ['one', 'two'] },
      { _tag: 'Code', language: 'ts', text: 'const a = 1' },
      { _tag: 'Paragraph', text: 'After' },
      { _tag: 'Code', language: 'sh', text: 'echo' },
    ])
  })
})

describe('format', () => {
  it('ages, tool names, argument summaries and titles', () => {
    assert.deepStrictEqual(
      [0, 90_000, 3 * 3_600_000, 2 * 86_400_000].map(age => Format.relativeTime({ now: 10 * 86_400_000, at: 10 * 86_400_000 - age })),
      ['now', '1m', '3h', '2d'],
    )
    assert.strictEqual(Format.toolLabel('demo.write'), 'Demo write')
    assert.strictEqual(Format.summarizeInput({ text: 'hello' }), 'hello')
    assert.strictEqual(Format.summarizeInput({ path: 'a.ts', line: 3 }), 'path a.ts · line 3')
    assert.strictEqual(Format.titleFrom('\n  Fix the login page\nmore'), 'Fix the login page')
  })
})

describe('timeline model changes', () => {
  const change = (data: ModelChange): MessagePart => ({ _tag: 'Extension', kind: 'agent.model', data })
  const ref = (model: string, effort: string | null = null) => ({ model, provider: model.split('/')[0] ?? model, effort })

  it('draws the first model and each change as a notice inside the run, old → new with the reason', () => {
    const messages = [
      message(1, me, [{ _tag: 'Text', text: 'Hi' }]),
      message(2, agent, [
        { _tag: 'Extension', kind: 'agent.step', data: { runId: 'r1', step: 1, promptThrough: 1 } },
        change({ from: null, to: ref('scripted/default'), reason: 'initial', by: 'web-dev', detail: null, runId: 'r1' }),
        { _tag: 'Text', text: 'Hello' },
      ]),
      message(3, agent, [
        { _tag: 'Extension', kind: 'agent.step', data: { runId: 'r1', step: 2, promptThrough: 2 } },
        change({ from: ref('primary/m'), to: ref('backup/m', 'high'), reason: 'failover', by: null, detail: 'primary/m failed: rate-limited', runId: 'r1' }),
        { _tag: 'Text', text: 'Again' },
      ]),
    ]
    const rows = timelineItems(input({ messages })).map(item => (item._tag === 'Notice' ? `notice:${item.text}` : item._tag))
    assert.deepStrictEqual(rows, [
      'User',
      'notice:Model scripted/default',
      'Prose',
      'notice:Model primary/m → backup/m · high (failover: primary/m failed: rate-limited)',
      'Prose',
      'TurnEnd',
    ])
  })
})
