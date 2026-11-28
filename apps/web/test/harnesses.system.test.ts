import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import type { Page } from '@playwright/test'
import { openSession, openSettings, platform, seeAttached, seeText, settingsTab, type Viewport } from './dev-session.ts'

/**
 * Settings › Harnesses against the real dev app: a scratch `HOME` and `PATH` whose `claude` is a real npm global package
 * and whose `opencode` is a plain script in its own directory. Neither is a CLI maocode drives on this machine, so the
 * test proves the rule the panel is built on — the row with its installed version and owner, and the step a person runs,
 * never a button that cannot honour it. No registry lookup is made: "Check for updates" is the person's own press.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const executable = (body: string) => `#!/bin/sh\n${body}\n`

/**
 * The machine under test: `<root>/prefix/lib/node_modules/@anthropic-ai/claude-code/bin/claude` (what proves npm owns it)
 * and `<root>/manual/opencode` (a hand-placed script, which no installer owns), each reachable from `PATH`.
 */
const machine = (root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const bin = path.join(root, 'bin')
    const write = (at: string, body: string) =>
      fs
        .makeDirectory(path.dirname(at), { recursive: true })
        .pipe(Effect.andThen(fs.writeFileString(at, executable(body))), Effect.andThen(fs.chmod(at, 0o755)))
    const claude = path.join(root, 'prefix', 'lib', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude')
    yield* write(claude, `printf '2.1.314 (Claude Code)\\n'`)
    const opencode = path.join(root, 'manual', 'opencode')
    yield* write(opencode, `printf '0.9.1\\n'`)
    yield* fs.makeDirectory(bin, { recursive: true })
    yield* fs.symlink(claude, path.join(bin, 'claude'))
    yield* fs.symlink(opencode, path.join(bin, 'opencode'))
    return { bin }
  })

/** Whether a selector matches nothing: an absence assertion cannot wait for what should never appear. */
const absent = (page: Page, selector: string) =>
  Effect.promise(() =>
    page
      .locator(selector)
      .count()
      .then(count => count === 0),
  )

describe('Settings › Harnesses', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'lists every CLI with its version and owner, and gives an install maocode does not drive its step instead of a button',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const scratch = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-web-harnesses-' }))
          const home = path.join(scratch, 'home')
          const { bin } = yield* machine(scratch)
          yield* fs.makeDirectory(home, { recursive: true })
          // Every profile variable is pinned under the scratch home: an inherited one would read the developer's CLIs.
          const { paths, open, pageErrors } = yield* openSession('[]', {
            env: {
              HOME: home,
              PATH: `${bin}:${process.env.PATH ?? ''}`,
              CODEX_HOME: path.join(home, '.codex'),
              CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
              COPILOT_HOME: path.join(home, '.copilot'),
              VIBE_HOME: path.join(home, '.vibe'),
              XDG_DATA_HOME: path.join(home, '.local', 'share'),
            },
          })

          for (const viewport of viewports) {
            const page = yield* open(viewport)
            yield* openSettings(page, viewport)
            yield* settingsTab(page, 'Harnesses')
            // One row per CLI, with the version the executable prints and who installed it — evidence, not a guess.
            yield* seeAttached(page, '#harnesses [data-provider="claude"]')
            yield* seeText(page, '#harnesses-installed-claude', 'installed 2.1.314')
            yield* seeText(page, '#harnesses-owner-claude', 'owner npm')
            yield* seeText(page, '#harnesses-owner-opencode', 'owner manual')
            // No registry reading was made, so no row has a target version: no button claims one it cannot honour.
            assert.isTrue(yield* absent(page, '#harnesses-update-claude'), 'a row with no target version offers no Update button')
            assert.isTrue(yield* absent(page, '#harnesses-update-all'), 'nothing ready means no Update all')
            // The step a person runs stays in the row, where reading it costs nothing.
            yield* seeText(page, '#harnesses-hint-opencode', 'the way it was installed')
            // The opt-in registry lookup is the person's own press, and it is reachable by keyboard.
            yield* seeText(page, '#harnesses-check', 'Check for updates')
            yield* Effect.promise(() => page.locator('#harnesses-check').focus())
            assert.strictEqual(yield* Effect.promise(() => page.evaluate(() => document.activeElement?.id)), 'harnesses-check')
            yield* paths.shoot(page, `harnesses-${viewport.name}-01-panel.png`)
            // Drawing the panel is all it does: no update ran, and the CLI still reports the version it had.
            assert.isTrue(yield* absent(page, '#harnesses-done'), 'opening the panel updates nothing')
          }
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }),
      // Justified: one dev process, Chromium, and two viewports.
      90_000,
    )
  })
})
