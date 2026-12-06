// @vitest-environment happy-dom
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { temporaryDatabase } from '@maocode/kernel-test/database'
import { Effect, Layer } from 'effect'
import { appeared } from './fixtures/appeared.ts'
import { pluginSlots } from './fixtures/plugin-slots.ts'

/**
 * The thread header's plugin bodies on the plugin UI API (`plans/30-effect-ui.md`, phase 2b): the watching chip, mounted as the page mounts them (`fixtures/plugin-slots.ts`); each plugin's own test asserts its
 * producer declares the module.
 */

const services = Layer.provideMerge(temporaryDatabase('thread-header-slots.db'), NodeServices.layer)

const watching = { slot: 'thread.header.actions', id: 'presence.watching', module: 'ui/watching.js' }

const watcher = (participant: string, name: string) => ({
  participant,
  kind: 'human',
  via: 'web',
  name,
  runId: null,
  focus: null,
  ageMillis: 1000,
  stale: false,
})

describe('the thread header bodies on Effect UI', () => {
  it.effect('the watching chip shows an avatar for each other person and opens who they are', () =>
    Effect.gen(function* () {
      const { mount } = yield* pluginSlots({
        plugin: 'presence',
        folder: 'plugins/presence',
        modules: [watching],
        fixtures: [
          {
            operation: 'presence.watch',
            reply: {
              ok: true,
              output: {
                watching: 3,
                watchers: [watcher('web-dev', 'Me'), watcher('human:bea', 'Bea Arthur'), watcher('human:cy', 'Cy')],
                heartbeatMillis: 600_000,
                self: { participant: 'web-dev', session: 'web-1' },
              },
            },
          },
        ],
      })
      const shown = yield* mount(watching, { threadId: 't-1' })
      // Owner round 40: an avatar per person, and the list button that opens who they are.
      const chip = yield* appeared(shown, '#presence-chip')
      assert.strictEqual(shown.querySelectorAll('[data-presence="avatars"] button[data-follow-avatar]').length, 2)
      assert.strictEqual(chip.getAttribute('aria-label'), '3 watching: Bea Arthur, Cy')
      if (chip instanceof HTMLElement) chip.click()
      yield* appeared(shown, 'ul[aria-label="Watching this thread"] li')
      assert.deepStrictEqual(
        [...shown.querySelectorAll('ul li span:nth-child(2)')].map(name => name.textContent),
        ['Bea Arthur', 'Cy'],
      )
    }).pipe(Effect.scoped, Effect.provide(services)),
  )
})
