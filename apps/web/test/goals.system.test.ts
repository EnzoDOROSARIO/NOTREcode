import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem } from 'effect'
import { fill, openSession, platform, press, seeAttached, seeText, type Viewport } from './dev-session.ts'

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844 },
]

/**
 * Per conversation (matched on its first message): the agent creates a goal and ends its turn; rounds 1–4 say the same
 * thing, so the goal pauses as stalled. The Ongoing Goal row above the composer (DSH's stack) edits the objective in
 * place (`goals.update`), asks before it stops the goal (a Cancel keeps it), and once the person resumes it, round 5
 * completes it with evidence.
 */
const script = JSON.stringify(
  viewports.flatMap(viewport => {
    const match = `\\(${viewport.name}\\)`
    return [
      { match, toolCalls: [{ name: 'goals_create', params: { objective: 'Ship the release notes.', maxRounds: 5 } }] },
      { match, text: ['Goal set; I will keep going in rounds.'] },
      ...Array.from({ length: 4 }, () => ({ match, text: ['Still drafting the release notes.'] })),
      { match, toolCalls: [{ name: 'goals_complete', params: { evidence: 'release notes drafted, reviewed and every link checked' } }] },
      { match, text: ['Goal complete.'] },
    ]
  }),
)

describe('web: the goal row', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'the stack’s goal row shows the goal’s rounds and phase, edits its objective, asks before stopping it, and resumes it',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(script)
          yield* FileSystem.FileSystem.pipe(Effect.flatMap(fs => fs.makeDirectory(`${paths.artifacts}/queue`, { recursive: true })))
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `${viewport.name}-goal-${name}.png`)

            yield* fill(page, '#message-draft', `Keep working on the release notes (${viewport.name})`)
            yield* press(page, '#message-draft', 'Enter')
            yield* seeAttached(page, '#goal-chip[data-phase="paused"]')
            yield* seeText(page, '#goal-chip', '4/5')
            yield* seeText(page, '#goal-action', 'Resume goal')
            yield* shoot('01-paused')

            // The pencil edits the objective in place; Enter saves it through goals.update.
            yield* Effect.promise(() => page.locator('[data-goal-action="edit"]').click())
            yield* fill(page, '#goal-objective', 'Ship the release notes and the changelog.')
            yield* press(page, '#goal-objective', 'Enter')
            yield* seeText(page, '[data-part="goal-objective"]', 'Ship the release notes and the changelog.')
            // The trash asks first; Cancel keeps the goal as it was.
            yield* Effect.promise(() => page.locator('[data-goal-action="stop"]').click())
            yield* seeText(page, '#page-dialog', 'Stop this goal?')
            yield* Effect.promise(() => page.locator('#page-dialog-cancel').click())
            yield* Effect.promise(() => page.locator('#page-dialog').waitFor({ state: 'detached', timeout: 10_000 }))
            yield* seeAttached(page, '#goal-chip[data-phase="paused"]')
            yield* paths.shoot(page, `queue/${viewport.name}-05-goal-row.png`)

            yield* Effect.promise(() => page.locator('#goal-action').click())
            yield* seeAttached(page, '#goal-chip[data-phase="complete"]')
            yield* seeText(page, '#goal-chip', '5/5')
            yield* seeText(page, '#messages', 'Goal complete.')
            assert.strictEqual(yield* Effect.promise(() => page.locator('#goal-action').count()), 0, 'a complete goal has no action')
            yield* shoot('02-complete')
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Boots the dev server (Vite + runtime) and Chromium, then two viewports of goal rounds and clicks.
      90_000,
    )
  })
})
