import { assert, describe, it } from '@effect/vitest'
import { mintOwnerLink, platform, runNotre, servedBundle, setupLeft, startOwnedServe } from '@notrecode/web-testing'
import { chromium } from '@playwright/test'
import { Effect, FileSystem, Path } from 'effect'

// Each string belongs to the implementation, never its lazy registration. The enabled boot is the positive control.
const islands = ['data-device-listener', 'data-device-header-launcher', 'data-device-cockpit', 'data-settings-devices', 'data-floating-device-key']

describe('Device Cockpit in the shipped bundle', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'keeps the device runtime and islands unloaded before and after enabling the plugin',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const home = yield* fs.makeTempDirectoryScoped({ prefix: 'device-bundle-' })
          const dist = yield* servedBundle
          const bundle = path.join(dist, 'notre.mjs')
          const chunks = path.join(dist, 'chunks')
          const serverChunks = yield* Effect.filter(
            (yield* fs.readDirectory(chunks)).filter(file => file.endsWith('.mjs') || file.endsWith('.js')),
            file => fs.readFileString(path.join(chunks, file)).pipe(Effect.map(source => source.includes('real device tools make'))),
            { concurrency: 8 },
          )
          assert.isNotEmpty(serverChunks)
          const browser = yield* Effect.acquireRelease(
            Effect.promise(() => chromium.launch()),
            instance => Effect.promise(() => instance.close()),
          )
          const config = path.join(home, 'config.json')
          yield* fs.writeFileString(config, JSON.stringify(setupLeft({})))
          const created = yield* runNotre({ bundle, home, cwd: home, args: ['threads', 'new', 'Device check'] })
          assert.strictEqual(created.code, 0)
          const thread = created.stdout.split('\n')[0]?.trim() ?? ''
          assert.isNotEmpty(thread)
          const data = path.join(home, 'plugins', 'device-cockpit', 'data')
          for (const state of ['default', 'enabled', 'disabled']) {
            const enabled = state === 'enabled'
            if (state !== 'default') yield* fs.writeFileString(config, JSON.stringify(setupLeft({ plugins: { builtin: { 'device-cockpit': { enabled } } } })))
            const pid = yield* Effect.scoped(
              Effect.gen(function* () {
                const server = yield* startOwnedServe({
                  home,
                  bundle,
                  cwd: home,
                  env: { NOTRECODE_SHARED_SERVER: 'off', NODE_DEBUG: 'esm' },
                  args: ['--no-hot'],
                })
                const page = yield* Effect.acquireRelease(
                  Effect.promise(() => browser.newPage()),
                  tab => Effect.promise(() => tab.close()),
                )
                const link = yield* mintOwnerLink({ url: server.url, home })
                const scripts = yield* Effect.promise(async () => {
                  await page.coverage.startJSCoverage({ resetOnNavigation: false })
                  await page.goto(link)
                  await page.locator('#connection[data-status="connected"]').waitFor({ state: 'attached' })
                  await page.goto(server.url + '/?thread=' + encodeURIComponent(thread))
                  await page.locator('#message-draft').first().waitFor({ state: 'attached' })
                  if (enabled) await page.locator('[data-device-listener]').first().waitFor({ state: 'attached' })
                  return page.coverage.stopJSCoverage()
                })
                const modules = yield* server.stderr
                assert.strictEqual(
                  serverChunks.some(chunk => modules.includes(chunk)),
                  enabled,
                  state + ' server implementation',
                )
                const loaded = islands.filter(marker => scripts.some(script => script.source?.includes(marker)))
                if (enabled) assert.include(loaded, 'data-device-listener')
                else assert.deepStrictEqual(loaded, [], state + ' islands')
                assert.strictEqual(yield* fs.exists(data), state !== 'default')
                for (const record of ['hub/process.json', 'agent/agent-device/daemon.json', 'npm-cache']) {
                  assert.isFalse(yield* fs.exists(path.join(data, record)), record)
                }

                return server.pid
              }),
            )
            assert.throws(() => globalThis.process.kill(pid, 0), /ESRCH/u)
          }
        }).pipe(Effect.scoped),
      // One shared web and CLI build, three owned server lifetimes and a real browser.
      240_000,
    )
  })
})
