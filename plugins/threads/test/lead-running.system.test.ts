import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { fill, notreCli, openSession, openThreads, platform, press, seeGone, seeVisible, type Viewport } from '@notrecode/web-plugin/testing'

/**
 * The thread list's rule for a parent whose own turn rests, read in the real app at 1280 and 390 px: while its subagent
 * sits in a command held open by a gate file, the parent is under Running, the subagent beside it while folded and nested in
 * it once opened, and when the command ends the live list moves the parent back to Earlier with no reload.
 *
 * `NOTRECODE_SCREENSHOTS=1` writes `plugins/threads/artifacts/lead-running/{running,ended}-{desktop,phone}.webp`.
 */

const artifacts = `${import.meta.dirname}/../artifacts`

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const Created = Schema.Struct({ id: Schema.String })

describe('web: an idle lead whose subagent works', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'is under Running with the subagent nested in it, and back under Earlier once the subagent ended',
      () =>
        Effect.gen(function* () {
          const path = yield* Path.Path
          const fs = yield* FileSystem.FileSystem
          const project = path.resolve(import.meta.dirname, '../../..', 'apps', 'web')
          const gate = path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'lead-running-' }), 'gate')
          const script = JSON.stringify([
            { match: 'Review the flow', toolCalls: [{ id: 'held', name: 'shell_run', params: { command: `while [ ! -e ${gate} ]; do sleep 0.05; done` } }] },
            { match: 'Review the flow', text: ['The review is done.'] },
          ])
          yield* fs.makeDirectory(path.join(artifacts, 'lead-running'), { recursive: true })
          const { invoke, open, openAt, paths, pageErrors, home } = yield* openSession(script, { artifacts, devArgs: ['--project', project] })
          yield* invoke('config.set', { key: 'agent-loop.agents', value: [{ id: 'default', tools: ['shell.run'] }] })
          const thread = (title: string) => invoke('threads.create', { title, project }).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Created)))
          const lead = yield* thread('Lead thread')
          yield* invoke('messages.send', { thread: lead.id, parts: [{ _tag: 'Text', text: 'Plan the work' }] })
          const child = yield* thread('Subagent thread')
          // The link is the delegating plugin's own write: the CLI makes it, as `agent.delegate` does in-process.
          yield* notreCli(home, ['ops', 'run', 'threads.link', JSON.stringify({ threadId: child.id, parentId: lead.id, kind: 'delegation' })])

          const working = yield* openAt({ name: 'desktop', width: 1280, height: 800 }, `/?view=thread&thread=${child.id}`)
          yield* seeVisible(working, '#message-draft', 30_000)
          yield* fill(working, '#message-draft', 'Review the flow')
          yield* press(working, '#message-draft', 'Enter')
          yield* seeVisible(working, '#approval', 5_000)
          yield* Effect.promise(() => working.getByRole('button', { name: 'Allow once', exact: true }).click())
          yield* seeGone(working, '#approval')

          const leadIn = (section: string) => `#thread-list [data-section="${section}"] [data-thread="${lead.id}"]:not([data-child-of])`
          const pages = yield* Effect.forEach(viewports, viewport =>
            Effect.gen(function* () {
              const page = yield* open(viewport)
              yield* openThreads(page, viewport)
              yield* seeVisible(page, leadIn('running'), 30_000)
              // Folded, the subagent is a row of its own under Running; the parent's chevron nests it.
              yield* seeVisible(page, `#thread-list [data-section="running"] [data-thread="${child.id}"]:not([data-child-of])`, 30_000)
              yield* Effect.promise(() => page.locator(`#thread-list [data-row-children="${lead.id}"]`).click())
              // Off the list: the nested row lands under the pointer and would be drawn hovered.
              yield* Effect.promise(() => page.mouse.move(viewport.width - 1, 1))
              yield* seeVisible(page, `#thread-list [data-section="running"] [data-thread="${child.id}"][data-child-of="${lead.id}"]`, 30_000)
              assert.strictEqual(yield* Effect.promise(() => page.locator(leadIn('earlier')).count()), 0, 'the lead is not under Earlier too')
              yield* paths.shoot(page, `lead-running/running-${viewport.name}.png`)

              return { page, viewport }
            }),
          )

          yield* fs.writeFileString(gate, '')
          yield* seeVisible(working, '#messages [data-turn="agent"]:has-text("The review is done.")', 40_000)
          for (const { page, viewport } of pages) {
            yield* seeVisible(page, leadIn('earlier'), 30_000)
            assert.strictEqual(yield* Effect.promise(() => page.locator(leadIn('running')).count()), 0, 'the lead left Running')
            yield* paths.shoot(page, `lead-running/ended-${viewport.name}.png`)
          }
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      // Justified: one dev server and Chromium, one held command and three pages across two widths.
      120_000,
    )
  })
})
