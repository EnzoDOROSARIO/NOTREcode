import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import type { KindReport, Leftover } from '../src/contracts.ts'
import { leftoversSettingsSection } from '../src/ui-metadata.ts'
import LeftoversIsland, {
  AskRemove,
  Leftovers,
  LeftoversEvents,
  LeftoversMessage,
  LeftoversNoDeps,
  LoadLeftovers,
  RemoveLeftovers,
} from '../src/ui/leftovers.ts'

/**
 * Settings › Leftovers (`src/ui-metadata.ts`): the leftovers grouped by the owner that started them, with Remove on the
 * rows whose record proves the removal, the owner's refusal on every other row, a confirm that names the one row, and
 * one `leftovers.remove` call with that one id. It replaced `ui/leftovers.js` (plans/17): the scenes below drive the
 * component itself, and `leftovers.test.ts` proves what the operations behind it do.
 */

/** One leftover as `leftovers.list` answers it: every field, so a row draws from the contract and not a shortcut. */
const leftover = (over: Partial<Leftover> & Pick<Leftover, 'id'>): Leftover => ({
  kind: 'owned',
  title: `title ${over.id}`,
  detail: `detail ${over.id}`,
  since: 1_700_000_000_000,
  removable: true,
  blocker: null,
  owner: { thread: null, by: null, test: false, pid: 4242, since: 1_700_000_000_000 },
  ownerGone: false,
  ...over,
})

/** A daemon whose owner (a pid) is gone: its record proves what it started, so it offers Remove. */
const provable = leftover({
  id: 'owned:server/turbo',
  title: 'turbo dev server',
  detail: 'A server this installation started on port 3000; removing stops it.',
  ownerGone: true,
})

/**
 * The case a record cannot prove: the pid still exists but its command line no longer matches, so the owner refuses and
 * the page must never offer the removal of a process it cannot show it started.
 */
const unprovable = leftover({
  id: 'owned:process/mystery',
  title: 'a process nobody can name',
  detail: 'Recorded as started by this installation.',
  since: null,
  removable: false,
  blocker: 'its command line no longer matches the record, so this installation cannot prove it started it',
  owner: { thread: 'th_1', by: null, test: false, pid: null, since: 1_700_000_000_000 },
  ownerGone: false,
})

const ownedKind: KindReport = { kind: 'owned', state: 'ok', count: 2, message: null }

const loaded = LeftoversMessage.Loaded({ items: [provable, unprovable], kinds: [ownedKind] })

const inRow = (id: string, inner: Parameters<typeof Locator.inside>[1]) => Locator.inside(Locator.attr('data-leftover', id), inner)

/** The section as it opens, with the answer its `init` read gets: every scene then drives one interaction at a time. */
const opened = (message: typeof LeftoversMessage.Type = loaded) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(LeftoversNoDeps, {})
    return s.resolve(LoadLeftovers, message)
  })

