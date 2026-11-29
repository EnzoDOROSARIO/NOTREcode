import { assert, describe, it } from '@effect/vitest'
import type { Thread } from '@maocode/threads/contracts'
import type { UiCaller } from '@maocode/ui-control'
import { Effect } from 'effect'
import type { KeyPress } from '../src/input/keys.ts'
import { KeyHelp } from '../src/app/key-help.ts'
import { step } from '../src/app/loop.ts'
import { type Model, type Msg, TuiModel } from '../src/app/model.ts'
import { TuiControl } from '../src/app/ui-control.ts'

/**
 * The keys run through the terminal's `UiController` (golden rule 12): every key the keys page advertises resolves to a
 * command id -- the same id `tui.call` runs -- and a press draws the frame that call draws. A key bound in
 * `key-help.ts` with no command fails here and names itself, so the keys and the calls cannot drift apart.
 */

const human: UiCaller = { _tag: 'human' }
const paired: UiCaller = { _tag: 'agent', name: 'tui-mcp' }

const thread = (id: string, title: string): Thread => ({
  id,
  title,
  project: null,
  createdBy: { id: 'local', kind: 'human', installation: null },
  createdAt: 0,
  updatedAt: 0,
  archivedAt: null,
  forkedFrom: null,
  importedFrom: null,
})

/** The terminal, booted on a thread list: no overlay, the composer empty, so every key acts on the thread. */
const boot = (): Model => ({
  ...TuiModel.initial({ width: 80, height: 24, channel: 'local' }),
  threads: [thread('t1', 'Fix the flaky watcher test'), thread('t2', 'Port the inbox to the TUI')],
  selected: 't1',
})

/** One press, from the spelling the keys page uses: a `KeyPress` id, or the text of a printable press. */
const press = (spelling: string): KeyPress => (spelling.length === 1 ? { id: 'char', text: spelling } : { id: spelling, text: '' })

const keyOf = (key: KeyPress): Msg => ({ _tag: 'Input', event: { _tag: 'Key', key } })

describe('the terminal keys are commands', () => {
  it('resolves every key the keys page advertises to a command id', () => {
    const bound = TuiControl.keys.flatMap(entry => entry.binding.help.map(row => row.spelling))
    const unbound = KeyHelp.global.map(row => row.keys).filter(spelling => !bound.includes(spelling))
    assert.deepEqual(unbound, [], `the keys page advertises keys no command answers: ${unbound.join(', ')}`)
    assert.isAbove(bound.length, 0)
  })

  it('binds each press to exactly one command, and each binding to a command this terminal registers', () => {
    const model = boot()
    const registered = [...TuiControl.commands().map(binding => binding.command.id), ...TuiControl.keys.map(entry => entry.command.command.id)]
    for (const entry of TuiControl.keys) {
      assert.include(registered, entry.command.command.id, `\`${entry.command.command.id}\` is bound to a key but not registered`)
      for (const spelling of entry.binding.keys) {
        const routed = TuiControl.keyPress(model, press(spelling))
        assert.equal(routed?.id, entry.command.command.id, `${spelling} does not resolve to ${entry.command.command.id}`)
      }
    }
  })

  it('draws the keys page from the command table, so a press with no command cannot be advertised', () => {
    assert.deepEqual(
      KeyHelp.global,
      TuiControl.keys.flatMap(entry => entry.binding.help.map(row => ({ keys: row.spelling, what: row.what }))),
    )
  })

  it.effect('draws the same frame for a log of presses and a log of the calls they resolve to', () =>
    Effect.gen(function* () {
      for (const entry of TuiControl.keys) {
        for (const spelling of entry.binding.keys) {
          const key = press(spelling)
          const pressed = step(boot(), keyOf(key), []).model
          const routed = TuiControl.keyPress(boot(), key)
          assert.isDefined(routed, `${spelling} is advertised and resolves to no command`)
          if (routed === undefined) continue
          let model = boot()
          const terminal = yield* TuiControl.make({
            model: () => model,
            commands: TuiControl.commands,
            dispatch: messages =>
              Effect.sync(() => {
                for (const message of messages) model = step(model, message, []).model
              }),
          })
          const called = yield* terminal.run(routed.id, routed.input, human)
          assert.deepEqual(called.snapshot, TuiControl.snapshot(pressed, called.snapshot.revision), `${spelling} and \`${routed.id}\` draw different frames`)
        }
      }
    }),
  )

  it.effect('refuses a paired agent every press, so the keys stay the person’s', () =>
    Effect.gen(function* () {
      let model = boot()
      const terminal = yield* TuiControl.make({
        model: () => model,
        commands: TuiControl.commands,
        dispatch: messages =>
          Effect.sync(() => {
            for (const message of messages) model = step(model, message, []).model
          }),
      })
      // A key that is a command of its own is a person's: an agent gets `authority`, never the keys of the terminal.
      const own = TuiControl.keys.map(entry => entry.command.command).filter(command => command.authority === 'human')
      assert.isAbove(own.length, 0)
      for (const command of own) {
        const refused = yield* terminal.run(command.id, { key: 'ctrl+p', text: '' }, paired).pipe(Effect.flip)
        assert.equal(refused.code, 'authority', `\`${command.id}\` was handed to an agent`)
      }
      // And opening the palette, which a person's ctrl+p does, is one of them.
      assert.include(
        own.map(command => command.id),
        'tui.key.palette',
      )
    }),
  )
})
