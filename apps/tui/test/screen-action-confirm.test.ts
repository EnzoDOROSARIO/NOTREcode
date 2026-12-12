import { assert, describe, it } from '@effect/vitest'
import runsScreen from '@notrecode/runs/tui/runs'
import { type Model, type Msg, TuiModel } from '../src/app/model.ts'
import { step } from '../src/app/loop.ts'
import { ScreenRegistry } from '../src/app/screens/index.ts'

/**
 * An armed confirmation asks before a keystroke that cannot work: `/runs` keeps `x` on a settled run so the footer never
 * hides a key, and its input says why that row takes no cancel. Asking "x again to run it" first, then refusing, is a
 * question with one answer — the refusal belongs to the first press, where the person is still deciding.
 */

ScreenRegistry.remember(runsScreen)

type RunState = 'queued' | 'running' | 'waitingApproval' | 'waiting' | 'paused' | 'completed' | 'failed' | 'cancelled'

const run = (runId: string, state: RunState) => ({
  runId,
  kind: 'agent.turn',
  threadId: 'thread-1',
  state,
  reason: null,
  pendingApproval: null,
  pendingWait: null,
  createdAt: 1_796_000_000_000,
  updatedAt: 1_796_000_001_000,
})

/** The Runs screen open on the answer `runs.list` gave, its rows read through the update that answer takes. */
const opened = (state: RunState): Model => {
  const model: Model = {
    ...TuiModel.initial({ width: 100, height: 30, channel: 'local' }),
    overlay: {
      _tag: 'Screen',
      id: 'runs',
      index: 0,
      rowKey: null,
      section: 0,
      rows: [],
      confirming: null,
      error: '',
      loading: true,
      query: { text: '', caret: 0 },
      filtering: false,
    },
  }
  const loaded: Msg = { _tag: 'ScreenLoaded', at: 0, id: 'runs', query: '', output: [run('r1', state)] }
  return step(model, loaded, []).model
}

const press = (model: Model, text: string): Model => step(model, { _tag: 'Input', event: { _tag: 'Key', key: { id: 'char', text } } }, []).model

const overlay = (model: Model) => {
  if (model.overlay._tag !== 'Screen') throw new Error('the Runs screen is still open')
  return model.overlay
}

describe('a screen action that cannot run', () => {
  it('refuses on the first press, before it asks to confirm', () => {
    const asked = press(opened('completed'), 'x')
    assert.include(overlay(asked).error, 'nothing of it is still running')
    assert.isNull(overlay(asked).confirming, 'a settled run is never armed: nothing could run on the second press')
  })

  it('still asks first when the action would run', () => {
    const asked = press(opened('running'), 'x')
    assert.deepEqual(overlay(asked).confirming, { action: 'x', row: 'r1' })
    assert.equal(overlay(asked).error, '')
  })
})
