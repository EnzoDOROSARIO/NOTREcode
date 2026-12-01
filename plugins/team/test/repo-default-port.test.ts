import { assert, describe, it } from '@effect/vitest'
import { repoKey } from '../src/repo-key.ts'

describe('repoKey and explicit default ports', () => {
  it('an explicit default port names the same repository as the bare host', () => {
    assert.strictEqual(repoKey('ssh://git@github.com:22/Acme/Repo.git'), 'github.com/acme/repo')
    assert.strictEqual(repoKey('https://github.com:443/acme/repo.git'), 'github.com/acme/repo')
    assert.strictEqual(repoKey('git@github.com:acme/repo.git'), 'github.com/acme/repo')
    assert.strictEqual(repoKey('http://github.com:80/Acme/Repo'), 'github.com/acme/repo')
  })

  it('a custom port and a self-hosted path keep their spelling', () => {
    assert.strictEqual(repoKey('ssh://git@example.test:2222/A/Repo.git'), 'example.test:2222/A/Repo')
    assert.strictEqual(repoKey('https://gitea.local:8443/A/B'), 'gitea.local:8443/A/B')
    assert.strictEqual(repoKey('https://gitea.local:443/A/B'), 'gitea.local/A/B')
  })
})
