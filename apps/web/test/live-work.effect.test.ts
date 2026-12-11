// @vitest-environment happy-dom
import { BrowserHost } from '@effect/ui/html'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { SceneKernel } from '../../../tooling/ui-scenes/kernel.ts'
import { Format } from '../src/web/format.ts'
import { KernelClient } from '../src/web/kernel-client.ts'
import { LiveWork } from '../src/web/views/live-work-component.ts'
import { appeared } from './fixtures/appeared.ts'

/**
 * Owner 2026-12-11: a page that opened while a Claude Code turn ran a long shell command showed "Working · Thinking" for
 * minutes: the card heard tool calls only from `agent.events` after it mounted, and the call had started before. The run
 * journal (`runs.watch`) names it.
 */
describe('the Working row of a turn already at work', () => {
  it.effect('names the call the turn started before the page opened, from its run journal', () =>
    Effect.gen(function* () {
      const element = document.createElement('div')
      document.body.append(element)
      yield* Effect.addFinalizer(() => Effect.sync(() => element.remove()))
      const scene = yield* SceneKernel.make({
        scene: 'live-work-mid-call',
        fixtures: [
          {
            operation: 'runs.watch',
            reply: {
              ok: true,
              output: { cursor: 4, runId: 'run-1', at: 1_000, event: { _tag: 'Progress', key: 'call-1', label: 'Bash', phase: 'started' } },
            },
          },
        ],
      })
      yield* BrowserHost.mountEffect(LiveWork, { threadId: 't1', runId: 'run-1', busy: true, since: 0 }, element, { head: false }).pipe(
        Effect.provideService(KernelClient, KernelClient.of(scene.client)),
      )
      const detail = yield* appeared(element, '[data-part="working-detail"]', Format.toolLabel('Bash'))
      assert.strictEqual(detail.textContent, Format.toolLabel('Bash'))
      assert.strictEqual(element.querySelector('[data-part="working-toggle"]')?.getAttribute('aria-label'), 'Show the steps so far (1)')
    }).pipe(Effect.scoped),
  )
})
