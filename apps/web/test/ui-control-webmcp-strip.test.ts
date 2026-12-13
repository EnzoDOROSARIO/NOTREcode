// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import type { UiSnapshot } from '@notrecode/ui-control'
import { Effect } from 'effect'
import { type ShellModel, ShellMessage } from '../src/web/shell/shell-model.ts'
import { pageActions } from '../src/web/shell-actions.ts'
import { WebCommands } from '../src/web/ui-control/commands.ts'
import { makeWebUiController } from '../src/web/ui-control/controller.ts'
import { WebItems, webPlaceOf, webUiSnapshot } from '../src/web/ui-control/snapshot.ts'
import { bootModel, shellUpdate } from './fixtures/shell-root.ts'

/**
 * The WebMCP strip's own controls as page commands (golden rule 12): Hide, Show and the chip's menu move shell state a
 * driver reads from the frame, so a paired agent can fold the strip away; Revoke is the person's decision, so an agent
 * cannot end a pairing a person made.
 */

const place = webPlaceOf('http://127.0.0.1:7340/threads?thread=t1')

/** The shell with this tab paired for WebMCP: the strip is on screen. */
const paired = (): ShellModel => ({
  ...bootModel(),
  webmcpRequested: true,
  webmcpPairing: { id: 'pair-1', origin: 'http://127.0.0.1:7340', participant: 'notre' },
  webmcpError: '',
})

const rowsOf = (snapshot: UiSnapshot, id: string) => snapshot.items.filter(item => item.list === WebItems.webmcp && item.id === id)

const selectedOf = (snapshot: UiSnapshot, id: string): ReadonlyArray<boolean | undefined> => rowsOf(snapshot, id).map(item => item.selected)

/** A controller over one model, the page's own update applying the Messages its actions send. */
const driver = (start: ShellModel) =>
  Effect.gen(function* () {
    const update = shellUpdate()
    let model = start
    const controller = yield* makeWebUiController({
      model: () => model,
      url: () => 'http://127.0.0.1:7340/threads?thread=t1',
      commands: () => WebCommands.of(pageActions()),
      action: name => pageActions().find(action => action.name === name),
      messages: ShellMessage,
      dispatch: messages =>
        Effect.sync(() => {
          for (const message of messages) model = update.update(model, message).model
        }),
    })

    return { controller, model: () => model }
  })

describe('the WebMCP strip’s own controls as commands', () => {
  it('declares Hide, Show and the chip’s menu for a driver, and Revoke for a person only', () => {
    const byId = new Map(WebCommands.of(pageActions()).map(command => [command.id, command]))
    for (const name of ['webmcp.hide', 'webmcp.show', 'webmcp.menu']) assert.equal(byId.get(WebCommands.id(name))?.authority, 'any', `${name} is a page tool`)
    // Revoke ends the pairing a person made: an agent never answers that.
    assert.equal(byId.get(WebCommands.id('webmcp.end'))?.authority, 'human')
    for (const name of ['webmcp.hide', 'webmcp.show', 'webmcp.menu', 'webmcp.end'])
      assert.deepEqual(byId.get(WebCommands.id(name))?.affects, [`items.${WebItems.webmcp}`], name)
  })

  it('lists the strip’s hidden and menu state as rows of the frame, and only while a pairing is asked for', () => {
    const idle = webUiSnapshot(bootModel(), place, 1)
    assert.deepEqual(
      idle.items.filter(item => item.list === WebItems.webmcp),
      [],
      'no strip, no rows',
    )
    const strip = webUiSnapshot(paired(), place, 1)
    assert.deepEqual(
      strip.items.filter(item => item.list === WebItems.webmcp).map(item => `${item.id}:${String(item.selected)}`),
      ['hidden:false', 'menu:false'],
    )
  })

  it.effect('hides the strip for an agent, opens its menu, and shows it again', () =>
    Effect.gen(function* () {
      const page = yield* driver(paired())
      const hidden = yield* page.controller.run('page.webmcp.hide', {}, { _tag: 'agent', name: 'webmcp' })
      assert.isTrue(page.model().webmcpHidden)
      assert.deepEqual(selectedOf(hidden.snapshot, 'hidden'), [true])
      const opened = yield* page.controller.run('page.webmcp.menu', {}, { _tag: 'agent', name: 'webmcp' })
      assert.deepEqual(selectedOf(opened.snapshot, 'menu'), [true])
      // Show is one press, not a toggle: the menu closes with the row it belongs to.
      const shown = yield* page.controller.run('page.webmcp.show', {}, { _tag: 'human' })
      assert.isFalse(page.model().webmcpHidden)
      assert.isFalse(page.model().webmcpMenuOpen)
      assert.deepEqual(selectedOf(shown.snapshot, 'hidden'), [false])
      assert.deepEqual(selectedOf(shown.snapshot, 'menu'), [false])
    }),
  )

  it.effect('refuses Revoke to an agent and ends the pairing for a person', () =>
    Effect.gen(function* () {
      const page = yield* driver(paired())
      const refused = yield* page.controller.run('page.webmcp.end', {}, { _tag: 'agent', name: 'webmcp' }).pipe(Effect.flip)
      assert.equal(refused.code, 'authority')
      assert.isTrue(page.model().webmcpRequested, 'the pairing is still there')
      const ended = yield* page.controller.run('page.webmcp.end', {}, { _tag: 'human' })
      assert.isFalse(page.model().webmcpRequested)
      assert.isNull(page.model().webmcpPairing)
      assert.deepEqual(
        ended.snapshot.items.filter(item => item.list === WebItems.webmcp),
        [],
        'the strip left with the pairing',
      )
    }),
  )

  it.effect('turns auto-pair off for a person only: the pairing ends and the page does not pair itself again', () =>
    Effect.gen(function* () {
      const byId = new Map(WebCommands.of(pageActions()).map(command => [command.id, command]))
      assert.equal(byId.get(WebCommands.id('webmcp.autopair.off'))?.authority, 'human', 'it writes a setting')
      const page = yield* driver({ ...paired(), webmcpAuto: 'pairing', webmcpHidden: true })
      const refused = yield* page.controller.run('page.webmcp.autopair.off', {}, { _tag: 'agent', name: 'webmcp' }).pipe(Effect.flip)
      assert.equal(refused.code, 'authority')
      yield* page.controller.run('page.webmcp.autopair.off', {}, { _tag: 'human' })
      assert.isFalse(page.model().webmcpRequested)
      assert.isNull(page.model().webmcpPairing)
      assert.equal(page.model().webmcpAuto, 'off')
    }),
  )

  it.effect('refuses every strip control while nothing is paired, naming the pairing step', () =>
    Effect.gen(function* () {
      const page = yield* driver(bootModel())
      for (const name of ['webmcp.hide', 'webmcp.show', 'webmcp.menu', 'webmcp.end', 'webmcp.autopair.off']) {
        const refused = yield* page.controller.run(WebCommands.id(name), {}, { _tag: 'human' }).pipe(Effect.flip)
        assert.equal(refused.code, 'precondition', name)
        assert.include(refused.message, 'not paired for WebMCP', name)
      }
    }),
  )
})
