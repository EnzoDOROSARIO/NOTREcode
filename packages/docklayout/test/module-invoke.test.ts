import { describe, expect, it } from '@effect/vitest'
import type { UiContribution } from '@notrecode/runtime-contracts/ui'
import type { PanelKind, SlotItem } from '../src/ui/body.ts'
import { decodeFrameRequest, encodeFrameReply } from '../src/ui/frame-protocol.ts'

/**
 * The two halves of the plugin UI seam that are checked by a Schema rather than by convention: the frames' message
 * protocol (`ui/frame-protocol.ts`) and the registry's kinds and items, derived from the `ui.contributions` contract so
 * a field added there reaches the layout without an edit in `ui/sources.ts`.
 */

const theme = { scheme: 'dark', name: 'nord', tokens: { '--notre-color-fg': '#fff' } }

describe('the frame protocol', () => {
  it('encodes a reply the frame reads: the page input, a theme change, and a call answered either way', () => {
    expect(encodeFrameReply({ type: 'notre.init', input: { topic: 'roadmap' }, theme })).toEqual({
      type: 'notre.init',
      input: { topic: 'roadmap' },
      theme,
    })
    expect(encodeFrameReply({ type: 'notre.theme', theme })).toEqual({ type: 'notre.theme', theme })
    expect(encodeFrameReply({ type: 'notre.result', id: 'r1', ok: true, output: { presets: [] } })).toEqual({
      type: 'notre.result',
      id: 'r1',
      ok: true,
      output: { presets: [] },
    })
    expect(encodeFrameReply({ type: 'notre.result', id: 'r2', ok: false, error: { message: 'refused', hint: 'grant it' } })).toEqual({
      type: 'notre.result',
      id: 'r2',
      ok: false,
      error: { message: 'refused', hint: 'grant it' },
    })
  })

  it('rejects a successful result with no output, in the type and at the wire', () => {
    // @ts-expect-error -- `ok: true` without its output is not a reply: the frame would read `undefined` as the answer.
    expect(() => encodeFrameReply({ type: 'notre.result', id: 'r1', ok: true })).toThrow()
  })

  it('reads what a frame may send and ignores anything else', () => {
    expect(decodeFrameRequest({ type: 'notre.ready' })).toMatchObject({ _tag: 'Some', value: { type: 'notre.ready' } })
    expect(decodeFrameRequest({ type: 'notre.invoke', id: 'r1', operation: 'threads.list', input: {} })).toMatchObject({
      _tag: 'Some',
      value: { type: 'notre.invoke', id: 'r1', operation: 'threads.list', input: {} },
    })
    expect(decodeFrameRequest({ type: 'notre.invoke' })).toMatchObject({ _tag: 'None' })
    expect(decodeFrameRequest({ type: 'notre.result', id: 'r1' })).toMatchObject({ _tag: 'None' })
    expect(decodeFrameRequest('notre.ready')).toMatchObject({ _tag: 'None' })
  })
})

describe('the registry of contributions', () => {
  it('carries every field of the contribution contract, so a new one needs no list here', () => {
    // A kind is its contract entry, minus where its code comes from and its tag, plus its lazy body: the proof is that
    // an entry (which has no `body`) is a registry kind. A field dropped from the derivation fails to compile.
    const kind = (entry: Extract<UiContribution, { readonly _tag: 'PanelKind' }>): Omit<PanelKind, 'body'> => entry
    const item = (entry: Extract<UiContribution, { readonly _tag: 'SlotItem' }>): Omit<SlotItem, 'body'> => entry
    expect(kind).toBeTypeOf('function')
    expect(item).toBeTypeOf('function')
  })
})
