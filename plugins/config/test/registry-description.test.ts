import { assert, describe, it } from '@effect/vitest'
import { builtin } from '@maocode/runtime'
import { Schema } from 'effect'
import { SettingsCatalog } from '../src/index.ts'

/** A refined string whose own check carries an annotation: its JSON Schema nests the field's description under `allOf`. */
const Reference = Schema.String.check(Schema.isPattern(/^secret:[A-Za-z0-9_]+$/u)).annotate({ format: 'secret-ref' })

const fixture = builtin({
  id: 'fixture-described',
  description: 'x',
  enabledByDefault: false,
  config: Schema.Struct({
    token: Schema.optionalKey(Reference).annotate({ description: 'The token a write needs, as a secret reference.' }),
  }),
  plugins: () => [],
})

describe('a built-in setting reads its description', () => {
  it('from a refined field whose JSON Schema keeps it under allOf', () => {
    const setting = SettingsCatalog.make({ builtins: [fixture] }).settings.find(each => each.info.key === 'fixture-described.token')
    assert.strictEqual(setting?.info.description, 'The token a write needs, as a secret reference.')
  })
})

describe('a plugin group says when a surface must not offer its switch (owner r26 #6)', () => {
  it('carries the surfaces a built-in hosts and whether it is core', () => {
    const hosting = builtin({
      id: 'fixture-host',
      description: 'x',
      enabledByDefault: true,
      config: Schema.Struct({}),
      manifest: { hosts: ['web'] },
      plugins: () => [],
    })
    const core = builtin({
      id: 'fixture-core',
      description: 'x',
      enabledByDefault: true,
      config: Schema.Struct({}),
      manifest: { core: true },
      plugins: () => [],
    })
    const plugins = SettingsCatalog.make({ builtins: [hosting, core, fixture] }).plugins
    assert.deepStrictEqual(plugins.find(each => each.id === 'fixture-host')?.hosts, ['web'])
    assert.strictEqual(plugins.find(each => each.id === 'fixture-core')?.core, true)
    assert.strictEqual(plugins.find(each => each.id === 'fixture-described')?.hosts, undefined)
  })
})
