import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import type { Page } from '@playwright/test'
import { openSession, openSettings, platform, seeAttached, seeText, settingsTab, type Viewport } from './dev-session.ts'

/**
 * Settings › Accounts against the real dev app: a scratch `HOME` holding a `.codex` login, and `codex`/`claude` on
 * `PATH` that are the ai-accounts fake CLI (never a real provider CLI, which would touch the user's subscriptions).
 * Adopting the detected Codex login and adding a Claude Code account both go through the same `accounts.*` operations
 * the CLI uses.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

/**
 * Executable `codex`/`claude` on `PATH`, each answering from the fake CLI fixture: `profile` keys are the profile
 * directory's basename. The adopted Codex login keeps the CLI's own profile (`CODEX_HOME`), so its key is `.codex`; an
 * added CLI account gets maocode's own directory under the profiles root, so its key is the account id.
 */
const fakeClis = (directory: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.makeDirectory(directory, { recursive: true })
    const fixture = JSON.stringify({ '.codex': { loggedIn: true }, 'claude-1': { loggedIn: true, fiveHour: 20, sevenDay: 40 } })
    const fake = path.join(import.meta.dirname, '..', '..', '..', 'plugins', 'ai-accounts', 'test', 'fixtures', 'fake-cli.mjs')
    for (const kind of ['claude', 'codex']) {
      const file = path.join(directory, kind)
      yield* fs.writeFileString(file, `#!/bin/sh\nexec '${process.execPath}' '${fake}' --as ${kind} --fixture '${fixture}' "$@"\n`)
      yield* fs.chmod(file, 0o755)
    }
  })

/** Whether `first` comes before `second` in document order: what a Tab walk reaches first. */
const orderOf = (page: Page, first: string, second: string) =>
  Effect.promise(() =>
    page.evaluate(
      ([before, after]: ReadonlyArray<string>) => {
        const a = document.querySelector(before ?? '')
        const b = document.querySelector(after ?? '')
        if (a === null || b === null) return null
        return (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
      },
      [first, second],
    ),
  )

describe('Settings › Accounts', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'adopts the detected Codex login, adds Claude Code, shows its exact login line, and checks it again',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-web-accounts-' })
          const home = path.join(scratch, 'home')
          const shims = path.join(scratch, 'bin')
          yield* fs.makeDirectory(path.join(home, '.codex'), { recursive: true })
          yield* fakeClis(shims)
          // Every profile variable is pinned under the scratch home: an inherited one would adopt the developer's logins.
          const { paths, open, pageErrors } = yield* openSession('[]', {
            env: {
              HOME: home,
              PATH: `${shims}:${process.env.PATH ?? ''}`,
              CODEX_HOME: path.join(home, '.codex'),
              CLAUDE_CONFIG_DIR: path.join(home, '.claude'),
              COPILOT_HOME: path.join(home, '.copilot'),
              VIBE_HOME: path.join(home, '.vibe'),
              XDG_DATA_HOME: path.join(home, '.local', 'share'),
            },
          })

          for (const viewport of viewports) {
            const page = yield* open(viewport)
            yield* Effect.promise(() => page.context().grantPermissions(['clipboard-read', 'clipboard-write']))
            yield* openSettings(page, viewport)
            yield* settingsTab(page, 'Accounts')
            // The login found on this machine offers its one action; nothing is adopted until it is clicked.
            yield* seeAttached(page, '#accounts [data-kind="codex"]')
            // Once adopted on the first viewport, the account row keeps its state for the second.
            const adopt = yield* Effect.promise(() => page.locator('#accounts-adopt-codex').count())
            if (adopt > 0) {
              yield* seeText(page, '#accounts-adopt-codex', 'Use this login')
              yield* paths.shoot(page, `accounts-${viewport.name}-01-detected.png`)
              yield* Effect.promise(() => page.locator('#accounts-adopt-codex').click())
            }
            yield* seeAttached(page, '#accounts [data-account="codex-default"][data-auth="signed in"]')
            yield* paths.shoot(page, `accounts-${viewport.name}-02-signed-in.png`)

            // Adding a CLI account shows the command that signs in to that account's own profile, before any check.
            // The first viewport adds it; the second sees the account the first one already checked.
            const signedIn = yield* Effect.promise(() => page.locator('#accounts-auth-claude-1[data-auth="signed in"]').count())
            if (signedIn === 0) {
              const added = yield* Effect.promise(() => page.locator('#accounts-login-claude-1').count())
              if (added === 0) {
                yield* Effect.promise(() => page.locator('#accounts-add').click())
                yield* Effect.promise(() => page.locator('#accounts-new-claude').click())
              }
              yield* seeText(page, '#accounts-login-claude-1', 'CLAUDE_CONFIG_DIR=')
              yield* seeText(page, '#accounts-login-claude-1', 'claude auth login')

              // Copy writes exactly the line the row shows, and says so.
              const line = yield* Effect.promise(() => page.locator('#accounts-login-claude-1').innerText())
              yield* Effect.promise(() => page.locator('#accounts-copy-claude-1').click())
              // The label turns to Copied once the write resolved: reading the clipboard before that races the write.
              yield* seeText(page, '#accounts-copy-claude-1', 'Copied')
              assert.strictEqual(yield* Effect.promise(() => page.locator('#accounts-copy-claude-1').innerText()), 'Copied')
              assert.strictEqual(yield* Effect.promise(() => page.evaluate(() => navigator.clipboard.readText())), line)

              assert.isTrue(yield* orderOf(page, '#accounts-copy-claude-1', '#accounts-check-claude-1'), 'Copy precedes Check again in the Tab order')
              assert.strictEqual(yield* Effect.promise(() => page.locator('#accounts-auth-claude-1').getAttribute('data-auth')), 'unchecked')

              // Keyboard only: Tab from Copy lands on Check again, and Enter asks for the status again. The fake reports
              // signed in, so the row drops the sign-in line it no longer needs.
              yield* Effect.promise(() => page.locator('#accounts-copy-claude-1').focus())
              yield* Effect.promise(() => page.keyboard.press('Tab'))
              assert.strictEqual(yield* Effect.promise(() => page.evaluate(() => document.activeElement?.id)), 'accounts-check-claude-1')
              yield* Effect.promise(() => page.keyboard.press('Enter'))
              yield* seeAttached(page, '#accounts-auth-claude-1[data-auth="signed in"]')
              assert.strictEqual(yield* Effect.promise(() => page.locator('#accounts-login-claude-1').count()), 0, 'signed in drops the sign-in line')
            }
            yield* paths.shoot(page, `accounts-${viewport.name}-03-claude.png`)

            // 390 px: the Settings column still fits the phone.
            const width = yield* Effect.promise(() => page.locator('#accounts').evaluate(element => element.getBoundingClientRect().width))
            assert.isAtMost(width, viewport.width)
            // PP4: usage, models and settings per account live in the AI accounts panel; Settings links to it.
            yield* Effect.promise(() => page.locator('#accounts-open-panel').click())
            yield* seeAttached(page, '[data-ai-accounts-panel]')
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }),
      // Justified: one dev process, Chromium, and two viewports.
      90_000,
    )
  })
})
