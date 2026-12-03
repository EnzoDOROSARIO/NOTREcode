// @vitest-environment happy-dom
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Layer } from 'effect'
import { SceneKernel } from '../../../tooling/ui-scenes/kernel.ts'
import { KernelClient } from '../src/web/kernel-client.ts'
import { ChipCaret, bindChips } from '../src/web/views/mention-overlay.ts'
import { Timeline, TimelineEvents, TimelineMessage } from '../src/web/views/timeline-component.ts'
import { type TimelineFacts, timelineChannels } from '../src/web/views/timeline-facts.ts'
import { appeared } from './fixtures/appeared.ts'

/**
 * The owner's round 11: a picked `@` reference reads as a chip (DSH's), not as `@thread:<uuid>`. The field keeps the
 * token (the wire format), so these cases prove the caret rules on the text, the chips a composer draws over its field
 * from what the kernel answers, and the chips a sent message draws. The browser proof is `mention-chips.system.test.ts`.
 */

const draft = 'see @thread:t2 and @agent:vibe then @file:.agents/skills/animate/PROVENANCE.md and @thread:gone ok'
const at = (token: string) => draft.indexOf(token)

describe('a chip is one character for the caret', () => {
  it('Backspace after a chip and Delete before it remove the whole token', () => {
    const end = at('@agent:vibe') + '@agent:vibe'.length
    assert.deepStrictEqual(ChipCaret.removed({ value: draft, caret: end, key: 'Backspace' }), [at('@agent:vibe'), end])
    assert.deepStrictEqual(ChipCaret.removed({ value: draft, caret: at('@agent:vibe'), key: 'Delete' }), [at('@agent:vibe'), end])
    // Anywhere else the keys edit one character, as always.
    assert.isNull(ChipCaret.removed({ value: draft, caret: end + 1, key: 'Backspace' }))
    assert.isNull(ChipCaret.removed({ value: draft, caret: 2, key: 'Delete' }))
  })

  it('Backspace at the end of a draft takes a picked chip with the space the pick wrote after it', () => {
    assert.deepStrictEqual(ChipCaret.removed({ value: 'ask @agent:vibe ', caret: 16, key: 'Backspace' }), [4, 16])
    assert.isNull(ChipCaret.removed({ value: 'ask @agent:vibe  ', caret: 17, key: 'Backspace' }))
  })

  it('the arrows step over a chip, and a caret that lands inside one moves to its nearer edge', () => {
    const start = at('@thread:t2')
    const end = start + '@thread:t2'.length
    assert.strictEqual(ChipCaret.stepped({ value: draft, caret: end, key: 'ArrowLeft' }), start)
    assert.strictEqual(ChipCaret.stepped({ value: draft, caret: start, key: 'ArrowRight' }), end)
    assert.isNull(ChipCaret.stepped({ value: draft, caret: end + 1, key: 'ArrowLeft' }))
    assert.deepStrictEqual(ChipCaret.snapped({ value: draft, start: start + 2, end: start + 2 }), [start, start])
    assert.deepStrictEqual(ChipCaret.snapped({ value: draft, start: end - 2, end: end - 2 }), [end, end])
    // A selection that starts or ends inside a chip grows to hold it whole.
    assert.deepStrictEqual(ChipCaret.snapped({ value: draft, start: 1, end: start + 3 }), [1, end])
  })

  it('a token the draft ends on is still being typed: it stays text until something follows it', () => {
    assert.deepStrictEqual(ChipCaret.spans('ask @agent:vi'), [])
    assert.strictEqual(ChipCaret.spans('ask @agent:vibe ').length, 1)
  })
})

const thread = (id: string, title: string) => ({
  id,
  title,
  project: null,
  createdBy: { id: 'local', kind: 'human', installation: null },
  createdAt: 1,
  updatedAt: 2,
  archivedAt: null,
  forkedFrom: null,
  importedFrom: null,
})

const agent = {
  id: 'vibe',
  name: 'Vibe',
  glyph: 'pen',
  tone: 2,
  description: 'Writes the code',
  model: null,
  systemPrompt: '',
  tools: [],
  approvalMode: 'inherit',
  maxSteps: 10,
  isDefault: false,
}

