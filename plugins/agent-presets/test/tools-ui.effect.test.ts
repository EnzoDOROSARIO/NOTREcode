import { describe, it } from '@effect/vitest'
import { Menu, MenuEvents } from '@effect/ui-kit'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { Effect } from 'effect'
import { Load, Message, Save, ThreadToolsNoDeps } from '../src/ui/tools.ts'

/** DSH's \"All tools\" control: the thread's preset by name, a dot once the thread changed it, and the popover's picks. */
describe('the thread tools control', () => {
  it.effect('names the default preset, switches to All tools for the thread, and resets', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ThreadToolsNoDeps, {})
      const presets = [
        { id: 'careful', name: 'Careful', description: 'asks first', tools: { deny: ['fs.write'] } },
        { id: 'reviewer', name: 'Reviewer', description: 'reads only', tools: null },
      ]
      s.expectExact(Load.make()).resolve(Load, Message.Loaded({ thread: 't-1', presets, fallback: 'careful', current: 'careful', selectedBy: 'default' }))
      const trigger = Locator.attr('id', 'thread-tools-t-1')
      s.expect(trigger).toHaveText('Careful')
      s.expect(trigger).toHaveAttribute('aria-label', 'Tools for this thread: Careful')
      // All tools: the thread opts out of the default's limits, and the button says it changed.
      s.childEmit(Menu, 'thread-tools', MenuEvents.Picked({ value: 'none' }))
      s.expectExact(Save.make({ preset: 'none' })).resolve(Save, Message.Saved())
      s.expectExact(Load.make()).resolve(Load, Message.Loaded({ thread: 't-1', presets, fallback: 'careful', current: null, selectedBy: 'opted-out' }))
      s.expect(trigger).toHaveText('All tools')
      s.expect(Locator.attr('data-agent-preset', 'none')).toExist()
      // Reset gives the choice back to the installation default.
      s.childEmit(Menu, 'thread-tools', MenuEvents.Picked({ value: 'inherit' }))
      s.expectExact(Save.make({ preset: 'inherit' })).resolve(Save, Message.Saved())
      s.expectExact(Load.make()).resolve(Load, Message.Loaded({ thread: 't-1', presets, fallback: 'careful', current: 'careful', selectedBy: 'default' }))
      s.expect(trigger).toHaveText('Careful')
      s.expect(Locator.attr('data-agent-preset', 'careful')).toExist()
    }),
  )
})
