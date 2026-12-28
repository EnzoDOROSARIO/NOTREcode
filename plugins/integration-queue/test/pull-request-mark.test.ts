import { assert, describe, it } from '@effect/vitest'
import { type PullRequestCommit, PullRequestMarks } from '../src/pull-request-mark.ts'

const ada = 'ada@example.com'
const grace = 'grace@example.com'
const head = 'a'.repeat(40)

const commit = (input: {
  readonly id?: string
  readonly parents?: ReadonlyArray<string>
  readonly name?: string
  readonly email?: string
  readonly text: string
}): PullRequestCommit => ({
  commit: input.id ?? '1'.repeat(40),
  parents: input.parents ?? [],
  authorName: input.name ?? 'Ada',
  authorEmail: input.email ?? ada,
  text: input.text,
})

const read = (commits: ReadonlyArray<PullRequestCommit>, own: ReadonlyArray<string> = [ada]) => PullRequestMarks.read({ commits, own })

describe('pull request marks', () => {
  it('reads at and not-taken marks, and does not read a bare #12 as naming one', () => {
    const read1 = read([commit({ text: `feat: copy\n\nPull-Request: #12 at ${head}\n\nMentions #13 and queue item #14` })])
    assert.deepStrictEqual(read1.refusals, [])
    assert.deepStrictEqual(read1.atMarks, [{ number: 12, head }])

    const notTaken = read([commit({ text: 'docs: talks about PR #12\n\nPull-Request: #12 not taken: a note about it' })])
    assert.deepStrictEqual(notTaken.refusals, [])
    assert.deepStrictEqual(notTaken.atMarks, [])

    const bare = read([commit({ text: 'fix: ticket #12 only' })])
    assert.deepStrictEqual(bare.refusals, [])
    assert.deepStrictEqual(bare.atMarks, [])
  })

  it('names pull request 12, PR #12, PR 12 and a github /pull/12 link in any letter case, and refuses an unmarked mention', () => {
    for (const mention of [
      'PRs #12',
      'pull requests 12',
      'Pull request 12',
      'PULL REQUEST #12',
      'PR 12',
      'pr#12',
      'see https://github.com/acme/widget/pull/12',
    ]) {
      const result = read([commit({ id: 'a'.repeat(40), text: `feat: ${mention}` })])
      assert.strictEqual(result.refusals.length, 1, mention)
      assert.strictEqual(result.refusals[0]?.message, `The text of ${'a'.repeat(12)} names pull request #12 but not the commit it was made from.`)
      assert.strictEqual(
        result.refusals[0]?.hint,
        'Add the line `Pull-Request: #12 at <head commit>`, or `Pull-Request: #12 not taken: <why>` when the line holds nothing of it.',
      )
    }
  })

  it('refuses a mark it cannot read, and two marks of one line that give one number different heads', () => {
    const unreadable = read([commit({ text: 'feat: x\n\nPull-Request: #12 at abc123' })])
    assert.strictEqual(unreadable.refusals.length, 1)
    assert.include(unreadable.refusals[0]?.message ?? '', 'cannot be read')
    assert.include(unreadable.refusals[0]?.hint ?? '', 'Pull-Request: #<number> at <40 hex>')

    const conflicting = read([
      commit({ id: '1'.repeat(40), text: `feat: one\n\nPull-Request: #12 at ${head}` }),
      commit({ id: '2'.repeat(40), parents: ['1'.repeat(40)], text: `feat: two\n\nPull-Request: #12 at ${'b'.repeat(40)}` }),
    ])
    assert.strictEqual(conflicting.refusals.length, 1)
    assert.include(conflicting.refusals[0]?.message ?? '', 'two different heads')
    assert.include(conflicting.refusals[0]?.message ?? '', head.slice(0, 12))
    assert.include(conflicting.refusals[0]?.message ?? '', 'b'.repeat(12))
  })

  it('decides own commits by e-mail, letter case ignored, never by name, and refuses with no address to compare', () => {
    const own = read([commit({ name: 'Somebody', email: 'ADA@EXAMPLE.COM', text: 'feat: own address in another case' })])
    assert.deepStrictEqual(own.refusals, [])

    const sameNameOtherAddress = read([commit({ name: 'Ada', email: grace, text: 'feat: another address, same name' })])
    assert.strictEqual(sameNameOtherAddress.refusals.length, 1)
    assert.strictEqual(
      sameNameOtherAddress.refusals[0]?.message,
      `Commit ${'1'.repeat(12)} was written by Ada, and its text does not say which pull request it comes from.`,
    )
    assert.include(sameNameOtherAddress.refusals[0]?.hint ?? '', 'integration-queue.ownAuthors')

    const listed = PullRequestMarks.read({ commits: [commit({ email: grace, name: 'Grace', text: 'feat: listed' })], own: [ada, grace] })
    assert.deepStrictEqual(listed.refusals, [])

    const none = PullRequestMarks.read({ commits: [commit({ email: '', text: 'feat: no address here' })], own: [] })
    assert.strictEqual(none.refusals.length, 1)
    assert.strictEqual(none.refusals[0]?.message, `This host has no address to tell the queue's own commits from others, so nothing lands.`)
    assert.strictEqual(none.refusals[0]?.hint, 'Run `git config --global user.email <address>` here, or fill integration-queue.ownAuthors, then enqueue again.')
  })

  it('a foreign author passes with its own at mark or reachable from a head another commit marks, and not taken does not cover it', () => {
    const marked = read([commit({ email: grace, name: 'Grace', text: `feat: copy\n\nPull-Request: #12 at ${head}` })])
    assert.deepStrictEqual(marked.refusals, [])

    const notTaken = read([commit({ email: grace, name: 'Grace', text: 'feat: docs\n\nPull-Request: #12 not taken: just words' })])
    assert.strictEqual(notTaken.refusals.length, 1)

    const foreign = commit({ id: '2'.repeat(40), parents: ['1'.repeat(40)], email: grace, name: 'Grace', text: 'feat: grace wrote this' })
    const headCommit = commit({ id: head, parents: ['2'.repeat(40)], email: grace, name: 'Grace', text: 'feat: the head' })
    const merge = commit({
      id: '3'.repeat(40),
      parents: [head, '4'.repeat(40)],
      email: ada,
      text: `Merge pull request\n\nPull-Request: #12 at ${head}`,
    })
    const merged = read([merge, headCommit, foreign])
    assert.deepStrictEqual(merged.refusals, [], 'the marked head reaches the foreign author commits')

    const unrelated = commit({ id: '5'.repeat(40), parents: ['4'.repeat(40)], email: grace, name: 'Grace', text: 'feat: unrelated' })
    const mixed = read([merge, headCommit, foreign, unrelated])
    assert.strictEqual(mixed.refusals.length, 1)
    assert.include(mixed.refusals[0]?.message ?? '', 'was written by Grace')
  })
})
