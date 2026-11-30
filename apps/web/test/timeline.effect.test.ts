// @vitest-environment happy-dom
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import type { Item } from '../src/web/timeline.ts'
import { Timeline, TimelineEvents, TimelineMessage } from '../src/web/views/timeline-component.ts'
import { type TimelineFacts, timelineChannels } from '../src/web/views/timeline-facts.ts'

/**
 * A thread tab's timeline as an Effect UI component (`plans/30-effect-ui.md`, phase 3): the rows the thread view
 * publishes on the tab's channel, drawn, and what the person does with them reported back. Each case uses a panel id
 * of its own, as two tabs do.
 */

const items: ReadonlyArray<Item> = [
  {
    _tag: 'User',
    key: 'm1:0',
    messageId: 'm1',
    author: undefined,
    authorName: undefined,
    text: 'Explain add',
    steer: { state: 'queued', mode: 'next-step' },
    files: [{ uri: 'artifact:notes', name: 'notes.txt', mediaType: 'text/plain', size: 2048 }],
  },
  {
    _tag: 'Prose',
    key: 'm2:0',
    messageId: 'm2',
    author: 'reviewer',
    authorName: undefined,
    text: 'Here is a helper:\n\n```ts\nexport const add = (a: number, b: number) => a + b\n```\n\n| a | b |\n| - | -: |\n| 1 | 2 |\n\nSee [docs](https://example.com) and [the file](src/add.ts).',
    live: false,
  },
  { _tag: 'Tool', key: 'call-1', callId: 'call-1', tool: 'fs.read', input: { path: 'notes.txt' }, result: { output: 'hello', isError: false }, status: 'done' },
  { _tag: 'Notice', key: 'notice:1', text: 'The run was interrupted.' },
]

const facts = (seed: Partial<TimelineFacts> = {}): TimelineFacts => ({
  scope: '',
  threadId: 't1',
  items,
  earlier: false,
  expanded: [],
  thumbs: {},
  shareDraft: false,
  ...seed,
})

const opened = (panel: string, seed: Partial<TimelineFacts> = {}) =>
  Effect.gen(function* () {
    timelineChannels.of(panel).publish(facts(seed))
    return yield* HtmlScene.make(Timeline, { panel })
  })

describe('the timeline draws the rows the thread view publishes', () => {
  it.effect('a user bubble with its file and steering note, an answer as Markdown, a tool row and a notice', () =>
    Effect.gen(function* () {
      const s = yield* opened('t-rows')
      s.expect(Locator.attr('id', 'messages')).toHaveAttribute('role', 'log')
      s.expect(Locator.attr('data-turn', 'user')).toHaveText(/notes\.txt2 KBExplain addQueued for the next step/u)
      s.expect(Locator.attr('data-language', 'ts')).toHaveText('export const add = (a: number, b: number) => a + b')
      s.expect(Locator.attr('data-markdown-table', 'scroll')).toExist()
      s.expect(Locator.attr('data-align', 'right')).toExist()
      s.expect(HtmlLocator.role('link', { name: 'docs' })).toHaveAttribute('href', 'https://example.com')
      s.expect(Locator.attr('data-file-path', 'src/add.ts')).toHaveText('the file')
      s.expect(Locator.attr('data-part', 'tool')).toHaveAttribute('data-status', 'done')
      s.expect(Locator.text('The run was interrupted.')).toExist()
    }),
  )

  it.effect('a tool row reports its toggle and draws its input and result once the thread view opens it', () =>
    Effect.gen(function* () {
      const s = yield* opened('t-tool')
      s.expect(Locator.attr('data-part', 'tool-body')).toBeAbsent()
      s.click(Locator.attr('data-part', 'tool-head')).emitted(TimelineEvents.ToggledTool({ callId: 'call-1' }))
      s.subscription('facts', TimelineMessage.Received({ facts: facts({ expanded: ['call-1'] }) }))
      s.expect(Locator.attr('data-part', 'tool-head')).toHaveAttribute('aria-expanded', 'true')
      s.expect(Locator.attr('data-part', 'tool-body')).toHaveText(/"path": "notes\.txt".*hello/u)
    }),
  )

  it.effect('a failed row leads with its plain status and a parked call says it is waiting once', () =>
    Effect.gen(function* () {
      const s = yield* opened('t-status', {
        items: [
          {
            _tag: 'Tool',
            key: 'call-failed',
            callId: 'call-failed',
            tool: 'shell.run',
            input: { command: 'exit 1' },
            result: { output: 'boom', isError: true },
            status: 'failed',
          },
          {
            _tag: 'Tool',
            key: 'call-parked',
            callId: 'call-parked',
            tool: 'shell.run',
            input: { command: 'rm -rf build' },
            result: undefined,
            status: 'approval',
          },
        ],
      })
      // The quiet dot alone told a person nothing: the two states that need them say so in words.
      s.expect(Locator.attr('data-part', 'tool-status')).toHaveCount(2)
      s.expect(Locator.inside(Locator.attr('data-status', 'failed'), Locator.attr('data-part', 'tool-status'))).toHaveText('Failed')
      s.expect(Locator.inside(Locator.attr('data-status', 'approval'), Locator.attr('data-part', 'tool-status'))).toHaveText('Waiting for approval')
      // Once, and not a second time in screen-reader text beside it: the label a person reads is the only one.
      s.expect(Locator.text('Waiting for approval')).toHaveCount(1)
      s.expect(Locator.text('Failed')).toHaveCount(1)
      // A row still waiting or already failed folds its raw input and result until the person opens it, and offers no
      // Retry: nothing in this row can retry the call in place.
      s.expect(Locator.attr('data-part', 'tool-body')).toBeAbsent()
      s.expect(Locator.text('Retry')).toHaveCount(0)
    }),
  )

  it.effect('"Show earlier messages" and "Share as draft" ask the thread view, under another tab’s own ids', () =>
    Effect.gen(function* () {
      const s = yield* opened('t-other', { scope: 't-other', earlier: true, shareDraft: true })
      s.expect(Locator.attr('id', 'messages--t-other')).toExist()
      s.expect(Locator.attr('id', 'messages')).toBeAbsent()
      s.click(Locator.attr('id', 'timeline-earlier--t-other')).emitted(TimelineEvents.ShowedEarlier())
      s.click(Locator.attr('data-message', 'm1')).emitted(TimelineEvents.SharedAsDraft({ messageId: 'm1', text: 'Explain add' }))
    }),
  )
})
