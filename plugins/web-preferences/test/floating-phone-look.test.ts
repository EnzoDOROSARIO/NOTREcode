import { assert, describe, it } from '@effect/vitest'
import { Option, Schema } from 'effect'
import { webBuiltin } from '../src/builtin.ts'

const decode = Schema.decodeUnknownOption(webBuiltin.config)

describe('web.floatingPhoneLook', () => {
  it('is off until somebody turns it on, and takes only on or off', () => {
    assert.deepStrictEqual(Option.getOrThrow(decode({})), {})
    // SAFETY: the document's schema is the JSON schema of this config, with the properties it annotates.
    const schema = Schema.toJsonSchemaDocument(webBuiltin.config).schema as {
      readonly properties: Readonly<Record<string, { readonly default?: unknown }>>
    }
    assert.strictEqual(schema.properties['floatingPhoneLook']?.default, false)
    assert.deepStrictEqual(Option.getOrThrow(decode({ floatingPhoneLook: true })), { floatingPhoneLook: true })
    assert.isTrue(Option.isNone(decode({ floatingPhoneLook: 'dock' })))
  })
})
