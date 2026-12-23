import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { platform, seeText, seeVisible, type Viewport } from '@notrecode/web-testing'
import { liveTimeout } from '@notrecode/web-testing/live'
import { openLiveSession } from './fixtures/live-app.ts'
import { openFolds } from '@notrecode/web-testing/folds'

/**
 * A thread whose turn runs on an external CLI (VISION §10.55): the `claude-code` runtime spawns the
 * agent-runtimes fixture through an executable `claude` first on `PATH`, so the reply text is the fixture's, never a real
 * provider CLI's. The turn is started with `agent.run` on the running server, the way `notre` and a project
 * file start one, and the page must settle: the reply appears in the timeline and the composer's right seat is Send
 * again, at 1280 and at 390 px, while `runs.get` reports the run completed.
 *
 * `NOTRECODE_SCREENSHOTS=1` writes `apps/web/artifacts/external-settle-{desktop,phone}.png`.
 */

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }
const phone: Viewport = { name: 'phone', width: 390, height: 844, touch: true }

const viewports: ReadonlyArray<Viewport> = [desktop, phone]

/** What the person typed: the fixture echoes the prompt it read on stdin back in its answer. */
const prompt = 'external settle, say hi'

/** The fixture's answer, as the timeline must draw it. */
const reply = `prompt:${prompt}`

const scratchOf = (prefix: string) => Effect.flatMap(Effect.service(FileSystem.FileSystem), fs => fs.makeTempDirectoryScoped({ prefix }))

/**
 * Executable `claude` on `PATH`, answering from the agent-runtimes fixture in its default (`claude`) mode: the shim the
 * dev server's `claude-code` runtime spawns in place of the provider CLI.
 */
const claudeShim = (directory: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.makeDirectory(directory, { recursive: true })
    const fixture = path.join(import.meta.dirname, '..', '..', '..', 'plugins', 'agent-runtimes', 'test', 'fixtures', 'fake-cli.mjs')
    const file = path.join(directory, 'claude')
    yield* fs.writeFileString(file, `#!/bin/sh\nexec '${process.execPath}' '${fixture}' "$@"\n`)
    yield* fs.chmod(file, 0o755)
  })

const Created = Schema.Struct({ id: Schema.String })
const Started = Schema.Struct({ runId: Schema.String, state: Schema.String })
const Detail = Schema.Struct({ state: Schema.String })

/**
 * The settle, at one viewport: the reply is drawn in the timeline, then — within the second this budget allows the page
 * to see the run end — the composer's right seat is Send with no Stop left in the composer.
 */
const settled = <R>(page: Page, viewport: Viewport, shoot: (name: string) => Effect.Effect<void, unknown, R>) =>
  Effect.gen(function* () {
    // The fixture's last text is its answer; its first reply, before the tool call, folds with the finished turn.
    yield* seeText(page, '#messages', 'done')
    yield* openFolds(page)
    yield* seeText(page, '#messages', reply)
    yield* shoot(`external-settle-${viewport.name}.png`)
    yield* seeVisible(page, '[data-part="composer-seat"] button[aria-label="Send"]', 15_000)
    assert.strictEqual(
      yield* Effect.promise(() => page.locator('[data-part="composer"] #interrupt').count()),
      0,
      `no Stop is left in the composer at ${viewport.width} px`,
    )
  })

describe('web: a thread run by an external CLI settles to Send', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'a Claude Code turn from the fake CLI draws its reply and leaves Send at the seat at 1280 and 390 px',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const scratch = yield* scratchOf('notrecode-web-external-settle-')
          const shims = path.join(scratch, 'bin')
          // A scratch `HOME` with a Claude Code profile directory: the fixture answers as the `claude` it shims, and the
          // developer's own logins stay out of the test.
          const loginHome = path.join(scratch, 'login')
          yield* fs.makeDirectory(path.join(loginHome, '.claude'), { recursive: true })
          // The thread's tools resolve a project root; the CLI runs in it, and it stays empty (the prompt edits nothing).
          const project = path.join(scratch, 'project')
          yield* fs.makeDirectory(project, { recursive: true })
          yield* claudeShim(shims)

          const { paths, open, pageErrors, invoke } = yield* openLiveSession('[]', {
            devArgs: ['--project', project],
            env: {
              HOME: loginHome,
              CLAUDE_CONFIG_DIR: path.join(loginHome, '.claude'),
              PATH: `${shims}:${process.env.PATH ?? ''}`,
              // The external runtime is off by default: turning it on is what a distribution does once a CLI is signed in.
              NOTRECODE_WEB_ENABLE: 'agent-runtimes',
              // An external CLI turn is owner-only (`runs/granted-kind`): the page speaks as the installation owner.
              NOTRECODE_WEB_OWNER: '1',
            },
          })
          const thread = (yield* Schema.decodeUnknownEffect(Created)(yield* invoke('threads.create', { title: 'External settle' }))).id
          yield* invoke('messages.send', { thread, parts: [{ _tag: 'Text', text: prompt }] })
          const started = yield* Schema.decodeUnknownEffect(Started)(yield* invoke('agent.run', { threadId: thread, agent: 'claude-code' }))
          assert.notStrictEqual(started.runId, '')

          for (const viewport of viewports) {
            const page = yield* open(viewport)
            // The thread by the page's own URL state (`?thread=`): the view the run's messages arrive in.
            yield* Effect.promise(() => page.goto(`${page.url().split('?')[0] ?? ''}?thread=${encodeURIComponent(thread)}`))
            yield* settled(page, viewport, name => paths.shoot(page, name))
          }

          // The run itself ended, not only its drawing: the transport's own record says completed.
          const detail = yield* Schema.decodeUnknownEffect(Detail)(yield* invoke('runs.get', { runId: started.runId }))
          assert.strictEqual(detail.state, 'completed', 'the external turn ran to completion')
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      liveTimeout,
    )
  })
})
