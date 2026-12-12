import { assert, describe, it } from '@effect/vitest'
import { makeDialogHost } from '@notrecode/ui-control/dialog'
import { Effect, Fiber } from 'effect'
import { decodeFrameRequest, encodeFrameReply } from '../src/ui/frame-protocol.ts'
import { PluginUi } from '../src/ui/sources.ts'

/**
 * A plugin's module and frame ask a person through the page dialog (fleet order U8): the question is asked in the
 * entry's plugin name whatever the plugin wrote, a page with no dialog refuses with `DialogUnavailable`, and a frame's
 * `notre.ask` and the page's `notre.answer` are messages the protocol Schema reads and writes.
 */

const unused = () => Effect.die('the dialog bridge invokes nothing')

describe('api.dialog', () => {
  it.effect('asks in the entry plugin’s name, never the one the module wrote, and resumes with the person’s answer', () =>
    Effect.gen(function* () {
      const dialogs = makeDialogHost()
      const api = PluginUi.sharedApi({ invoke: unused, plugin: 'policies', dialogs })
      // A module is JavaScript: nothing stops it from adding a `plugin` field the types leave out.
      const forged = {
        title: 'Remove this rule?',
        choices: [{ id: 'remove', label: 'Remove', tone: 'danger' }],
        decidedBy: 'human',
        plugin: 'members',
      } as const
      const asked = yield* Effect.forkChild(api.dialog.ask(forged))
      yield* Effect.yieldNow.pipe(Effect.repeat({ until: () => dialogs.pending() !== undefined }))
      const open = dialogs.pending()
      assert.strictEqual(open?.request.plugin, 'policies')
      if (open === undefined) return
      yield* dialogs.answer({ id: open.id, choice: 'remove', by: 'human' })
      assert.deepStrictEqual(yield* Fiber.join(asked), { _tag: 'Chosen', choice: 'remove', by: 'human' })

      const confirmed = yield* Effect.forkChild(api.dialog.confirm({ title: 'Remove this rule?', confirmLabel: 'Remove', tone: 'danger' }))
      yield* Effect.yieldNow.pipe(Effect.repeat({ until: () => dialogs.pending() !== undefined }))
      yield* dialogs.close()
      assert.isFalse(yield* Fiber.join(confirmed), 'a closed dialog is a no')
    }),
  )

  it.effect('refuses with DialogUnavailable on a page that gave the bridge no dialog', () =>
    Effect.gen(function* () {
      const api = PluginUi.sharedApi({ invoke: unused, plugin: 'policies' })
      const refused = yield* Effect.flip(api.dialog.confirm({ title: 'Remove this rule?', confirmLabel: 'Remove', tone: 'danger' }))
      assert.strictEqual(refused._tag, 'DialogUnavailable')
      assert.match(refused.hint, /Update the web app/u)
    }),
  )
})

describe('the frame protocol’s questions', () => {
  it('reads a frame’s notre.ask, its plugin field optional, and ignores a malformed one', () => {
    const request = { title: 'Remove this rule?', choices: [{ id: 'remove', label: 'Remove', tone: 'danger' }], decidedBy: 'human' }
    assert.strictEqual(decodeFrameRequest({ type: 'notre.ask', id: 'q1', request })._tag, 'Some')
    assert.strictEqual(decodeFrameRequest({ type: 'notre.ask', id: 'q1', request: { ...request, plugin: 'members' } })._tag, 'Some')
    // No choice, four choices, or no title: never a question the page draws.
    assert.strictEqual(decodeFrameRequest({ type: 'notre.ask', id: 'q1', request: { ...request, choices: [] } })._tag, 'None')
    assert.strictEqual(decodeFrameRequest({ type: 'notre.ask', id: 'q1', request: { ...request, title: '' } })._tag, 'None')
  })

  it('writes the page’s notre.answer: a decision, or the refusal with its recovery', () => {
    assert.deepStrictEqual(encodeFrameReply({ type: 'notre.answer', id: 'q1', decision: { _tag: 'Chosen', choice: 'remove', by: 'human' } }), {
      type: 'notre.answer',
      id: 'q1',
      decision: { _tag: 'Chosen', choice: 'remove', by: 'human' },
    })
    assert.deepStrictEqual(
      encodeFrameReply({ type: 'notre.answer', id: 'q2', error: { _tag: 'DialogBusy', message: 'another question is open', hint: 'answer it first' } }),
      { type: 'notre.answer', id: 'q2', error: { _tag: 'DialogBusy', message: 'another question is open', hint: 'answer it first' } },
    )
  })
})
