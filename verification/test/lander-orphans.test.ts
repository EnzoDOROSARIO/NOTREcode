import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Record, type Types } from 'effect'
import { landerOrphans } from '../src/checks/lander.ts'

/**
 * `lander/orphans` reports what the gate rule selects, and signals nothing. On a machine with no lander the report path is
 * still provable: `NOTRECODE_ORPHAN_PS_FILE` supplies a recorded `ps` table (the same `--ps-file` the sweep takes), so the
 * verdict, the evidence line and the "no clone configured" refusal do not need a real leak.
 */
const root = '/Users/me/wt/_lander'

const runCheck = (env: Record.ReadonlyRecord<string, string>, files: Record.ReadonlyRecord<string, string> = {}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-lander-orphans-' })
    const written: Types.Mutable<Record.ReadonlyRecord<string, string>> = {}
    for (const [name, content] of Object.entries(files)) {
      written[name] = path.join(directory, name)
      yield* fs.writeFileString(written[name] ?? '', content)
    }
    const resolved = Record.map(env, value => Object.entries(written).reduce((acc, [name, file]) => acc.replaceAll(`{${name}}`, file), value))
    return yield* landerOrphans.run({
      repoRoot: path.resolve(import.meta.dirname, '..', '..'),
      env: resolved,
      platform: 'darwin',
    })
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

const table = (...rows: ReadonlyArray<string>) => ({ ps: `${rows.join('\n')}\n` })

describe('lander/orphans', () => {
  it.effect('fails on a pid-1 process under the clone that outlived the gate budget, and names its pid, age and command', () =>
    Effect.gen(function* () {
      const result = yield* runCheck(
        { NOTRECODE_LANDER_CLONE: root, NOTRECODE_ORPHAN_PS_FILE: '{ps}' },
        table(
          `  701     1 02:00:00 /usr/bin/node ${root}/apps/web/src/dev.ts --port 0`,
          `  702     1 00:01 /usr/bin/node ${root}/apps/web/src/dev.ts --port 0`,
          `  703     1 05:00:00 /usr/bin/node /somewhere/else/dev.ts --port 0`,
        ),
      )
      assert.strictEqual(result.status, 'failed')
      assert.match(result.detail, /1 process\(es\)/u)
      assert.match(result.evidence ?? '', new RegExp(`^701 2h 0m /usr/bin/node ${root}/apps/web/src/dev.ts --port 0$`, 'mu'))
      assert.strictEqual(/702/u.test(result.evidence ?? ''), false)
      assert.strictEqual(/703/u.test(result.evidence ?? ''), false)
    }),
  )

  it.effect('passes on a table with nothing under the clone', () =>
    Effect.gen(function* () {
      const result = yield* runCheck(
        { NOTRECODE_LANDER_CLONE: root, NOTRECODE_ORPHAN_PS_FILE: '{ps}' },
        table(`  801     1 02:00:00 /usr/bin/node /somewhere/else/dev.ts`),
      )
      assert.strictEqual(result.status, 'passed')
      assert.match(result.detail, /no process under \/Users\/me\/wt\/_lander/u)
    }),
  )

  it.effect('reads the clone from the lander config LANDER_CONFIG names, so a lander needs no extra variable', () =>
    Effect.gen(function* () {
      const result = yield* runCheck(
        { LANDER_CONFIG: '{conf}', NOTRECODE_ORPHAN_PS_FILE: '{ps}' },
        {
          ...table(`  901     1 02:00:00 /usr/bin/node ${root}/apps/web/src/dev.ts --port 0`),
          conf: `# written by tooling/land-queue/setup-lander.sh\nLANDER_CLONE=${root}\nLANDER_WT=/elsewhere\n`,
        },
      )
      assert.strictEqual(result.status, 'failed')
      assert.match(result.evidence ?? '', /^901 2h 0m /u)
    }),
  )

  it.effect('skips naming the setup when no clone is configured, instead of guessing a home', () =>
    Effect.gen(function* () {
      const result = yield* runCheck({})
      assert.strictEqual(result.status, 'skipped')
      assert.match(result.detail, /NOTRECODE_LANDER_CLONE/u)
      assert.match(result.detail, /setup-lander\.sh/u)
    }),
  )
})
