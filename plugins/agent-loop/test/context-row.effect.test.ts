import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { IslandEvents } from '@notrecode/web-plugin'
import { Effect } from 'effect'
import { ContextReminder } from '../src/context-reminder.ts'
import contextRowIsland, { ContextRow, ContextRowMessage, ContextRowNoDeps, ReadContext } from '../src/ui/context-row.ts'

/**
 * The reminder the loop posts when its agent's runtime context changed (`agent-loop.context-injection`) reads as one
 * quiet closed row in the timeline, "Context updated · skill release-notes", never as its `<system-reminder>` text.
 */

const data = JSON.stringify({
  agent: 'default',
  changed: [
    { kind: 'skill-loaded', key: 'release-notes', text: 'Group by area.', source: '@notrecode/skills' },
    { kind: 'file-changed', key: 'src/a.ts', text: 'File src/a.ts changed.', source: 'tools-core' },
  ],
  removed: [{ kind: 'time', key: 'clock' }],
})

describe('the Context updated row', () => {
  it.effect('the part reads as each entry in a person’s words; a part it cannot read has none', () =>
    Effect.sync(() => {
      assert.deepStrictEqual(ReadContext.entriesOf(data), [
        { label: 'skill release-notes', text: 'Group by area.' },
        { label: 'src/a.ts', text: 'File src/a.ts changed.' },
        { label: 'time', text: 'No longer supplied.' },
      ])
      assert.deepStrictEqual(ReadContext.entriesOf('<system-reminder>'), [])
      // The terminal's line: the reminder only, and a line still when its data is unreadable.
      const extension = (value: string) => ({ _tag: 'Extension' as const, kind: ContextReminder.partKind, data: JSON.parse(value) })
      assert.strictEqual(
        ContextReminder.lineFor([{ _tag: 'Text', text: '<system-reminder>' }, extension(data)]),
        'Context updated · skill release-notes, src/a.ts, time',
      )
      assert.strictEqual(ContextReminder.lineFor([extension('{"agent":1}')]), 'Context updated')
      assert.isUndefined(ContextReminder.lineFor([{ _tag: 'Text', text: 'hello' }]))
      assert.strictEqual(contextRowIsland.component, ContextRow)
      assert.strictEqual(contextRowIsland.events, IslandEvents)
    }),
  )

  it.effect('is one closed row naming what changed; open, what the agent read', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ContextRowNoDeps, {})
      s.expectHas(ReadContext.make()).resolve(ReadContext, ContextRowMessage.Loaded({ entries: ReadContext.entriesOf(data) }))
      const head = Locator.attr('data-part', 'context-updated')
      s.expect(head).toHaveText('Context updated · skill release-notes, src/a.ts, time')
      s.expect(head).toHaveAttribute('aria-expanded', 'false')
      s.expect(Locator.attr('data-part', 'context-updated-body')).toHaveAttribute('hidden', '')
      s.click(head)
      s.expect(head).toHaveAttribute('aria-expanded', 'true')
      s.expect(Locator.attr('data-part', 'context-updated-body')).toHaveText(
        'skill release-notesGroup by area.src/a.tsFile src/a.ts changed.timeNo longer supplied.',
      )
      s.click(head)
      s.expect(head).toHaveAttribute('aria-expanded', 'false')
    }),
  )
})
