// @vitest-environment happy-dom
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Layer } from 'effect'
import { SceneKernel } from '../../../tooling/ui-scenes/kernel.ts'
import { KernelClient } from '../src/web/kernel-client.ts'
import { ChipCaret, bindChips } from '../src/web/views/mention-overlay.ts'
import type { MentionLabel } from '../src/web/views/mention-chips.ts'
import { MentionCards, Timeline, TimelineMessage } from '../src/web/views/timeline-component.ts'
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

/** The sources the plugins declare (threads, agent-loop, skills, tools-core): what `ui.contributions` answers the page. */
const sources = [
  {
    _tag: 'MentionSource',
    plugin: 'threads',
    id: 'threads.threads',
    kind: 'thread',
    title: 'Threads and files',
    icon: 'chat',
    rank: 20,
    operation: 'threads.list',
    input: {},
    target: 'id',
    chip: {
      read: { operation: 'threads.get', input: { thread: '{target}' } },
      label: ['{title}'],
      card: ['{project|tail}', 'Updated {updatedAt|ago}'],
      open: { command: 'page.thread.open', input: { threadId: '{target}', newTab: true } },
    },
  },
  {
    _tag: 'MentionSource',
    plugin: 'agent-loop',
    id: 'agent-loop.agents',
    kind: 'agent',
    title: 'Agents',
    icon: 'bot',
    rank: 40,
    operation: 'agents.list',
    input: {},
    target: 'id',
    chip: { read: { operation: 'agents.list', input: {}, match: 'id' }, label: ['{name}', '{id}'], prefix: '@', card: ['{description}'], tone: 'tone' },
  },
  {
    _tag: 'MentionSource',
    plugin: 'skills',
    id: 'skills.skills',
    kind: 'skill',
    title: 'Skills',
    icon: 'skill',
    rank: 10,
    operation: 'skills.list',
    input: {},
    target: 'name',
    chip: { read: { operation: 'skills.list', input: {}, match: 'name' }, prefix: '/', card: ['{description}'] },
  },
  {
    _tag: 'MentionSource',
    plugin: 'tools-core',
    id: 'tools-core.files',
    kind: 'file',
    title: 'Threads and files',
    icon: 'file',
    rank: 30,
    operation: 'fs.mentions',
    input: {},
    layout: 'paths',
    chip: { label: ['{target|name}'], card: ['{target}'] },
  },
]

describe('the composer draws its references over its field', () => {
  it.effect('each reference reads as its plugin declares; an undeclared kind stays text; the field keeps the tokens', () =>
    Effect.gen(function* () {
      const scene = yield* SceneKernel.make({
        scene: 'mention-chips',
        fixtures: [
          { operation: 'ui.contributions', reply: { ok: true, output: sources } },
          { operation: 'agents.list', reply: { ok: true, output: [agent] } },
        ],
        call: operation => (operation === 'threads.get' ? { ok: true, output: thread('t2', 'Fix the login flow') } : undefined),
      })
      const form = yield* Effect.acquireRelease(
        Effect.sync(() => document.body.appendChild(document.createElement('form'))),
        created => Effect.sync(() => created.remove()),
      )
      const layer = form.appendChild(document.createElement('div'))
      const field = form.appendChild(document.createElement('textarea'))
      field.value = 'see @thread:t2 and @agent:vibe then @file:.agents/skills/animate/PROVENANCE.md or @nope:x ok'
      yield* bindChips({ field, layer }).pipe(Effect.provide(Layer.succeed(KernelClient, KernelClient.of(scene.client))), Effect.forkScoped)

      // A file reads as its name, a thread as its title, an agent as `@` and its name: no short id, no box.
      yield* appeared(layer, '[data-mention-chip="file"][data-state="known"]', /^@file:\.agents\/skills\/animate\/PROVENANCE\.mdPROVENANCE\.md$/u)
      yield* appeared(layer, '[data-mention-chip="thread"][data-state="known"]', /Fix the login flow$/u)
      yield* appeared(layer, '[data-mention-chip="agent"][data-state="known"]', /@Vibe$/u)
      // No plugin declares `@nope:`: it stays the text it was typed as.
      assert.isNull(layer.querySelector('[data-mention-chip="nope"]'))
      assert.include(layer.textContent ?? '', '@nope:x')
      assert.strictEqual(
        field.value,
        'see @thread:t2 and @agent:vibe then @file:.agents/skills/animate/PROVENANCE.md or @nope:x ok',
        'the wire format is unchanged',
      )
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

const label = (over: Partial<MentionLabel>): MentionLabel => ({
  chip: true,
  found: true,
  label: '',
  prefix: '',
  icon: 'dots',
  card: [],
  tone: null,
  open: null,
  ...over,
})

describe('a sent message draws its references as DSH does', () => {
  it.effect('accent text with an icon or a prefix, the card lines and the click each plugin declares; undeclared kinds stay text', () =>
    Effect.gen(function* () {
      timelineChannels.of('t-chips').publish(facts('compare @thread:t2 with @file:src/main.ts, @skill:animate, @agent:vibe and @nope:x'))
      const s = yield* HtmlScene.make(Timeline, { panel: 't-chips' })
      s.expectMount(MentionCards({}))
      s.expect(Locator.attr('data-mention-chip', 'thread')).toHaveAttribute('data-state', 'pending')
      s.subscription(
        'mention-labels::thread::t2 file::src/main.ts skill::animate agent::vibe nope::x',
        TimelineMessage.LabeledMentions({
          labels: {
            'thread:t2': label({
              label: 'Fix the login flow',
              icon: 'chat',
              card: ['dev/maocode', 'Updated 3h'],
              open: { command: 'page.thread.open', input: { threadId: 't2', newTab: true } },
            }),
            'file:src/main.ts': label({ label: 'main.ts', icon: 'file', card: ['src/main.ts'] }),
            'skill:animate': label({ prefix: '/', icon: 'skill', card: ['Build an animation from scratch.'] }),
            'agent:vibe': label({ label: 'Vibe', prefix: '@', icon: 'bot', card: ['Writes the code'], tone: 2 }),
            'nope:x': { ...label({}), chip: false, found: false },
          },
        }),
      )
      s.expect(Locator.attr('data-mention-chip', 'thread')).toHaveText('Fix the login flow')
      s.expect(Locator.attr('data-mention-chip', 'thread')).toHaveAttribute('data-card', 'dev/maocode\nUpdated 3h')
      s.expect(Locator.attr('data-mention-chip', 'thread')).toHaveAttribute('data-open-command', 'page.thread.open')
      s.expect(Locator.attr('data-mention-chip', 'thread')).toHaveAttribute('data-open-input', '{"threadId":"t2","newTab":true}')
      s.expect(Locator.attr('data-mention-chip', 'file')).toHaveText('main.ts')
      s.expect(Locator.attr('data-mention-chip', 'skill')).toHaveText('/animate')
      s.expect(Locator.attr('data-mention-chip', 'skill')).toHaveAttribute('data-open-command', '')
      s.expect(Locator.attr('data-mention-chip', 'agent')).toHaveText('@Vibe')
      s.expect(Locator.attr('data-turn', 'user')).toHaveText(/^compare Fix the login flow with main\.ts, \/animate, @Vibe and @nope:x/u)
    }),
  )
})
