import { assert, describe, it } from '@effect/vitest'
import { cacheTokenSources, cacheWriteTokenMissing } from '../src/settings.ts'

/**
 * The aliases the `/v8/artifacts` route resolves, and what a `PUT` is told when there is no write token: the route must
 * never fall back to this installation's owner credential (`secret:SERVER_OWNER`, which carries `@ui` and `@admin`), so a
 * fleet writer holds a key that can fill the cache and nothing more.
 */
describe('the cache route tokens', () => {
  it('takes the write token from the cache settings alone, never from the owner credential', () => {
    // The regression: with no `cache.writeToken` the route carried `secret:SERVER_OWNER`, so every fleet writer needed the
    // owner's token. An installation that configures nothing has no writer, and the refusal says how to give it one.
    assert.deepStrictEqual(cacheTokenSources({ enabled: true }), { readToken: undefined, writeToken: undefined })
    assert.deepStrictEqual(cacheTokenSources({ enabled: true, config: {} }), { readToken: undefined, writeToken: undefined })
    assert.notInclude(JSON.stringify(cacheTokenSources({ enabled: true })), 'SERVER_OWNER', 'nothing falls back to the owner credential')
  })

  it('names the two commands that give a writer a key of its own', () => {
    assert.strictEqual(cacheWriteTokenMissing.error, 'this installation configures no cache write token (cache.writeToken), so a fleet write cannot be cached')
    assert.include(cacheWriteTokenMissing.hint, 'notre secrets set CACHE_WRITE_TOKEN', 'the command that stores a per-machine key')
    assert.include(cacheWriteTokenMissing.hint, "notre config set cache.writeToken 'secret:CACHE_WRITE_TOKEN'", 'and the one that points the cache at it')
    assert.notInclude(cacheWriteTokenMissing.hint, 'SERVER_OWNER', 'the owner credential is not offered as the fix')
    assert.notInclude(cacheWriteTokenMissing.hint, 'config edit', 'no JSON edit is asked for')
  })

  it('resolves the aliases the settings name, and answers nothing when the entry is off', () => {
    assert.deepStrictEqual(cacheTokenSources({ enabled: true, config: { writeToken: 'secret:CACHE_WRITE_TOKEN', readToken: 'secret:CACHE_READ_TOKEN' } }), {
      readToken: 'secret:CACHE_READ_TOKEN',
      writeToken: 'secret:CACHE_WRITE_TOKEN',
    })
    assert.deepStrictEqual(cacheTokenSources({ enabled: true, config: { writeToken: 'secret:CACHE_WRITE_TOKEN' } }), {
      readToken: undefined,
      writeToken: 'secret:CACHE_WRITE_TOKEN',
    })
    assert.isUndefined(cacheTokenSources({ enabled: false, config: { writeToken: 'secret:CACHE_WRITE_TOKEN' } }), 'the entry off mounts no route')
    assert.isUndefined(cacheTokenSources(undefined), 'an installation with no cache settings mounts no route')
  })

  it('ignores a write token the settings do not accept, so a plain string is no key at all', () => {
    // `CacheOptions` refuses a value that is not a `secret:` reference; an undecodable config names nothing, and the route
    // then refuses writes with the hint rather than comparing against the literal.
    assert.deepStrictEqual(cacheTokenSources({ enabled: true, config: { writeToken: 'plain-text-token' } }), {
      readToken: undefined,
      writeToken: undefined,
    })
  })
})
