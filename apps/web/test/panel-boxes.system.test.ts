import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, Path, Schema } from 'effect'
import {
  desktop,
  fill,
  openSession,
  pairedTools,
  paletteRow,
  phone,
  platform,
  press,
  seeAttached,
  seeVisible,
  shootInto,
  webmcpBrowser,
} from '@notrecode/web-testing'
import { areTouchTargets, boxOf, clickOn, door, isSquareTarget, makeProject, seeFirst } from './fixtures/boxes.ts'

/**
 * The sizes and places of panels whose content is checked in the test process (`deliverables-panel`, `prompts-panel`,
 * `add-machine-suggestions`, `spaces-panel`, `best-of-panel`, `agents-panel` and `drop-panel`): only a real browser lays them out, runs a
 * frame's script or presses beside a popover. On a desk the Add a machine… popover sits on its chip and a press outside
 * keeps the draft, and a stored page runs its script in its frame. On a phone every control named below is a 44 px target,
 * attempts stack, and an agent's editor replaces the list.
 *
 * Phone screenshots of the Agents page under `plugins/agents/artifacts/` with `NOTRECODE_SCREENSHOTS=1`.
 */

/** The participant the session's second token stands for. */
const guest = 'guest'

const pageSource = '<h1>Release plan</h1><p id="drawn">not drawn</p><script>document.getElementById("drawn").textContent="drawn by the page"</script>'

const CreatedSpace = Schema.fromJsonString(Schema.Struct({ space: Schema.Struct({ slug: Schema.String }) }))
const StartedBatch = Schema.fromJsonString(Schema.Struct({ batch: Schema.Struct({ id: Schema.String }) }))
const Created = Schema.fromJsonString(Schema.Struct({ id: Schema.String }))

/** The Add a machine… step opens on its chip, or at a phone's bottom edge, and a press outside keeps what was typed. */
const machineStepIsPlaced = (page: Page, viewport: typeof desktop) =>
  Effect.gen(function* () {
    const { call } = yield* pairedTools(page, viewport)
    const opened = yield* call('page.composer.machine.add')
    assert.isFalse(opened.isError, opened.content[0]?.text ?? '')
    yield* fill(page, '[data-machine-address]', 'http://box-b.example:7340')
    const step = yield* boxOf(page, '[data-machine-step]')
    if (viewport.touch === true) assert.approximately(step.y + step.height, viewport.height, 1, 'a phone draws the step as a bottom sheet')
    else {
      const chip = yield* boxOf(page, '[data-start-host]')
      assert.isAtMost(step.y + step.height, chip.y + 1, 'the popover sits on the chip, not in the middle of the page')
    }
    yield* Effect.promise(() => page.mouse.click(viewport.width - 8, 120))
    yield* Effect.promise(() => page.locator('[data-add-machine-dialog]').waitFor({ state: 'detached', timeout: 10_000 }))
    assert.isFalse((yield* call('page.composer.machine.add')).isError)
    yield* seeAttached(page, '[data-machine-address]')
    assert.strictEqual(yield* Effect.promise(() => page.locator('[data-machine-address]').inputValue()), 'http://box-b.example:7340')
    yield* press(page, '[data-machine-address]', 'Escape')
    yield* Effect.promise(() => page.locator('[data-add-machine-dialog]').waitFor({ state: 'detached', timeout: 10_000 }))
  })

