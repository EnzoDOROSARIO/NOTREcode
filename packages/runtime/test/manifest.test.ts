import { assert, describe, it } from '@effect/vitest'
import { Cause, Exit, Schema } from 'effect'
import { PluginManifest, requiredPlugins } from '../src/manifest.ts'

const decode = (value: Schema.Json) => Schema.decodeUnknownExit(PluginManifest)(value, { onExcessProperty: 'error', errors: 'all' })

const failureMessage = (value: Schema.Json): string => {
  const exit = decode(value)
  assert.isTrue(Exit.isFailure(exit), `expected a decode failure for ${JSON.stringify(value)}`)
  return Exit.isFailure(exit) ? Cause.pretty(exit.cause) : ''
}

describe('PluginManifest requirements', () => {
  it('accepts a plugin id with a version, a plugin API range, resources and a placement', () => {
    const exit = decode({
      id: 'greeter',
      version: '0.1.0',
      requires: {
        plugins: ['threads', { id: 'greeter-fan', version: '^1.2' }],
        maocode: '^1',
        resources: { binaries: ['git'], env: ['GITHUB_TOKEN'], memoryMb: 512 },
      },
      placement: 'worker',
    })
    assert.isTrue(Exit.isSuccess(exit), Exit.isFailure(exit) ? Cause.pretty(exit.cause) : '')
  })

  it('accepts a manifest with no requirements at all', () => {
    assert.isTrue(Exit.isSuccess(decode({ id: 'plain' })))
  })

  it('rejects a plugin dependency whose version is not a range, naming the range', () => {
    assert.include(failureMessage({ id: 'g', requires: { plugins: [{ id: 'fan', version: 'abc' }] } }), 'version range')
  })

  it('rejects a plugin API range that is not a range', () => {
    assert.include(failureMessage({ id: 'g', requires: { maocode: 'nope' } }), 'version range')
  })

  it('rejects an env var name that is not an identifier', () => {
    assert.include(failureMessage({ id: 'g', requires: { resources: { env: ['lower-case-bad'] } } }), 'environment variable name')
  })

  it('rejects a zero or fractional memory requirement', () => {
    assert.isTrue(Exit.isFailure(decode({ id: 'g', requires: { resources: { memoryMb: 0 } } })))
    assert.isTrue(Exit.isFailure(decode({ id: 'g', requires: { resources: { memoryMb: 1.5 } } })))
  })

  it('rejects an unknown placement', () => {
    assert.include(failureMessage({ id: 'g', placement: 'cloud' }), 'placement')
  })
})

describe('requiredPlugins', () => {
  it('turns ids and ranges into one shape', () => {
    const manifest = decode({ id: 'g', requires: { plugins: ['threads', { id: 'greeter', version: '^1.2' }] } })
    assert.isTrue(Exit.isSuccess(manifest))
    if (!Exit.isSuccess(manifest)) return
    assert.deepStrictEqual(requiredPlugins(manifest.value), [
      { id: 'threads', range: undefined },
      { id: 'greeter', range: '^1.2' },
    ])
  })
})
