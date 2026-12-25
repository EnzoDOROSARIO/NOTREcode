import { assert, describe, it } from '@effect/vitest'
import { judgeAskingGuards } from '../asking-guard-verdict.ts'
import { askingGuards } from '../rules/asking-guards.ts'

const scan = (text: string) => askingGuards.scan({ path: 'plugins/x/src/plugin.ts', text })

describe('asking guards', () => {
  it('tells a guard that asks, a marked switch and a settings file written by hand', () => {
    assert.strictEqual(scan(`guard: () => Effect.succeed(Verdict.ask('why'))`), 'asks')
    assert.strictEqual(scan(`personSettings: ['enabled', 'rules'],`), 'marked')
    assert.strictEqual(scan(`personSettings: ['rules'],`), undefined)
    assert.strictEqual(scan(`yield* ConfigFile.writeJson(file, next)`), 'writes settings')
  })

  it('refuses a plugin that asks with an open switch, a write past the store, and a reason nothing needs', () => {
    const judged = (found: Parameters<typeof judgeAskingGuards>[0]) =>
      judgeAskingGuards(found, new Map([['plugins/a/src/a.ts', 'its own operations']])).map(offense => offense.message.split(' ', 1)[0])
    assert.deepStrictEqual(judged(new Map([['plugins/a/src/a.ts', 'asks']])), [])
    assert.deepStrictEqual(judged(new Map([['plugins/a/src/a.ts', 'asks'], ['plugins/b/src/b.ts', 'asks'], ['plugins/c/src/c.ts', 'writes settings']])), ['plugins/b/src/b.ts', 'plugins/c/src/c.ts']) // prettier-ignore
    assert.deepStrictEqual(
      judged(
        new Map([
          ['plugins/a/src/a.ts', 'asks'],
          ['plugins/a/src/builtin.ts', 'marked'],
        ]),
      ),
      ['stale'],
    )
  })
})
