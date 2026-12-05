import { assert, describe, it } from '@effect/vitest'
import { devConfig } from '../src/dev.ts'

/**
 * A dev or test home is scratch (golden rule 18): it never reads the owner's DSH credentials, so a screenshot of its
 * secrets lists none of their names. `MAOCODE_WEB_ENABLE=ai-accounts` keeps that off too.
 */
const base = { serverPort: 0, reviewMode: undefined, enable: [], modelsAccounts: undefined, defaultModel: undefined }

describe('web dev config', () => {
  it('turns the DSH credential backend off', () => {
    assert.deepStrictEqual(devConfig(base).plugins.builtin['ai-accounts'], { config: { dshCredentials: false } })
  })

  it('keeps it off when the session switches ai-accounts on', () => {
    assert.deepStrictEqual(devConfig({ ...base, enable: ['ai-accounts'] }).plugins.builtin['ai-accounts'], { enabled: true, config: { dshCredentials: false } })
  })
})
