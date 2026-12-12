import { assert, describe, it } from '@effect/vitest'
import { WorkstreamCheck, WorkstreamMarkdown } from '@notrecode/workstream'

/**
 * The markdown is typed and checked (owner follow-up 2026-12-07): front matter and checklist lines decode through Effect
 * Schema, and `WorkstreamCheck.run` fails on a malformed file, a duplicated or unknown id and a dangling reference, the
 * same rules `node --run plans:check` and `workstream.check` apply.
 */

const doc = (front: ReadonlyArray<string>, body: ReadonlyArray<string> = []) => ['---', ...front, '---', '# Title', '', ...body].join('\n')

const stream = { path: 'plans/work/web.md', text: doc(['work: workstream', 'id: ws000001']) }
const phase = { path: 'plans/work/web-1.md', text: doc(['work: phase', 'id: ph000001', 'workstream: ws000001']) }
const plan = (body: ReadonlyArray<string>, extra: ReadonlyArray<string> = ['phases: [ph000001]']) => ({
  path: 'plans/work/files.md',
  text: doc(['work: plan', 'id: pn000001', 'workstream: ws000001', ...extra], body),
})

const rules = (issues: ReadonlyArray<{ readonly rule: string; readonly path: string; readonly line: number }>) =>
  issues.map(issue => [issue.rule, issue.path, issue.line])

describe('WorkstreamMarkdown.read', () => {
  it('tells a work file, a file that is not one and a malformed one apart', () => {
    assert.strictEqual(WorkstreamMarkdown.read({ path: 'README.md', text: '# Readme\n- [ ] a' })._tag, 'NotWork')
    assert.strictEqual(WorkstreamMarkdown.read(plan(['- [ ] A ^aaaa0001']))._tag, 'Work')
    const unknownKey = WorkstreamMarkdown.read({ path: 'x.md', text: doc(['work: plan', 'id: pn000001', 'workstream: ws000001', 'owner: me']) })
    assert.strictEqual(unknownKey._tag, 'Malformed')
    const badKind = WorkstreamMarkdown.read({ path: 'x.md', text: doc(['work: epic', 'id: pn000001']) })
    assert.strictEqual(badKind._tag, 'Malformed')
    const phasesOnPhase = WorkstreamMarkdown.read({ path: 'x.md', text: doc(['work: phase', 'id: ph000002', 'workstream: ws000001', 'phases: [ph000001]']) })
    assert.strictEqual(phasesOnPhase._tag, 'Malformed')
  })

  it('refuses a checklist line whose id mark is not an id, or that carries two', () => {
    const read = WorkstreamMarkdown.read(plan(['- [ ] Fine ^aaaa0001', '- [ ] Bad ^NOPE', '- [ ] Twice ^aaaa0002 ^aaaa0003']))
    assert.strictEqual(read._tag, 'Malformed')
    if (read._tag !== 'Malformed') return
    assert.deepStrictEqual(
      read.issues.map(issue => issue.line),
      [10, 11],
    )
  })
})

describe('WorkstreamCheck.run', () => {
  it('passes a well-formed tree', () => {
    assert.deepStrictEqual(WorkstreamCheck.run({ files: [stream, phase, plan(['- [ ] A ^aaaa0001'])] }), [])
  })

  it('fails on duplicated ids, dangling references, a phase of another workstream and a malformed file, in a fixed order', () => {
    const other = { path: 'plans/work/ops.md', text: doc(['work: workstream', 'id: ws000002'], ['- [ ] A again ^aaaa0001']) }
    const foreignPhase = { path: 'plans/work/ops-1.md', text: doc(['work: phase', 'id: ph000009', 'workstream: ws000002']) }
    const issues = WorkstreamCheck.run({
      files: [
        plan(['- [ ] A ^aaaa0001'], ['phases: [ph000001, ph000404, ph000009]']),
        other,
        stream,
        phase,
        foreignPhase,
        { path: 'plans/work/lost.md', text: doc(['work: plan', 'id: pn000002', 'workstream: ws000404']) },
        { path: 'plans/work/broken.md', text: doc(['work: plan', 'id: oops']) },
      ],
    })
    assert.deepStrictEqual(rules(issues), [
      ['malformed', 'plans/work/broken.md', 1],
      ['dangling-phase', 'plans/work/files.md', 1],
      ['phase-in-another-workstream', 'plans/work/files.md', 1],
      ['duplicate-id', 'plans/work/files.md', 9],
      ['dangling-workstream', 'plans/work/lost.md', 1],
      ['duplicate-id', 'plans/work/ops.md', 7],
    ])
    assert.match(issues[1]?.message ?? '', /ph000404/u)
  })

  it('fails on a landed or landing revision that names an id no work file holds', () => {
    const issues = WorkstreamCheck.run({
      files: [stream, plan(['- [ ] A ^aaaa0001'], [])],
      revisions: [
        { commit: 'c1', description: 'feat\n\nWork-Done: aaaa0001\nChangelog: none' },
        { commit: 'c2', description: 'feat\n\nWork-Item: zzzz0009\nChangelog: none' },
      ],
    })
    assert.deepStrictEqual(
      issues.map(issue => [issue.rule, issue.path]),
      [['unknown-id', 'revision c2']],
    )
  })
})

describe('WorkstreamCheck.run on the Changelog trailer (WH29)', () => {
  it('warns about a pending revision that decides nothing, and never about the empty working copy', () => {
    const issues = WorkstreamCheck.run({
      files: [stream],
      revisions: [
        { commit: 'c1', description: 'feat(web): zoom\n\nChangelog: Zoom any image.' },
        { commit: 'c2', description: 'test: more\n\nChangelog: none' },
        { commit: 'c3', description: 'fix(cli): completions never boot' },
        { commit: 'c4', description: '' },
      ],
    })
    assert.deepStrictEqual(
      issues.map(issue => [issue.rule, issue.severity, issue.path]),
      [['missing-changelog', 'warning', 'revision c3']],
    )
  })
})
