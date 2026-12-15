import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { Effect, FileSystem, Path } from 'effect'
import { onboardingStatus, pluginsApplyRecommended, pluginsCatalog, pluginsList, pluginsRecommended } from '../src/contracts.ts'
import { scratch, session } from './harness.ts'

// Each test boots a runtime: seconds, not milliseconds.
const boots = 30_000

/**
 * The first run's Recommended plugins step (plans/work/marketplace-plan.md D11): the recommended built-ins that are off
 * are offered once, as one multiple-choice prompt with each plugin's name and pitch; answering turns the picked ones on
 * and records the step as answered, also when nothing was picked.
 */
describe('the recommended plugins step', () => {
  it.live(
    'offers the off recommended built-ins as one multiple choice, turns the picked ones on, and is done once answered',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const dirs = yield* scratch
        yield* fs.makeDirectory(dirs.home, { recursive: true })
        // No public index here: what is offered comes from the build's own catalog pages.
        yield* fs.writeFileString(
          path.join(dirs.home, 'config.json'),
          JSON.stringify({ plugins: { builtin: { 'plugin-manager': { config: { catalog: { enabled: false } } } } } }),
        )
        yield* session({
          home: dirs.home,
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const before = yield* kernel.invoke(pluginsRecommended, {})
            assert.isFalse(before.decided)
            const offered = before.choices.map(choice => choice.id)
            assert.include(offered, 'backlog')
            assert.isTrue(before.choices.every(choice => choice.kind === 'builtin' && choice.install === null))
            // A plugin offered by name, never by id: the thread browser reads as Browser.
            assert.deepStrictEqual(
              before.choices.filter(choice => choice.name === choice.id).map(choice => choice.id),
              [],
            )
            assert.strictEqual(before.choices.find(choice => choice.id === 'agent-browser')?.name, 'Browser')

            const status = yield* kernel.invoke(onboardingStatus, {})
            const step = status.steps.find(each => each.plugin === 'harness' && each.id === 'recommended-plugins')
            assert.strictEqual(step?.status, 'todo')
            const prompt = step?.action?.prompts[0]
            assert.isTrue(prompt?.multiple)
            assert.deepStrictEqual(prompt?.choices, offered)
            // Nothing is ticked by default (council 2026-12-06: the person picks), and each row reads as a plugin, not an id.
            assert.strictEqual(prompt?.default, '')
            const backlogLabel = prompt?.labels.find(label => label.value === 'backlog')
            assert.strictEqual(backlogLabel?.label, before.choices.find(choice => choice.id === 'backlog')?.name)
            assert.isNotNull(backlogLabel?.detail ?? null)
            // A reader that counts only the required steps (`models.readiness`) never runs this optional step's catalog check.
            const required = yield* kernel.invoke(onboardingStatus, { required: true })
            assert.isTrue(required.steps.length > 0)
            assert.deepStrictEqual(
              required.steps.filter(each => each.optional).map(each => `${each.plugin}/${each.id}`),
              [],
            )

            const applied = yield* kernel.invoke(pluginsApplyRecommended, { ids: 'backlog, not-offered' })
            assert.deepStrictEqual(applied.enabled, ['backlog'])
            assert.deepStrictEqual(
              applied.pending.map(each => each.id),
              ['not-offered'],
            )
            const listed = yield* kernel.invoke(pluginsList, {})
            assert.strictEqual(listed.find(plugin => plugin.id === 'backlog')?.status, 'enabled')

            const after = yield* kernel.invoke(pluginsRecommended, {})
            assert.isTrue(after.decided)
            assert.notInclude(
              after.choices.map(choice => choice.id),
              'backlog',
            )
            const done = (yield* kernel.invoke(onboardingStatus, {})).steps.find(each => each.plugin === 'harness' && each.id === 'recommended-plugins')
            assert.strictEqual(done?.status, 'done')
          }),
        })
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    boots,
  )

  it.live(
    'offers what the recommended setting names instead of the catalog pages, and Discover marks the same ones',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const dirs = yield* scratch
        yield* fs.makeDirectory(dirs.home, { recursive: true })
        yield* fs.writeFileString(
          path.join(dirs.home, 'config.json'),
          JSON.stringify({ plugins: { builtin: { 'plugin-manager': { config: { catalog: { enabled: false }, recommended: ['whiteboard'] } } } } }),
        )
        yield* session({
          home: dirs.home,
          use: Effect.gen(function* () {
            const kernel = yield* Kernel
            const offered = (yield* kernel.invoke(pluginsRecommended, {})).choices.map(choice => choice.id)
            assert.deepStrictEqual(offered, ['whiteboard'])
            const marked = (yield* kernel.invoke(pluginsCatalog, {})).entries.filter(entry => entry.recommended).map(entry => entry.id)
            assert.deepStrictEqual(marked, ['whiteboard'])
          }),
        })
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    boots,
  )
})
