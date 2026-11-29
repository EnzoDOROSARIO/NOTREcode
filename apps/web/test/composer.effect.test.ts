// @vitest-environment happy-dom
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { Composer, ComposerEvents, ComposerMessage, Mentions, receive, SharedDraft, Starters } from '../src/web/views/composer-component.ts'
import { type ComposerFacts, composerChannels } from '../src/web/views/composer-facts.ts'

/**
 * A thread tab's composer as an Effect UI component (`plans/30-effect-ui.md`, phase 3): its keys and controls tell the
 * thread view what to do, and the facts it draws arrive on the tab's own channel. Each case uses a panel id of its own,
 * as two tabs do, so no case reads another's facts.
 */

const facts = (seed: Partial<ComposerFacts> = {}): ComposerFacts => ({
  scope: '',
  threadId: 't1',
  draft: '',
  busy: false,
  runId: '',
  pending: [],
  error: '',
  starters: false,
  ...seed,
})

const field = Locator.attr('id', 'message-draft')

/** A composer on `panel` whose thread view drew `seed`: the mention host and the caret container are mounted. */
const opened = (panel: string, seed: Partial<ComposerFacts> = {}) =>
  Effect.gen(function* () {
    composerChannels.of(panel).publish(facts(seed))
    const s = yield* HtmlScene.make(Composer, { panel })
    s.expectMount(Mentions({}))
    const threadId = seed.threadId ?? 't1'
    if (threadId !== '') s.expectMount(SharedDraft({ threadId }))
    return s
  })

describe('the composer reports what the person does', () => {
  it.effect('typing reports every edit; Enter sends; Shift+Enter keeps typing', () =>
    Effect.gen(function* () {
      const s = yield* opened('p-enter')
      s.type(field, 'hello').emitted(ComposerEvents.Typed({ value: 'hello' }))
      s.expect(field).toHaveValue('hello')
      s.keydown(field, 'Enter', { shift: true }).expectIgnored()
      s.keydown(field, 'Enter').emitted(ComposerEvents.Submitted())
    }),
  )

  it.effect('`/` on an empty draft asks for the command list; mid-sentence it is a character', () =>
    Effect.gen(function* () {
      const s = yield* opened('p-slash')
      s.keydown(field, '/').emitted(ComposerEvents.SlashAsked())
      s.type(field, 'a').emitted(ComposerEvents.Typed({ value: 'a' }))
      s.keydown(field, '/').expectIgnored()
    }),
  )

  it.effect('while a turn runs: Enter steers, Mod+Enter sends now, Stop interrupts', () =>
    Effect.gen(function* () {
      const s = yield* opened('p-busy', { busy: true, runId: 'r1', draft: 'more' })
      s.expect(HtmlLocator.role('button', { name: 'Stop' })).toExist()
      s.expect(Locator.attr('id', 'send')).toHaveAttribute('aria-label', 'Steer at the next step (Enter)')
      s.keydown(field, 'Enter', { meta: true }).emitted(ComposerEvents.SubmittedNow())
      s.keydown(field, 'Enter').emitted(ComposerEvents.Submitted())
      s.click(HtmlLocator.role('button', { name: 'Stop' })).emitted(ComposerEvents.Interrupt())
    }),
  )

  it.effect('Send waits for text or a file; a file can be removed from the tray', () =>
    Effect.gen(function* () {
      const s = yield* opened('p-files')
      s.expect(Locator.attr('id', 'send')).toBeDisabled()
      s.subscription(
        'facts',
        ComposerMessage.Received({ facts: facts({ pending: [{ name: 'notes.txt', mediaType: 'text/plain', size: 2048, dataUrl: 'data:,' }] }) }),
      )
      s.expect(Locator.attr('id', 'send')).toBeDisabled(false)
      s.expect(Locator.attr('data-part', 'pending-file')).toHaveText(/notes\.txt.*2 KB/u)
      s.click(HtmlLocator.role('button', { name: 'Remove notes.txt' })).emitted(ComposerEvents.RemovedFile({ index: 0 }))
      s.click(HtmlLocator.role('button', { name: 'Attach files' })).emitted(ComposerEvents.PickFiles())
    }),
  )

  it.effect('another tab draws its own ids, and an empty new thread mounts its starter tasks', () =>
    Effect.gen(function* () {
      composerChannels.of('p-other').publish(facts({ scope: 'p-other', threadId: '', starters: true, error: 'Too large to attach' }))
      const s = yield* HtmlScene.make(Composer, { panel: 'p-other' })
      s.expectMount(Mentions({}))
      s.expectMount(Starters({}))
      s.expect(Locator.attr('id', 'message-draft--p-other')).toHaveAttribute('placeholder', 'Start a new thread')
      s.expect(HtmlLocator.role('alert')).toHaveText('Too large to attach')
      s.expect(Locator.attr('id', 'message-draft')).toBeAbsent()
    }),
  )
})

describe('the draft the thread view draws back', () => {
  const model = { facts: facts(), draft: 'ab', echoes: ['a', 'ab'] }

  it('a late echo of the person’s own typing leaves the field alone', () => {
    const next = receive(model, facts({ draft: 'a' }))
    assert.strictEqual(next.draft, 'ab')
    assert.deepStrictEqual(next.echoes, ['ab'])
  })

  it('the drawn draft catching up clears the echoes', () => {
    assert.deepStrictEqual(receive(model, facts({ draft: 'ab' })).echoes, [])
  })

  it('any other draft — a command typed it, a send cleared it — replaces the field', () => {
    assert.strictEqual(receive(model, facts({ draft: '' })).draft, '')
    assert.strictEqual(receive(model, facts({ draft: 'from a command' })).draft, 'from a command')
  })

  it.effect('a drawn draft reaches the field without a remount', () =>
    Effect.gen(function* () {
      const s = yield* opened('p-command')
      s.subscription('facts', ComposerMessage.Received({ facts: facts({ draft: 'typed by page.composer.type' }) }))
      s.expect(field).toHaveValue('typed by page.composer.type')
    }),
  )
})
