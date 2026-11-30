import { assert, describe, it } from '@effect/vitest'
import { Result } from 'effect'
import { PageText } from '../src/text-ops.ts'

const appended = (input: Parameters<typeof PageText.append>[0]): string => {
  const result = PageText.append(input)
  assert.isTrue(Result.isSuccess(result), `expected the append to apply: ${Result.isFailure(result) ? result.failure._tag : ''}`)
  return Result.isSuccess(result) ? result.success : ''
}

describe('spaces: pure page text operations', () => {
  it('appends at the end and keeps the page ending with one newline', () => {
    assert.strictEqual(appended({ text: 'Plan\n', add: 'Step 1' }), 'Plan\nStep 1\n')
    assert.strictEqual(appended({ text: 'Plan', add: 'Step 1' }), 'Plan\nStep 1\n', 'a page with no trailing newline gets one')
    assert.strictEqual(appended({ text: '', add: 'First line' }), 'First line\n')
    assert.strictEqual(appended({ text: 'Plan\n', add: 'Step 1\n' }), 'Plan\nStep 1\n', 'an add that ends with a newline is not doubled')
    assert.strictEqual(appended({ text: 'Plan\n', add: '## Risks\n- one\n' }), 'Plan\n## Risks\n- one\n')
  })

  it('appends under a heading at the end of that section', () => {
    const page = '# Plan\n\nintro\n\n## Steps\n\n- one\n\n## Risks\n\n- r1\n'
    assert.strictEqual(
      appended({ text: page, add: '- two', under: 'Steps' }),
      '# Plan\n\nintro\n\n## Steps\n\n- one\n- two\n\n## Risks\n\n- r1\n',
      'the edit lands before the next heading of the same or a higher level',
    )
    assert.strictEqual(appended({ text: page, add: '- r2', under: 'risks' }), `${page.replace(/\n$/u, '')}\n- r2\n`, 'a heading match is case-insensitive')
    assert.strictEqual(appended({ text: '## Only\n', add: 'body', under: 'Only' }), '## Only\nbody\n', 'the last section runs to the end of the page')
  })

  it('reads a fenced example as body text, so an edit lands after the fence', () => {
    const page = '# Plan\n\n## Steps\n\n- one\n\n```md\n## Risks\nnot a heading\n```\n\n## Risks\n\n- r1\n'
    assert.strictEqual(
      appended({ text: page, add: '- two', under: 'Steps' }),
      '# Plan\n\n## Steps\n\n- one\n\n```md\n## Risks\nnot a heading\n```\n- two\n\n## Risks\n\n- r1\n',
      'the heading inside the closed fence does not end the section',
    )
    assert.strictEqual(
      appended({ text: page, add: '- r2', under: 'Risks' }),
      '# Plan\n\n## Steps\n\n- one\n\n```md\n## Risks\nnot a heading\n```\n\n## Risks\n\n- r1\n- r2\n',
      'the real Risks is the heading that is found',
    )
  })

  it('matches a tilde fence and closes it only with a run at least as long as the opener', () => {
    assert.strictEqual(
      appended({ text: '## Steps\n~~~\n## Risks\n~~~\n## Risks\n- r1\n', add: '- two', under: 'Steps' }),
      '## Steps\n~~~\n## Risks\n~~~\n- two\n\n## Risks\n- r1\n',
    )
    assert.strictEqual(
      appended({ text: '## Steps\n````md\n```\n## Risks\n`````\n## Risks\n- r1\n', add: '- two', under: 'Steps' }),
      '## Steps\n````md\n```\n## Risks\n`````\n- two\n\n## Risks\n- r1\n',
      'a shorter run inside the fence is example text, not a closer',
    )
    assert.strictEqual(
      appended({ text: '## Steps\n~~~\n```\n## Risks\n~~~\n## Risks\n- r1\n', add: '- two', under: 'Steps' }),
      '## Steps\n~~~\n```\n## Risks\n~~~\n- two\n\n## Risks\n- r1\n',
      'a backtick run does not close a tilde fence',
    )
  })

  it('treats an unclosed fence as running to the end of the page', () => {
    assert.strictEqual(appended({ text: '## Steps\n```\n## Risks\n- r1\n', add: '- two', under: 'Steps' }), '## Steps\n```\n## Risks\n- r1\n- two\n')
    const missing = PageText.append({ text: '## Steps\n```\nx\n## Risks\n', add: 'y', under: 'Risks' })
    assert.isTrue(Result.isFailure(missing), 'a heading the unclosed fence swallows is not a target')
    if (Result.isFailure(missing)) assert.deepStrictEqual(missing.failure.headings, ['Steps'])
  })

  it('keeps the heading level rules outside fences', () => {
    assert.strictEqual(
      appended({ text: '## Steps\n### Sub\ntext\n## Next\nz\n', add: '- two', under: 'Steps' }),
      '## Steps\n### Sub\ntext\n- two\n\n## Next\nz\n',
      'a deeper heading stays inside the section',
    )
    assert.strictEqual(
      appended({ text: '## Steps\ntext\n# Top\nz\n', add: '- two', under: 'Steps' }),
      '## Steps\ntext\n- two\n\n# Top\nz\n',
      'a higher heading ends the section',
    )
  })

  it('refuses an append under a heading the page does not have, listing the headings it does', () => {
    const missing = PageText.append({ text: '# Plan\n\n## Steps\n', add: 'x', under: 'Schedule' })
    assert.isTrue(Result.isFailure(missing))
    if (Result.isFailure(missing)) {
      assert.strictEqual(missing.failure._tag, 'AppendTargetNotFound')
      assert.deepStrictEqual(missing.failure.headings, ['Plan', 'Steps'])
      assert.include(missing.failure.hint, 'read the page with spaces.page.read', 'the hint gives the recovery path')
    }
  })

  it('patches each anchor that matches exactly once', () => {
    const result = PageText.patch({
      text: 'Ship the plan.\nThen review it.\n',
      edits: [
        { find: 'Ship', replace: 'Publish' },
        { find: 'review it', replace: 'review the result' },
      ],
    })
    assert.isTrue(Result.isSuccess(result))
    assert.strictEqual(Result.isSuccess(result) ? result.success : '', 'Publish the plan.\nThen review the result.\n')
  })

  it('refuses an anchor that matches zero or several times, and nothing changes', () => {
    const text = 'alpha beta alpha\n'
    const ambiguous = PageText.patch({ text, edits: [{ find: 'alpha', replace: 'gamma' }] })
    assert.isTrue(Result.isFailure(ambiguous))
    if (Result.isFailure(ambiguous)) {
      assert.strictEqual(ambiguous.failure._tag, 'PatchAnchorFailed')
      assert.strictEqual(ambiguous.failure.find, 'alpha')
      assert.strictEqual(ambiguous.failure.matches, 2)
      assert.include(ambiguous.failure.hint, 'exactly once')
    }

    const absent = PageText.patch({ text, edits: [{ find: 'delta', replace: 'gamma' }] })
    assert.isTrue(Result.isFailure(absent))
    if (Result.isFailure(absent)) assert.strictEqual(absent.failure.matches, 0)

    // One applied edit then a failing one: the caller sees the failure, never half the edits.
    const partial = PageText.patch({
      text,
      edits: [
        { find: 'beta', replace: 'BETA' },
        { find: 'alpha', replace: 'gamma' },
      ],
    })
    assert.isTrue(Result.isFailure(partial))
  })

  it('restores by naming the old text as the new target', () => {
    assert.deepStrictEqual(PageText.restoreTarget({ current: 'now', revision: 'then' }), { text: 'then', changed: true })
    assert.deepStrictEqual(PageText.restoreTarget({ current: 'same', revision: 'same' }), { text: 'same', changed: false })
  })
})
