import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { it } from '@effect/vitest'
import { Effect } from 'effect'
import type { Readiness } from '../src/contracts.ts'
import { LoadReady, ReadyMessage, ReadyNoDeps } from '../src/ui/ready.ts'

/**
 * The Ready work panel's disclosure (`ui/ready.ts`): a row button opens the region that lists why its item waits.
 *
 * The button said `aria-expanded` and nothing said which element it expanded, so a screen reader heard "expanded" with
 * no region to read and a pointer-free reader could not jump to it. One id per row ties the two together, and the panel
 * kind is `multiple: false`, so the id is unique on the page.
 *
 * The test also pins what the panel already promised: one item open at a time, and the row keeps its focus because the
 * element is keyed by `entry.id`.
 */

/** One item as `backlog.ready` answers it, the shape `ready-ui.effect.test.ts` uses. */
const item = (over: Partial<Readiness> = {}): Readiness => ({
  id: 'aaaa',
  title: 'Ship the release notes',
  status: 'todo',
  priority: 'high',
  ready: false,
  reasons: [],
  dependsOn: [],
  children: [],
  ...over,
})

const blocked = item({ id: 'aaaa', reasons: [{ _tag: 'BlockedBy', item: 'bbbb', status: 'doing' }], dependsOn: ['bbbb'] })
const ready = item({ id: 'dddd', title: 'Pin the timezone', priority: 'low', ready: true })

const row = (id: string) => Locator.attr('data-ready-row', id)

/** The panel with the one read its `init` asks for already answered: every scene starts settled. */
const opened = (entries: ReadonlyArray<Readiness>) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(ReadyNoDeps, {})

    return s.resolve(LoadReady, ReadyMessage.Loaded({ entries: [...entries] }))
  })

it.effect('scene: the open row names the one region that shows its reasons', () =>
  Effect.gen(function* () {
    const s = yield* opened([ready, blocked])
    s.click(row('aaaa'))
      .expect(row('aaaa'))
      .toHaveAttribute('aria-controls', 'backlog-ready-detail-aaaa')
      .expect(row('aaaa'))
      .toHaveAttribute('aria-expanded', 'true')
      .expect(Locator.attr('id', 'backlog-ready-detail-aaaa'))
      .toHaveAttribute('data-ready-open', 'aaaa')
      .expect(row('dddd'))
      .toHaveAttribute('aria-expanded', 'false')
    // One item reads at a time: the row opened before names no region that would still be on the page.
    s.click(row('dddd'))
      .expect(Locator.attr('id', 'backlog-ready-detail-aaaa'))
      .toBeAbsent()
      .expect(row('aaaa'))
      .toHaveAttribute('aria-expanded', 'false')
      .expect(row('dddd'))
      .toHaveAttribute('aria-controls', 'backlog-ready-detail-dddd')
      .expect(row('dddd'))
      .toHaveAttribute('aria-expanded', 'true')
      .expect(Locator.attr('id', 'backlog-ready-detail-dddd'))
      .toHaveText(/Nothing stops it/)
  }),
)
