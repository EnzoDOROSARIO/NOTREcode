import { assert, describe, it } from '@effect/vitest'
import { runConformance, type UiControllerFixture, type UiControllerSignals } from '@maocode/ui-control'
import { Deferred, Effect } from 'effect'
import { App, threadsApplication, type ShellMessage, type ShellModel } from '../src/web/main.ts'
import { shellActions } from '../src/web/shell-actions.ts'
import { webCommands } from '../src/web/ui-control/commands.ts'
import { makeWebUiController } from '../src/web/ui-control/controller.ts'
import { pageUrl } from './fixtures/url.ts'

/**
 * The page as a controller, held to the same nine checks as the reference: decode, authority, precondition, one revision
 * per applied call, a log a replay can write, and `settled()` that only resolves once the update drew the frame.
 *
 * The shell here is real where it matters -- the actions, their Messages and the Model are the page's -- and the update is
 * a small stand-in that applies the Messages these commands send, so a command's effect on the frame is the effect its
 * click has, not a value the test made up.
 */

/** The Messages the commands under test send, applied to the shell the way the page's own update applies them. */
const apply = (model: ShellModel, message: ShellMessage): ShellModel => {
  switch (message._tag) {
    case 'OpenedPalette':
      return { ...model, palette: { ...model.palette, open: true } }
    case 'DismissedOverlays':
      return { ...model, palette: { ...model.palette, open: false }, picker: { ...model.picker, open: false } }
    case 'OpenedSettings':
      return { ...model, settings: { ...model.settings, isOpen: true } }
    case 'ToggledSidebar':
      return { ...model, sidebarOpen: !model.sidebarOpen }
    default:
      return model
  }
}

/** A controller over one shell: `signals` turns the slow command's dispatch into work `settled()` has to wait for. */
const controller = (signals: UiControllerSignals): Effect.Effect<Awaited<ReturnType<typeof makeWebUiController>>> =>
  Effect.sync(() => {
    let model = threadsApplication.init(pageUrl()).model
    return { model: () => model, dispatch: (message: ShellMessage) => (model = apply(model, message)) }
  }).pipe(
    Effect.flatMap(shell =>
      makeWebUiController({
        model: shell.model,
        url: () => 'http://127.0.0.1:7340/threads',
        commands: () => webCommands(shellActions),
        action: name => shellActions.find(action => action.name === name),
        messages: App.Message,
        dispatch: messages =>
          Effect.gen(function* () {
            for (const message of messages) {
              // The slow command's work: the frame is not drawn until the gate opens.
              if (message._tag === 'OpenedSettings') {
                yield* Deferred.succeed(signals.started, undefined)
                yield* Deferred.await(signals.gate)
              }
              shell.dispatch(message)
            }
          }),
      }),
    ),
  )

const fixture: UiControllerFixture = {
  name: 'web',
  make: signals => controller(signals),
  // ⌘K: any caller, no precondition, and it opens an overlay the frame then shows.
  open: { id: 'page.palette.open', input: {}, decoded: {}, rejected: { query: 7 } },
  // A preference: a person chooses the theme, an agent may not.
  human: { id: 'page.theme.choose', input: { mode: 'dark' }, decoded: { mode: 'dark' }, rejected: { mode: 'purple' } },
  // Nothing is parked on a page that boots empty, so approving applies to no frame.
  guarded: { id: 'page.approval.approve', input: {}, decoded: {}, rejected: [] },
  // Opens Settings, whose dispatch waits for the gate: work `settled()` has to see.
  slow: { id: 'page.settings.open', input: {}, decoded: {}, rejected: 3 },
}

describe('the web surface as a controller', () => {
  const checks = runConformance(fixture)
  it.effect('passes every conformance check', () => Effect.andThen(checks, passed => Effect.sync(() => assert.deepEqual(passed, conformanceNames))))
  it.effect('answers a driver with the frame the update reached, and keeps the drafts out of it', () =>
    Effect.gen(function* () {
      const page = yield* controller({ started: yield* Deferred.make<void>(), gate: yield* Deferred.make<void>() })
      const opened = yield* page.run('page.palette.open', {}, { _tag: 'human' })
      yield* page.settled()
      assert.equal(opened.snapshot.revision, 1)
      assert.deepEqual(
        opened.snapshot.overlays.map(overlay => overlay.id),
        ['palette'],
      )
      assert.notInclude(JSON.stringify(opened.snapshot), 'draft')
    }),
  )
  it.effect('refuses what the page cannot do, and records the refusal for a replay', () =>
    Effect.gen(function* () {
      const page = yield* controller({ started: yield* Deferred.make<void>(), gate: yield* Deferred.make<void>() })
      const refused = yield* page.run('page.composer.send', {}, { _tag: 'human' }).pipe(Effect.flip)
      assert.equal(refused.code, 'precondition')
      assert.match(refused.message, /No thread tab is open/u)
      const records = yield* page.records()
      assert.deepEqual(
        records.map(record => `${record.seq}:${record.id}:${record.outcome}`),
        ['0:page.composer.send:refused'],
      )
    }),
  )
})

/** The kit's own list, in order: the page passes them all or this test names the one it failed. */
const conformanceNames = [
  'lists its commands with authority, preconditions and affected paths',
  'publishes a frame the snapshot contract accepts',
  'refuses an unknown id and leaves the frame alone',
  "decodes the input with the command's Schema",
  'refuses a command whose precondition is false, and says why',
  'refuses a human command for an agent caller',
  'raises the revision on a state change and leaves it alone on a refusal',
  'settles as a signal: after the work, without waiting on a clock',
  'records one entry per call, in order, for a replay',
]