describe('the composer draws its references as chips over its field', () => {
  it.effect('each chip says what it names, an unknown one shows its raw id, and the field keeps the tokens', () =>
    Effect.gen(function* () {
      const scene = yield* SceneKernel.make({
        scene: 'mention-chips',
        fixtures: [{ operation: 'agents.list', reply: { ok: true, output: [agent] } }],
        call: operation => (operation === 'threads.get' ? { ok: true, output: thread('t2', 'Fix the login flow') } : undefined),
      })
      const form = yield* Effect.acquireRelease(
        Effect.sync(() => document.body.appendChild(document.createElement('form'))),
        created => Effect.sync(() => created.remove()),
      )
      const layer = form.appendChild(document.createElement('div'))
      const field = form.appendChild(document.createElement('textarea'))
      field.value = 'see @thread:t2 and @agent:vibe then @file:.agents/skills/animate/PROVENANCE.md ok'
      yield* bindChips({ field, layer }).pipe(Effect.provide(Layer.succeed(KernelClient, KernelClient.of(scene.client))), Effect.forkScoped)

      // The file needs no read: its chip is there at once, with the basename, its folder and the path as its tooltip.
      const file = yield* appeared(layer, '[data-mention-chip="file"]')
      assert.match(file.textContent ?? '', /PROVENANCE\.md\.agents\/skills\/animate$/u)
      assert.strictEqual(file.getAttribute('data-tip'), '.agents/skills/animate/PROVENANCE.md')
      assert.strictEqual(field.dataset['chips'], 'true', 'the field shows its caret; the mirror shows the text')
      // The reads answer: the thread's title, the agent's name on its tile.
      // The thread's short id fills the room its token leaves after the title, muted.
      const named = yield* appeared(layer, '[data-mention-chip="thread"][data-state="known"]', /Fix the login flowt2$/u)
      assert.deepStrictEqual(
        [...(named.querySelector('[data-part="chip-cover"]')?.children ?? [])].slice(1).map(node => node.textContent),
        ['Fix the login flow', 't2'],
      )
      yield* appeared(layer, '[data-mention-chip="agent"][data-state="known"]', /Vibe$/u)
      assert.strictEqual(field.value, 'see @thread:t2 and @agent:vibe then @file:.agents/skills/animate/PROVENANCE.md ok', 'the wire format is unchanged')

      // Backspace right after a chip selects its token, which the field's own deletion then removes whole.
      const end = field.value.indexOf('@agent:vibe') + '@agent:vibe'.length
      field.setSelectionRange(end, end)
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true }))
      assert.deepStrictEqual([field.selectionStart, field.selectionEnd], [field.value.indexOf('@agent:vibe'), end])
      // ArrowLeft beside a chip steps over it.
      field.setSelectionRange(end, end)
      const left = new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true })
      field.dispatchEvent(left)
      assert.isTrue(left.defaultPrevented)
      assert.deepStrictEqual([field.selectionStart, field.selectionEnd], [field.value.indexOf('@agent:vibe'), field.value.indexOf('@agent:vibe')])

      // A thread nobody answers for is a muted chip with its raw id; a draft with no chip leaves the field as it was.
      const refused = yield* SceneKernel.make({ scene: 'mention-chips-unknown', fixtures: [] })
      const other = form.appendChild(document.createElement('div'))
      const second = form.appendChild(document.createElement('textarea'))
      second.value = 'ask @thread:gone-thread-id now'
      yield* bindChips({ field: second, layer: other }).pipe(Effect.provide(Layer.succeed(KernelClient, KernelClient.of(refused.client))), Effect.forkScoped)
      yield* appeared(other, '[data-mention-chip="thread"][data-state="unknown"]', /gone-thread-id$/u)
      second.value = 'plain words'
      second.dispatchEvent(new Event('input'))
      assert.isUndefined(second.dataset['chips'])
      assert.strictEqual(other.childNodes.length, 0)
    }).pipe(Effect.scoped),
  )
})

const facts = (text: string): TimelineFacts => ({
  scope: '',
  threadId: 't1',
  items: [{ _tag: 'User', key: 'm1:0', messageId: 'm1', author: undefined, authorName: undefined, text, steer: undefined, files: [], quotes: [], at: 0 }],
  earlier: false,
  expanded: [],
  thumbs: {},
  unreadable: {},
})

describe('a sent message draws the chips the composer drew', () => {
  it.effect('the labels arrive and redraw the chips; a thread chip opens that thread', () =>
    Effect.gen(function* () {
      timelineChannels.of('t-chips').publish(facts('compare @thread:t2 with @file:src/main.ts and @agent:vibe'))
      const s = yield* HtmlScene.make(Timeline, { panel: 't-chips' })
      s.expect(Locator.attr('data-mention-chip', 'file')).toHaveText('main.tssrc')
      s.expect(Locator.attr('data-mention-chip', 'thread')).toHaveAttribute('data-state', 'pending')
      s.subscription(
        'mention-labels::thread::t2 agent::vibe',
        TimelineMessage.LabeledMentions({
          labels: {
            'thread:t2': { found: true, label: 'Fix the login flow', glyph: '', tone: null },
            'agent:vibe': { found: true, label: 'Vibe', glyph: 'pen', tone: 2 },
          },
        }),
      )
      s.expect(Locator.attr('data-mention-chip', 'thread')).toHaveText('Fix the login flow')
      s.expect(Locator.attr('data-mention-chip', 'agent')).toHaveText('Vibe')
      s.expect(Locator.attr('data-turn', 'user')).toHaveText(/^compare Fix the login flow with main\.tssrc and Vibe/u)
      s.click(Locator.attr('data-mention-chip', 'thread')).emitted(TimelineEvents.OpenedPanel({ kind: 'thread', params: { threadId: 't2' } }))
    }),
  )
})
