import { assert, describe, it } from '@effect/vitest'
import { pickRemote, Remotes, repoKey } from '../src/repo-key.ts'

const github = 'github.com/astahmer/dshfiles'

describe('repoKey', () => {
  it('puts every spelling of one remote under one key', () => {
    for (const url of [
      'git@github.com:Astahmer/dshfiles.git',
      'git@github.com:Astahmer/dshfiles',
      'https://github.com/Astahmer/dshfiles',
      'https://github.com/Astahmer/dshfiles.git',
      'https://github.com/Astahmer/dshfiles/',
      'ssh://git@github.com/Astahmer/dshfiles.git',
      'ssh://git@GitHub.com/Astahmer/dshfiles',
    ])
      assert.strictEqual(repoKey(url), github, url)
  })

  it('lowercases the path on the three hosts that ignore its case', () => {
    assert.strictEqual(repoKey('https://gitlab.com/Group/Sub'), 'gitlab.com/group/sub')
    assert.strictEqual(repoKey('git@bitbucket.org:Team/Repo.git'), 'bitbucket.org/team/repo')
  })

  it('keeps the path case on any other host', () => {
    assert.strictEqual(repoKey('https://gitea.local/A/B'), 'gitea.local/A/B')
    assert.strictEqual(repoKey('git@gitea.local:A/B.git'), 'gitea.local/A/B')
  })

  it('refuses a local path, an empty remote and one without a repository path', () => {
    assert.isUndefined(repoKey('file:///x'))
    assert.isUndefined(repoKey(''))
    assert.isUndefined(repoKey('  '))
    assert.isUndefined(repoKey('https://github.com'))
    assert.isUndefined(repoKey('/Users/astahmer/dev/app'))
  })

  it('reads the remotes jj and git print, in their order', () => {
    assert.deepStrictEqual(Remotes.jj('origin git@github.com:acme/app.git\nupstream https://github.com/acme/upstream\n'), [
      { name: 'origin', url: 'git@github.com:acme/app.git' },
      { name: 'upstream', url: 'https://github.com/acme/upstream' },
    ])
    assert.deepStrictEqual(Remotes.git('origin\tgit@github.com:acme/app.git (fetch)\norigin\tgit@github.com:acme/app.git (push)\n'), [
      { name: 'origin', url: 'git@github.com:acme/app.git' },
    ])
  })

  it('picks origin, then upstream, then the first remote', () => {
    const upstream = { name: 'upstream', url: 'https://github.com/acme/upstream' }
    const origin = { name: 'origin', url: 'git@github.com:acme/app.git' }
    const other = { name: 'fork', url: 'https://github.com/someone/app' }
    assert.deepStrictEqual(pickRemote([upstream, origin, other]), origin)
    assert.deepStrictEqual(pickRemote([upstream, other]), upstream)
    assert.deepStrictEqual(pickRemote([other]), other)
    assert.isUndefined(pickRemote([]))
  })
})
