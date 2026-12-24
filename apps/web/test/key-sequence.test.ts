import { assert, describe, it } from '@effect/vitest'
import type { UiSnapshot } from '@notrecode/ui-control'
import { WebCommands } from '../src/web/ui-control/commands.ts'
import { WebKeys } from '../src/web/ui-control/key-bindings.ts'
import { type SequenceState, sequenceIdle, sequenceKeys, sequenceStep, sequenceWindowMs } from '../src/web/shell/key-sequence.ts'

/**
 * Two-key "go to" sequences (VISION §10.24): `G` then `N` starts a thread, `G` then `S` opens Settings. The fold is pure
 * and the window is the events' own `timeStamp`, so these cases drive numbers instead of waiting: a sequence that needed
 * a timer to be tested would wake up in the page.
 */

const step = (state: SequenceState, key: string, at: number, plain = true) => sequenceStep({ state, key, at, plain })

/** The frame a key resolves on: the two sequences carry no `when`, so the frame says nothing about them. */
const frame = (): UiSnapshot => ({
  revision: 0,
  surface: 'web',
  place: { _tag: 'web', url: 'http://127.0.0.1:7340/', route: '' },
  overlays: [],
  focus: null,
  items: [],
  composerLength: 0,
  islands: {},
})

describe('the go-to key sequences', () => {
  it('folds G then N inside the window into one sequence, and hands it to the page as a key', () => {
    const first = step(sequenceIdle, 'g', 0)
    assert.deepEqual(first, { state: { prefix: 'G', at: 0 }, keys: undefined })
    assert.deepEqual(step(first.state, 'n', 400), { state: sequenceIdle, keys: 'G N' })
    // A capital `G` starts the same sequence: the shift that produced it is not a modifier the shell reads.
    assert.deepEqual(step(step(sequenceIdle, 'G', 0).state, 'N', 10), { state: sequenceIdle, keys: 'G N' })
    assert.deepEqual(step(step(sequenceIdle, 'g', 0).state, 's', sequenceWindowMs), { state: sequenceIdle, keys: 'G S' })
  })

  it('drops a second key that arrives after the window', () => {
    const first = step(sequenceIdle, 'g', 0)
    assert.deepEqual(step(first.state, 'n', 2000), { state: sequenceIdle, keys: undefined })
    // The late key is not a sequence, and it does not start one either: the frame is idle again.
    assert.deepEqual(step(first.state, 'g', 2000), { state: { prefix: 'G', at: 2000 }, keys: undefined })
  })

  it('never fires inside a field or with a modifier held: typing "gn" stays text', () => {
    assert.deepEqual(sequenceStep({ state: sequenceIdle, key: 'g', at: 0, plain: false }), { state: sequenceIdle, keys: undefined })
    const first = step(sequenceIdle, 'g', 0)
    assert.deepEqual(sequenceStep({ state: first.state, key: 'n', at: 400, plain: false }), { state: sequenceIdle, keys: undefined })
  })

  it('drops a second key no sequence names, and does not start over from it', () => {
    const first = step(sequenceIdle, 'g', 0)
    assert.deepEqual(step(first.state, 'x', 100), { state: sequenceIdle, keys: undefined })
    assert.deepEqual(step(sequenceIdle, 'n', 200), { state: sequenceIdle, keys: undefined })
  })

  it('restarts the prefix on a second G, so G G S is still one sequence', () => {
    const first = step(sequenceIdle, 'g', 0)
    const second = step(first.state, 'g', 400)
    assert.deepEqual(second, { state: { prefix: 'G', at: 400 }, keys: undefined })
    assert.deepEqual(step(second.state, 's', 500), { state: sequenceIdle, keys: 'G S' })
  })

  it('names the sequences the page binds, and each runs one page command', () => {
    assert.equal(WebCommands.key({ snapshot: frame(), keys: 'G N', actions: [] })?.command, WebCommands.id('thread.new'))
    assert.equal(WebCommands.key({ snapshot: frame(), keys: 'G S', actions: [] })?.command, WebCommands.id('settings.open'))
    assert.equal(WebCommands.key({ snapshot: frame(), keys: 'G M', actions: [] })?.command, WebCommands.id('thread.messages'))
    // Every sequence the module can complete has a binding: a fold that can produce `G X` with nothing bound is a key
    // the person presses and nothing answers.
    for (const key of sequenceKeys) assert.isDefined(WebCommands.key({ snapshot: frame(), keys: `G ${key}`, actions: [] }), `G ${key} is bound to a command`)
  })
})

/** A plugin page command's keys (additions A3): a chord read from the physical key, a `G` sequence the plugin adds. */
describe("a plugin's keys", () => {
  const press = (over: Partial<Parameters<typeof WebKeys.chordOf>[0]>) => ({
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    code: 'KeyD',
    ...over,
  })

  it('names a chord holding Mod or Alt in the shell grammar, from the physical key', () => {
    assert.strictEqual(WebKeys.chordOf(press({ metaKey: true, shiftKey: true })), 'Mod+Shift+D')
    assert.strictEqual(WebKeys.chordOf(press({ ctrlKey: true })), 'Mod+D')
    assert.strictEqual(WebKeys.chordOf(press({ altKey: true, code: 'Digit1' })), 'Alt+1')
    assert.isUndefined(WebKeys.chordOf(press({ shiftKey: true })), 'Shift alone types a capital')
    assert.isUndefined(WebKeys.chordOf(press({ metaKey: true, code: 'Enter' })))
  })

  it('completes a G sequence on a second key a plugin adds', () => {
    const started = sequenceStep({ state: sequenceIdle, key: 'g', at: 0, plain: true })
    assert.strictEqual(sequenceStep({ state: started.state, key: 'b', at: 10, plain: true }).keys, undefined)
    assert.strictEqual(sequenceStep({ state: started.state, key: 'b', at: 10, plain: true, seconds: [...sequenceKeys, 'B'] }).keys, 'G B')
  })
})
