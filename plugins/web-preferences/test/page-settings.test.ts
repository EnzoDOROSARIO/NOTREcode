import { assert, describe, it } from '@effect/vitest'
import { webBuiltin } from '../src/builtin.ts'

describe('web settings the page reads', () => {
  // The page reads web.* through `config.values`, which answers only the declared keys: an undeclared one reads as its
  // default whatever is set (web.newestAtBottom off left a phone's lists newest at the bottom).
  it('declares every web setting, and nothing the config does not hold', () => {
    assert.deepStrictEqual([...webBuiltin.pageSettings].sort(), Object.keys(webBuiltin.config.fields).sort())
  })
})