describe('Settings › Leftovers', () => {
  it('contributes its section as an Effect UI island from its own ui-metadata, not a page module', () => {
    assert.deepStrictEqual(leftoversSettingsSection, {
      _tag: 'SettingsSection',
      plugin: 'leftovers',
      id: 'leftovers.settings',
      title: 'Leftovers',
      group: 'plugins',
      category: 'data',
      keywords: 'cleanup worktrees processes',
      icon: 'trash',
      source: { _tag: 'Island', module: '@maocode/leftovers/ui/leftovers' },
    })
  })

  it('the module the layout loads is the component with both calls provided, and its events schema', () => {
    assert.strictEqual(LeftoversIsland.component, Leftovers)
    assert.strictEqual(LeftoversIsland.events, LeftoversEvents)
  })

  it.effect('scene: the section says it is busy until its first read answers, so a reader or a capture waits for it', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(LeftoversNoDeps, {})
      s.expect(Locator.attr('data-leftovers-settings', 'section'))
        .toHaveAttribute('aria-busy', 'true')
        .resolve(LoadLeftovers, loaded)
        .expect(Locator.attr('data-leftovers-settings', 'section'))
        .toHaveAttribute('aria-busy', 'false')
    }),
  )

  it.effect('scene: the preview groups leftovers by owner, marks the gone one, and only the proven row offers Remove', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.expect(Locator.attr('data-leftovers-settings', 'section'))
        .toExist()
        .expect(Locator.text('2 leftover(s)'))
        .toExist()
        // Grouped by the owner the record names, not by kind: the pid is gone, the thread is not.
        .expect(Locator.attr('data-leftover-owner', 'pid:4242'))
        .toExist()
        .expect(Locator.attr('data-leftover-owner', 'thread:th_1'))
        .toExist()
        // The gone mark is on the row, so a doubt (a live thread) is never drawn as an orphan.
        .expect(inRow(provable.id, Locator.attr('data-leftover-owner-gone', '')))
        .toExist()
        .expect(inRow(unprovable.id, Locator.attr('data-leftover-owner-gone', '')))
        .toBeAbsent()
        // The proof the record carries is what offers the removal, and only it.
        .expect(inRow(provable.id, Locator.attr('data-leftover-action', 'remove')))
        .toExist()
        .expect(inRow(unprovable.id, Locator.attr('data-leftover-action', 'remove')))
        .toBeAbsent()
        // The refusal is drawn, in the owner's words, instead of a Remove that would fail.
        .expect(inRow(unprovable.id, Locator.attr('data-leftover-blocker', '')))
        .toHaveText('its command line no longer matches the record, so this installation cannot prove it started it')
    }),
  )

  it.effect('scene: Remove asks about that one row, then invokes leftovers.remove once and draws the owner’s refusal', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.click(inRow(provable.id, Locator.attr('data-leftover-action', 'remove')))
        // Asked in the page dialog, not removed: the question names the row and what removing it does.
        .expectExact(AskRemove.make({ body: 'turbo dev server — A server this installation started on port 3000; removing stops it.' }))
        // Cancel leaves it alone.
        .resolve(AskRemove, LeftoversMessage.Cancelled())
        .expectNone()
        // Confirmed: exactly one call, with the one id that was asked about.
        .click(inRow(provable.id, Locator.attr('data-leftover-action', 'remove')))
        .resolve(AskRemove, LeftoversMessage.Confirmed())
        .expectExact(RemoveLeftovers.make({ ids: [provable.id] }))
        .resolve(
          RemoveLeftovers,
          LeftoversMessage.Removed({
            outcomes: [{ id: provable.id, removed: true, message: 'Removed.' }],
          }),
        )
        // The preview the call took its ids from is stale by definition: one re-read, with the outcome still visible.
        .expectExact(LoadLeftovers.make())
        .expect(Locator.attr('data-leftover-outcome', 'removed'))
        .toHaveText('Removed turbo dev server: Removed.')
        .resolve(LoadLeftovers, LeftoversMessage.Loaded({ items: [unprovable], kinds: [ownedKind] }))
        .expect(Locator.text('1 leftover(s)'))
        .toExist()
        .expect(Locator.attr('data-leftover', provable.id))
        .toBeAbsent()
    }),
  )

  it.effect('scene: a row the owner keeps answers as Kept, with the reason and no silent success', () =>
    Effect.gen(function* () {
      const s = yield* opened()
      s.click(inRow(provable.id, Locator.attr('data-leftover-action', 'remove')))
        .resolve(AskRemove, LeftoversMessage.Confirmed())
        .expectExact(RemoveLeftovers.make({ ids: [provable.id] }))
        .resolve(
          RemoveLeftovers,
          LeftoversMessage.Removed({
            outcomes: [{ id: provable.id, removed: false, message: 'Not a current leftover: run leftovers.list again.' }],
          }),
        )
        .expect(Locator.attr('data-leftover-outcome', 'kept'))
        .toHaveText('Kept turbo dev server: Not a current leftover: run leftovers.list again.')
        .resolve(LoadLeftovers, loaded)
    }),
  )

  it.effect('scene: a kind that could not be read is named, so an empty preview never hides it', () =>
    Effect.gen(function* () {
      const s = yield* opened(
        LeftoversMessage.Loaded({
          items: [],
          kinds: [
            { kind: 'process', state: 'unavailable', count: 0, message: 'Enable the plugin that owns process leftovers, or drop it from leftovers.kinds.' },
          ],
        }),
      )
      s.expect(Locator.attr('data-leftovers-empty', ''))
        .toHaveText('Nothing to remove.')
        .expect(Locator.attr('data-kind', 'process'))
        .toHaveText('process · unavailable · 0: Enable the plugin that owns process leftovers, or drop it from leftovers.kinds.')
    }),
  )
})
