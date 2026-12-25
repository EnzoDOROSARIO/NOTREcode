import { assert, describe, it } from '@effect/vitest'
import { LocalNameRules, type OutsideCommit } from '../local-names.ts'

const sha = (letter: string) => letter.repeat(40)

const commit = (letter: string, title: string, parents: ReadonlyArray<string> = []): OutsideCommit => ({
  sha: letter,
  parents,
  author: 't@t',
  title,
})

describe('local names left over from landed work', () => {
  it('reads the names with one commit that no remote has', () => {
    const text = [
      `l-mine\t\t${sha('a')}`,
      `l-mine\tgit\t${sha('a')}`,
      `l-pushed\t\t${sha('b')}`,
      `l-pushed\torigin\t${sha('b')}`,
      // Gone from origin: jj keeps an entry that is not present.
      `l-gone\t\t${sha('c')}`,
      'l-gone\torigin\tabsent',
      'l-split\t\tconflict',
      'l-deleted\t\tabsent',
      `"l odd"\t\t${sha('d')}`,
      '',
    ].join('\n')
    assert.deepStrictEqual(LocalNameRules.parseNames(text), [
      { name: 'l-mine', sha: sha('a') },
      { name: 'l-gone', sha: sha('c') },
    ])
  })

  it('finds the commits of a name that the base lacks, through merges', () => {
    const commits = LocalNameRules.parseCommits('d\tb c\tt@t\tmerge\nb\ta\tt@t\tfeat: b\nc\ta\tt@t\tfeat: c\ttabbed\ne\ta\tt@t\tfeat: e\n')
    const outside = LocalNameRules.outsideOf(
      [
        { name: 'l-merge', sha: 'd' },
        { name: 'l-on-base', sha: 'a' },
      ],
      commits,
    )
    assert.deepStrictEqual((outside.get('l-merge') ?? []).map(each => each.sha).toSorted(), ['b', 'c', 'd'])
    assert.deepStrictEqual(outside.get('l-on-base'), [])
    assert.strictEqual(commits[2]?.title, 'feat: c\ttabbed')
  })

  it('counts work as landed only when title and patch are both on the base', () => {
    const titles = LocalNameRules.parseTitles('m1\tfeat: a\nm2\tfeat: a\nm3\tfeat: b\n')
    const patches = LocalNameRules.parsePatches('p1 a\np9 m1\np1 m2\np2 b\np3 m3\np1 c\n')
    const landed = (...commits: ReadonlyArray<OutsideCommit>) => LocalNameRules.landed({ commits, titles, patches })
    assert.isTrue(landed(commit('a', 'feat: a')), 'the second namesake has the same patch')
    assert.isTrue(landed(), 'the tip itself is on the base')
    assert.isTrue(landed(commit('a', 'feat: a'), commit('e', '')), 'an empty commit without a title')
    assert.isFalse(landed(commit('b', 'feat: b')), 'the title alone')
    assert.isFalse(landed(commit('c', 'feat: other')), 'the patch alone')
    assert.isFalse(landed(commit('c', '')), 'a change without a title')
    assert.isFalse(landed(commit('a', 'feat: a'), commit('b', 'feat: b')), 'one of two')
  })

  it('asks for the content of names that may have landed, and of their namesakes', () => {
    const titles = LocalNameRules.parseTitles('m1\tfeat: a\nm2\tfeat: a\n')
    const outside = new Map([
      ['l-a', [commit('a', 'feat: a')]],
      ['l-open', [commit('b', 'feat: a'), commit('c', 'feat: new')]],
    ])
    assert.deepStrictEqual(LocalNameRules.wanted(outside, titles), ['a', 'm1', 'm2'])
  })

  it('compares the changed files before any patch', () => {
    const titles = LocalNameRules.parseTitles('m1\tfeat: a\nm2\tfeat: a\n')
    const files = LocalNameRules.parseFiles('commit a\n\nA\tx\nM\ty\ncommit m1\n\nA\tx\ncommit m2\n\nA\tx\nM\ty\ncommit b\n\nD\tx\nM\ty\ncommit e\n')
    assert.strictEqual(files.get('a'), 'A\tx\nM\ty')
    const same = (...commits: ReadonlyArray<OutsideCommit>) => LocalNameRules.sameFiles({ commits, titles, files })
    assert.isTrue(same(commit('a', 'feat: a')), 'the second namesake changes the same files')
    assert.isTrue(same(commit('e', '')), 'a commit that changes no file')
    assert.isFalse(same(commit('b', 'feat: a')), 'the same files, one of them deleted')
    assert.isFalse(same(commit('a', '')), 'files without a title')
    assert.isFalse(same(commit('unread', 'feat: a')), 'a commit git did not print')
  })

  it('sees a thread id in a name', () => {
    for (const name of ['l-1278-base', 'fix/7f03-x', 'l-e577-settings', 'batch-fdc8']) assert.isTrue(LocalNameRules.namesThread(name), name)
    for (const name of ['l-lost-reds', 'fix/dead-code', 'l-select-coverage-2', 'l-123']) assert.isFalse(LocalNameRules.namesThread(name), name)
  })

  it('finds a name in a text only as a word of its own', () => {
    for (const text of ['- [ ] land `l-a`', 'l-a', 'on l-a.', 'l-a-2 and l-a, then']) assert.isTrue(LocalNameRules.namedIn('l-a', text), text)
    for (const text of ['', 'l-a-2', 'xl-a', 'fix/l-a', 'l-a/more', 'l-a.ts']) assert.isFalse(LocalNameRules.namedIn('l-a', text), text)
  })
})
