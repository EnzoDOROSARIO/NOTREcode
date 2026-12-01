// @vitest-environment happy-dom
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { Ask, LoadSideChat, SideChatMessage, SideChatNoDeps } from '../src/web/views/islands/side-chat-component.ts'

/**
 * The side-chat composer's keyboard (VISION 3.24): Enter asks the side thread, and every Enter that is not a plain
 * Enter belongs to something else. In particular an input method commits its word with an Enter that carries
 * `composing`, and that key must reach neither the side thread nor the browser's default.
 */

const button = (name: string) => HtmlLocator.role('button', { name })

const composer = () => HtmlLocator.placeholder('Ask about this thread')

const loaded = () => SideChatMessage.Loaded({ sideThreadId: 'side-1', messages: [], threadId: 't1' })

describe('Side chat composer keys', () => {
  it.effect('scene: an Enter that commits a composition asks nothing; a plain Enter asks once', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SideChatNoDeps, {})
      s.resolve(LoadSideChat, loaded())
        .type(composer(), 'konnichiwa')
        // The IME's Enter ends the composition: the handler leaves it alone, and it is not cancelled either.
        .fire(composer(), 'keydown', { key: 'Enter', composing: true })
        .expectIgnored()
        .expectDefaultPrevented(false)
        .fire(composer(), 'keydown', { key: 'Enter', alt: true })
        .expectIgnored()
        .fire(composer(), 'keydown', { key: 'Enter' })
        .expectExact(Ask.make({ text: 'konnichiwa' }))
        .resolve(Ask, SideChatMessage.Failed({ message: 'no model is configured for the side chat' }))
    }),
  )

  it.effect('scene: the Ask button asks the typed question once', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SideChatNoDeps, {})
      s.resolve(LoadSideChat, loaded())
        .type(composer(), 'x')
        .click(button('Ask'))
        .expectExact(Ask.make({ text: 'x' }))
        .resolve(Ask, SideChatMessage.Failed({ message: 'no model is configured for the side chat' }))
    }),
  )
})
