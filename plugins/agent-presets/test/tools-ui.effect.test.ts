import { describe, it } from '@effect/vitest'
import { Menu, MenuEvents } from '@effect/ui-kit'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { IslandEvents } from '@maocode/web-plugin'
import { Effect } from 'effect'
import { Load, Message, Save, ThreadToolsNoDeps } from '../src/ui/tools.ts'

/** DSH's \"All tools\" control: the thread's preset by name, a dot once the thread changed it, and the popover's picks. */
describe('the thread tools control', () => {
  it.effect('names the default preset, switches to All tools for the thread, and resets', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ThreadToolsNoDeps, {})
      const presets = [
        {
          id: 'careful',
          name: 'Careful',
          description: 'asks first',
          icon: null,
          tools: { deny: ['fs.write'], rules: [{ tool: 'shell.run' }, { tool: 'vcs.push' }] },
        },
        { id: 'reviewer', name: 'Reviewer', description: 'reads only', icon: 'eye', tools: null },
      ]
      s.expectExact(Load.make()).resolve(Load, Message.Loaded({ thread: 't-1', presets, fallback: 'careful', current: 'careful', selectedBy: 'default' }))
      // Each preset wears its own icon (r35-img15 drew one robot for all of them); one with none keeps the robot.
      s.expect(Locator.attr('data-preset-icon', 'reviewer')).toHaveAttribute('data-icon', 'eye')
      s.expect(Locator.attr('data-preset-icon', 'careful')).toHaveAttribute('data-icon', 'bot')
      const trigger = Locator.attr('id', 'thread-tools-t-1')
      s.expect(trigger).toHaveText('Careful')
      // The details say what the checked preset refuses besides the tools it hides.
      s.expect(Locator.attr('data-tools-detail', 'careful')).toHaveText(/All tools but fs\.write\. Refuses 2 kinds of call\.$/u)
      s.expect(trigger).toHaveAttribute('aria-label', 'Tools for this thread: Careful')
      // All tools: the thread opts out of the default's limits, and the button says it changed.
      s.childEmit(Menu, 'thread-tools', MenuEvents.Picked({ value: 'none' }))
      s.expectExact(Save.make({ preset: 'none' })).resolve(Save, Message.Saved())
      s.expectExact(Load.make()).resolve(Load, Message.Loaded({ thread: 't-1', presets, fallback: 'careful', current: null, selectedBy: 'opted-out' }))
      s.expect(trigger).toHaveText('All tools')
      s.expect(Locator.attr('data-agent-preset', 'none')).toExist()
      // The default's own row gives the choice back to the installation default.
      s.childEmit(Menu, 'thread-tools', MenuEvents.Picked({ value: 'inherit' }))
      s.expectExact(Save.make({ preset: 'inherit' })).resolve(Save, Message.Saved())
      s.expectExact(Load.make()).resolve(Load, Message.Loaded({ thread: 't-1', presets, fallback: 'careful', current: 'careful', selectedBy: 'default' }))
      s.expect(trigger).toHaveText('Careful')
      s.expect(Locator.attr('data-agent-preset', 'careful')).toExist()
    }),
  )

  it.effect('lists the default first as its own choice, details the row under the keys, and has no Reset row or footnote (r37-img10)', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ThreadToolsNoDeps, {})
      const presets = [
        { id: 'careful', name: 'Careful', description: 'Asks before it writes.', icon: null, tools: { deny: ['fs.write'] } },
        { id: 'reviewer', name: 'Reviewer', description: 'Reads the change; never edits.', icon: 'eye', tools: { allow: ['fs.read'] } },
      ]
      s.expectExact(Load.make()).resolve(Load, Message.Loaded({ thread: 't-1', presets, fallback: 'careful', current: 'careful', selectedBy: 'default' }))
      // The default is the first row, picked by Reset's value: choosing it again follows the default, never pins a copy.
      const careful = Locator.attr('data-preset-option', 'careful')
      const reviewer = Locator.attr('data-preset-option', 'reviewer')
      s.expect(careful).toHaveAttribute('data-default', '')
      s.expect(careful).toHaveText(/^Careful\s*Default$/u)
      s.expect(reviewer).toHaveText(/^Reviewer$/u)
      s.expect(Locator.attr('aria-label', 'Tools for this thread')).toHaveText(/^Careful.*Reviewer.*All tools/u)
      s.expect(Locator.text('Tools for this thread')).toBeAbsent()
      s.expect(Locator.text("Careful's tools")).toBeAbsent()
      s.expect(Locator.text('@reviewer')).toBeAbsent()
      s.expect(Locator.attr('data-preset-option', 'inherit')).toBeAbsent()
      s.expect(Locator.text("Applies from this thread's next request.")).toBeAbsent()
      // DSH's model picker: the details follow the row under the keys or the pointer, else the checked one.
      s.expect(Locator.attr('data-tools-detail', 'careful')).toHaveText(/^Asks before it writes\.\s*All tools but fs\.write\.$/u)
      s.childEmit(Menu, 'thread-tools', MenuEvents.Highlighted({ value: 'reviewer', reason: 'pointer' }))
      s.expect(Locator.attr('data-tools-detail', 'reviewer')).toHaveText(/^Reads the change; never edits\.\s*Only fs\.read\.$/u)
      s.childEmit(Menu, 'thread-tools', MenuEvents.Highlighted({ value: 'none', reason: 'keyboard' }))
      s.expect(Locator.attr('data-tools-detail', 'none')).toHaveText('No preset: every tool, no limits.')
      // Picking the row already checked changes nothing.
      s.childEmit(Menu, 'thread-tools', MenuEvents.Picked({ value: 'inherit' }))
      s.expectNone()
      s.childEmit(Menu, 'thread-tools', MenuEvents.Picked({ value: 'reviewer' }))
      s.expectExact(Save.make({ preset: 'reviewer' })).resolve(Save, Message.Saved())
      s.expectExact(Load.make()).resolve(Load, Message.Loaded({ thread: 't-1', presets, fallback: 'careful', current: 'reviewer', selectedBy: 'thread' }))
      // Back to the default by its own row.
      s.childEmit(Menu, 'thread-tools', MenuEvents.Picked({ value: 'inherit' }))
      s.expectExact(Save.make({ preset: 'inherit' })).resolve(Save, Message.Saved())
      s.expectExact(Load.make()).resolve(Load, Message.Loaded({ thread: 't-1', presets, fallback: 'careful', current: 'careful', selectedBy: 'default' }))
      s.expectNone()
    }),
  )

  it.effect("a new thread starts on its agent's tools, drafts another pick and hands it to the page without saving", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ThreadToolsNoDeps, {})
      const presets = [
        { id: 'careful', name: 'Careful', description: 'asks first', icon: null, tools: { deny: ['fs.write'] } },
        { id: 'reviewer', name: 'Reviewer', description: 'reads only', icon: null, tools: { allow: ['fs.read'] } },
      ]
      // The thread does not exist yet: its agent (`@reviewer`) names the preset it starts with.
      // Loading again (its agent changed) drops an earlier pick: the tools follow the agent.
      s.expectExact(Load.make())
        .resolve(Load, Message.Loaded({ thread: '', presets, fallback: 'careful', current: 'reviewer', selectedBy: 'agent' }))
        .emitted(IslandEvents.ThreadSettingDrafted({ key: 'agent-presets.preset', value: null }))
      const trigger = Locator.attr('id', 'thread-tools')
      s.expect(trigger).toHaveText('Reviewer')
      s.expect(trigger).toHaveAttribute('data-tip', 'Reviewer')
      // A pick is a draft: no write (no thread to write it on), the page takes it to `threads.create`.
      s.childEmit(Menu, 'thread-tools', MenuEvents.Picked({ value: 'careful' })).emitted(
        IslandEvents.ThreadSettingDrafted({ key: 'agent-presets.preset', value: 'careful' }),
      )
      s.expect(trigger).toHaveText('Careful')
      // Reset drops the draft: the agent's own tools again.
      s.childEmit(Menu, 'thread-tools', MenuEvents.Picked({ value: 'inherit' })).emitted(
        IslandEvents.ThreadSettingDrafted({ key: 'agent-presets.preset', value: null }),
      )
      s.expect(trigger).toHaveText('Reviewer')
      s.expectNone()
    }),
  )
})