describe('web: the boxes of panels checked in process', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'a step hangs from its chip, a frame runs its page, and on a phone panels give 44 px targets',
      () =>
        Effect.gen(function* () {
          const project = yield* makeProject
          const { open, pageErrors } = yield* openSession(JSON.stringify(Array.from({ length: 4 }, () => ({ text: ['done'] }))), {
            devArgs: ['--project', project, '--token', 'web-test-owner'],
            // The second participant is the guest a drop is sent to.
            env: {
              NOTRECODE_WEB_ENABLE: 'prompt-stash,spaces,drafts,best-of,drop,members',
              NOTRECODE_WEB_SECOND_PARTICIPANT: guest,
              NOTRECODE_WEB_SECOND_TOKEN: 'web-test-guest',
            },
            browserArgs: webmcpBrowser,
          })
          const page = yield* open(desktop)
          const call = yield* door(page)
          yield* machineStepIsPlaced(page, desktop)

          yield* call('artifacts.put', { text: pageSource, mediaType: 'text/html', name: 'plan.html' })
          yield* paletteRow({ page, query: 'Open Deliverables', value: 'action:panel.open:deliverables' })
          yield* seeFirst(page, '[data-artifact] [aria-label="Preview plan.html"]')
          yield* clickOn(page, '[data-artifact] [aria-label="Preview plan.html"]')
          const drawn = page.frameLocator('[data-deliverables-frame]').locator('#drawn')
          yield* Effect.promise(() => drawn.waitFor({ timeout: 10_000 }))
          assert.strictEqual(yield* Effect.promise(() => drawn.innerText()), 'drawn by the page', 'the frame ran its own script, sandboxed')

          yield* call('prompts.save', { title: 'Release notes', text: 'Summarize the changes since the last tag.', expectedRevision: null })
          const { space } = yield* Schema.decodeUnknownEffect(CreatedSpace)(yield* call('spaces.create', { title: 'Launch', scope: { kind: 'team' } }))
          yield* call('spaces.page.create', { space: space.slug, title: 'Plan', text: 'Ship the launch.\n' })
          const { id: coordinator } = yield* Schema.decodeUnknownEffect(Created)(yield* call('threads.create', { title: 'Best of', project }))
          const { batch } = yield* Schema.decodeUnknownEffect(StartedBatch)(
            yield* call('bestof.start', {
              threadId: coordinator,
              project,
              task: 'Fix the failing test in the parser.',
              candidates: [{ label: 'fast' }, { label: 'careful' }],
              stagger: { enabled: false },
            }),
          )

          const small = yield* open(phone)
          yield* machineStepIsPlaced(small, phone)

          yield* paletteRow({ page: small, query: 'Open Prompts', value: 'action:panel.open:prompts' })
          yield* seeFirst(small, '#prompts-list [data-prompt] [data-prompt-action="open"]')
          yield* clickOn(small, '#prompts-list [data-prompt] [data-prompt-action="open"]')
          yield* isSquareTarget(small, '[data-prompt-action="copy"]')
          yield* isSquareTarget(small, '[data-prompt-action="remove"]')

          yield* paletteRow({ page: small, query: 'Open Spaces', value: 'action:panel.open:spaces' })
          yield* seeFirst(small, `[data-page-open="${space.slug}/plan"]`)
          yield* clickOn(small, `[data-page-open="${space.slug}/plan"]`)
          yield* areTouchTargets(small, '[data-page-save]')
          yield* areTouchTargets(small, '[data-page-history-open]')

          yield* paletteRow({ page: small, query: 'Open Best of', value: 'action:panel.open:best-of' })
          const open0 = `#best-of-list [data-batch="${batch.id}"] [data-best-of-action="open"]`
          yield* seeFirst(small, open0)
          yield* clickOn(small, open0)
          const first = yield* boxOf(small, `[data-best-of-detail="${batch.id}"] [data-candidate="0"]`)
          const second = yield* boxOf(small, `[data-best-of-detail="${batch.id}"] [data-candidate="1"]`)
          assert.isAtLeast(second.y, first.y + first.height - 1, 'on a phone the second attempt sits under the first')
          yield* isSquareTarget(small, '[data-best-of-keep-one="0"]')

          yield* paletteRow({ page: small, query: 'Open Agents', value: 'action:panel.open:agents' })
          const agents = '#agents-panel [data-agents-list]'
          yield* seeVisible(small, agents)
          const path = yield* Path.Path
          const shootAgents = shootInto({ directory: path.resolve(import.meta.dirname, '..', '..', '..', 'plugins', 'agents', 'artifacts') })
          yield* shootAgents(small, 'list-phone.png')
          yield* clickOn(small, '#agents-panel [data-agent-row="reviewer"] [aria-current]')
          yield* seeVisible(small, '#agents-panel [data-agent-title]')
          assert.isFalse(yield* Effect.promise(() => small.locator(agents).isVisible()), 'the editor replaces the list on a phone')
          yield* shootAgents(small, 'editor-phone.png')
          yield* clickOn(small, '#agents-panel [data-agent-back]')
          yield* seeVisible(small, agents)

          // A drop is acted on by the person it was sent to, on their own page.
          const { id: shared } = yield* Schema.decodeUnknownEffect(Created)(yield* call('threads.create', { title: 'Shared with a guest' }))
          yield* call('threads.share', { thread: shared, with: guest, rights: ['read', 'queue'] })
          yield* call('drop.send', {
            target: { kind: 'participant', thread: shared, participant: guest },
            payload: { kind: 'text', text: 'staging' },
            note: 'a drop',
          })
          const received = yield* open(phone, { as: guest })
          yield* paletteRow({ page: received, query: 'Open Drops', value: 'action:panel.open:drop' })
          yield* isSquareTarget(received, '#drop-list [data-drop-action="open"]')
          yield* isSquareTarget(received, '#drop-list [data-drop-action="decline"]')

          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }),
      // Seven views at two sizes in one real browser session, with a two-attempt batch.
      180_000,
    )
  })
})
