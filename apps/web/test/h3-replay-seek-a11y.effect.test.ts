// @vitest-environment happy-dom
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { it } from '@effect/vitest'
import type { ReplayMarker } from '@notrecode/threads/contracts'
import { Effect } from 'effect'
import { ScrubberEvents } from '@notrecode/threads/web/scrub'
import { Scrubber } from '@notrecode/threads/web/scrubber'

const waypoint = (label: string, index: number): ReplayMarker => ({
  id: String(index),
  kind: 'turn',
  seq: index + 1,
  at: index,
  endAt: null,
  actor: '',
  actorKind: 'human',
  label,
  files: [],
  failed: false,
  callId: null,
})

const props = (at: string) => ({
  scope: '',
  markers: [waypoint('Typed', 0), waypoint('Submitted', 1), waypoint('end', 2)],
  at,
  playing: false,
  speed: 1,
  skipIdle: false,
  zoom: { from: 0, to: 1 },
  filter: { actor: '', file: '' },
  names: {},
  timeline: false,
  follow: null,
})

it.effect('the slider’s value text matches the readout after a seek', () =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(Scrubber, props('0'))
    s.expect(Locator.attr('id', 'replay-seek')).toHaveAttribute('aria-valuetext', '1 of 3, Typed')
    s.type(Locator.attr('id', 'replay-seek'), '1').emitted(ScrubberEvents.Sought({ at: '1' }))
    const sought = yield* HtmlScene.make(Scrubber, props('1'))
    sought.expect(Locator.attr('id', 'replay-seek')).toHaveAttribute('aria-valuetext', '2 of 3, Submitted')
    sought.expect(Locator.attr('id', 'replay-seek')).toHaveAttribute('max', '2')
    sought.expect(Locator.attr('id', 'replay-position')).toHaveText('2/3 · Submitted')
  }),
)
