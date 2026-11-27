import * as NodeServices from '@effect/platform-node/NodeServices'
import { chromium } from '@playwright/test'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Option, Path, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { recordOutput } from './harness.ts'

const Ready = Schema.fromJsonString(Schema.Struct({ url: Schema.String, wsUrl: Schema.String, home: Schema.String }))

const repository = Effect.map(Path.Path, path => path.resolve(import.meta.dirname, '..', '..', '..'))

/** A child's whole stdout and stderr and its exit code, read concurrently so neither pipe stalls the process. */
const run = (options: {
  readonly command: string
  readonly args: ReadonlyArray<string>
  readonly cwd: string
  readonly env: Readonly<Record<string, string>>
}) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const child = yield* spawner.spawn(
      ChildProcess.make(options.command, options.args, { cwd: options.cwd, env: options.env, extendEnv: true, killSignal: 'SIGKILL' }),
    )
    const [stdout, stderr, exitCode] = yield* Effect.all(
      [Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr)), child.exitCode],
      { concurrency: 'unbounded' },
    )
    return { stdout, stderr, exitCode, success: exitCode === 0, output: `${stdout}${stderr}` }
  })

const startDev = (options: { readonly cwd: string; readonly node: string; readonly home: string }) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const child = yield* spawner.spawn(
      ChildProcess.make(options.node, ['apps/web/src/dev.ts', '--port', '0', '--server-port', '0', '--home', options.home], {
        cwd: options.cwd,
        env: { MAOCODE_OPEN: '0' },
        extendEnv: true,
        killSignal: 'SIGKILL',
      }),
    )
    const line = yield* child.stdout.pipe(
      Stream.decodeText(),
      Stream.splitLines,
      Stream.filter(candidate => candidate.startsWith('READY ')),
      Stream.runHead,
      Effect.timeout('60 seconds'),
      Effect.catchTag('TimeoutError', () => Effect.die(new Error('the dev server printed no READY line in 60 s'))),
    )
    if (Option.isNone(line)) return yield* Effect.die(new Error(`the dev server exited (${yield* child.exitCode}) before READY`))
    return yield* Schema.decodeUnknownEffect(Ready)(line.value.slice('READY '.length))
  })

describe('mao page', () => {
  it.layer(NodeServices.layer, { excludeTestServices: true })(it => {
    it.effect(
      'requires an authenticated exact pairing to list, call or revoke page tools',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const cwd = yield* repository
          const node = globalThis.process.execPath
          const home = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-page-' })
          const dev = yield* startDev({ cwd, node, home })
          const browser = yield* Effect.acquireRelease(
            Effect.promise(() => chromium.launch()),
            browser => Effect.promise(() => browser.close()),
          )
          const page = yield* Effect.promise(async () => {
            const page = await browser.newPage()
            await page.goto(dev.url)
            await page.getByRole('button', { name: 'Pair WebMCP', exact: true }).click()
            return page
          })
          const token = yield* Effect.promise(() => page.locator('meta[name="maocode-token"]').getAttribute('content'))
          if (token === null) return yield* Effect.die('The dev fixture did not include its own browser credential')
          const pairing = yield* Effect.promise(() => page.locator('#webmcp-pairing-id').innerText())
          const remote = dev.wsUrl.replace(/^ws/u, 'http')
          const args = ['--remote-url', remote, '--pairing', pairing]
          const mao = (argv: ReadonlyArray<string>) =>
            run({
              command: node,
              args: ['apps/cli/src/main.ts', ...argv],
              cwd,
              env: { MAOCODE_HOME: home, MAOCODE_OPEN: '0', MAOCODE_SECRET_WEB_DEV_TOKEN: token },
            })
          const listed = yield* mao(['page', 'tools', ...args])
          assert.isTrue(listed.success, listed.output)
          assert.include(listed.stdout, 'page.state')
          assert.include(listed.stdout, 'page.layout.open')
          assert.notInclude(listed.stdout, 'page.approval.approve')
          const didOpen = yield* mao(['page', 'call', 'page.layout.open', '--input', '{"kind":"settings"}', ...args])
          assert.isTrue(didOpen.success, didOpen.output)
          assert.include(didOpen.stdout, 'settings')
          const unconfirmed = yield* mao(['page', 'call', 'page.layout.reset', ...args])
          assert.isFalse(unconfirmed.success)
          assert.include(unconfirmed.output, 'confirm')
          yield* Effect.promise(() => page.getByRole('button', { name: 'Revoke WebMCP', exact: true }).click())
          const revoked = yield* mao(['page', 'call', 'page.state', ...args])
          assert.isFalse(revoked.success)
          assert.include(revoked.output, 'revoked')
          yield* recordOutput({
            name: 'page-cli',
            command: 'mao page tools --remote --pairing <pairing>',
            text: listed.stdout,
            replace: [[dev.url, '<browser-origin>']],
          })
          yield* recordOutput({
            name: 'page-cli-revoked',
            command: 'mao page call page.state --remote --pairing <pairing> (after Revoke WebMCP)',
            text: revoked.output,
            replace: [
              [pairing, '<pairing>'],
              [remote, '<server-origin>'],
            ],
          })
        }),
      180_000,
    )
  })
})
