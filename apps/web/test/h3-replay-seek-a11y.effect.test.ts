// @vitest-environment happy-dom
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { it } from '@effect/vitest'
import { Effect } from 'effect'
import { ReplayMessage, ReplayPageNoDeps, ShowWaypoint } from '../src/web/replay/replay-page.ts'
import type { TimelineFacts } from '../src/web/views/timeline-facts.ts'

const factsOf = (text: string): TimelineFacts => ({
  scope: '',
  threadId: 'th-1',
  items:
    text === ''
      ? []
      : [
          {
            _tag: 'User',
            key: `u:${text}`,
            messageId: `m:${text}`,
            text,
            files: [],
            quotes: [],
            author: undefined,
            authorName: undefined,
            steer: undefined,
            at: 0,
          },
        ],
  earlier: false,
  expanded: [],
  thumbs: {},
  unreadable: {},
})

const waypoints = [
  { seq: 1, tag: 'Typed', facts: factsOf('') },
  { seq: 2, tag: 'Submitted', facts: factsOf('Hello there') },
  { seq: Number.MAX_SAFE_INTEGER, tag: 'end', facts: factsOf('Hi there') },
]

const props = { name: 'thread-turn.maoreplay', archive: '{"maoreplay":1}\n', waypoints }

it.effect('the slider’s value text matches the readout after a seek', () =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(ReplayPageNoDeps, props)
    s.expect(Locator.attr('id', 'replay-seek')).toHaveAttribute('aria-valuetext', '1 of 3, Typed')
    s.type(Locator.attr('id', 'replay-seek'), '1')
    s.resolve(ShowWaypoint, ReplayMessage.Shown())
    s.expect(Locator.attr('id', 'replay-seek')).toHaveAttribute('aria-valuetext', '2 of 3, Submitted')
    s.expect(Locator.attr('id', 'replay-seek')).toHaveAttribute('max', '2')
    s.expect(Locator.attr('id', 'replay-position')).toHaveText('2/3 · Submitted')
  }),
)
