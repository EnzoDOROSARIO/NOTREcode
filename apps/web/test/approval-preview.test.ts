import { assert, describe, it } from '@effect/vitest'
import { describeApproval, shortPath } from '../src/web/views/approval-preview.ts'

/**
 * What the approval card reads first (owner round 38, item 2; Claude Code's and Codex's prompts): the action and its
 * target, how risky it is, and what will change — never the tool's internal name, a raw temp path or key-values.
 */
describe('the approval card’s reading of a parked call', () => {
  const cwd = '/var/folders/_p/mx79mqqn6ss8755q205k8_340000gn/T/notrecode-multiplayer-composer-mhNLut/outside'

  it('a long working directory keeps its last two folders; a path inside it reads relative', () => {
    assert.strictEqual(shortPath({ path: cwd }), '…/notrecode-multiplayer-composer-mhNLut/outside')
    assert.strictEqual(shortPath({ path: '/work/app' }), '/work/app')
    assert.strictEqual(shortPath({ path: `${cwd}/src/a.ts`, cwd }), 'src/a.ts')
    assert.strictEqual(shortPath({ path: 'notes.txt', cwd }), 'notes.txt')
  })

  it('a Windows path outside the project is flagged, one inside reads relative, in either separator', () => {
    const win = 'C:\\Users\\me\\app'
    assert.strictEqual(shortPath({ path: 'C:\\Users\\me\\app\\src\\a.ts', cwd: win }), 'src/a.ts')
    assert.strictEqual(shortPath({ path: 'c:/users/me/app/a.ts', cwd: win }), 'a.ts')
    assert.strictEqual(shortPath({ path: 'C:\\Windows\\system32\\drivers\\x' }), '…/drivers/x')
    const risk = (path: string) => describeApproval({ operation: 'fs.write', label: 'Fs write', input: { path, content: 'x' }, cwd: win }).risk
    assert.strictEqual(risk('C:\\Windows\\system32\\x'), 'Outside the project')
    assert.strictEqual(risk('..\\other\\x'), 'Outside the project')
    assert.strictEqual(risk('src\\..\\..\\x'), 'Outside the project')
    assert.isNull(risk('C:\\Users\\me\\app\\src\\x'))
    assert.isNull(risk('src\\x'))
  })

  it('a write leads with Write and its file, previews its lines as additions, and is not risky inside the project', () => {
    const read = describeApproval({ operation: 'fs.write', label: 'Fs write', input: { path: 'notes.txt', content: 'plan\nretry three times\n' }, cwd })
    assert.deepInclude(read, { verb: 'Write', noun: 'a file', target: 'notes.txt', risk: null })
    assert.deepStrictEqual(read.lines, [
      { sign: '+', text: 'plan' },
      { sign: '+', text: 'retry three times' },
    ])
  })

  it('an edit previews what goes and what comes; a path outside the project is flagged', () => {
    const read = describeApproval({ operation: 'fs.edit', label: 'Fs edit', input: { path: '/etc/hosts', edits: [{ old: 'a', new: 'b' }] }, cwd })
    assert.deepInclude(read, { verb: 'Edit', target: '/etc/hosts', risk: 'Outside the project' })
    assert.deepStrictEqual(read.lines, [
      { sign: '-', text: 'a' },
      { sign: '+', text: 'b' },
    ])
  })

  it('a command reads Run with the command line; a destructive one says so', () => {
    const run = describeApproval({ operation: 'shell.run', label: 'Shell run', input: { command: 'pnpm test' }, cwd })
    assert.deepInclude(run, { verb: 'Run', target: 'pnpm test', risk: 'Runs a command' })
    assert.deepStrictEqual(run.lines, [{ sign: '$', text: 'pnpm test' }])
    assert.strictEqual(describeApproval({ operation: 'shell.run', label: 'Shell run', input: { command: 'rm -rf build' }, cwd }).risk, 'Deletes files')
  })

  it('a patch names its files and keeps its diff lines; a deleted file is flagged', () => {
    const patch = '*** Begin Patch\n*** Update File: src/a.ts\n-old\n+new\n*** Delete File: src/b.ts\n*** End Patch'
    const read = describeApproval({ operation: 'fs.applyPatch', label: 'Fs apply patch', input: { patch }, cwd })
    assert.deepInclude(read, { verb: 'Patch', target: 'src/a.ts, src/b.ts', risk: 'Deletes files' })
    assert.deepStrictEqual(
      read.lines.filter(line => line.sign !== ' '),
      [
        { sign: '-', text: 'old' },
        { sign: '+', text: 'new' },
      ],
    )
  })

  it('another tool’s diff reads as its change and its command as the line it runs (Codex’s file_change and shell)', () => {
    const diff = 'math.js\n@@ -1 +1,2 @@\n const add = (a, b) => a + b;\n+export const sub = (a, b) => a - b;\n'
    const edit = describeApproval({ operation: 'file_change', label: 'Edit', input: { changes: [{ path: 'math.js', diff: '' }], diff }, cwd: null })
    assert.deepStrictEqual(edit.lines, [
      { sign: ' ', text: 'math.js' },
      { sign: ' ', text: '@@ -1 +1,2 @@' },
      { sign: ' ', text: ' const add = (a, b) => a + b;' },
      { sign: '+', text: 'export const sub = (a, b) => a - b;' },
    ])
    const run = describeApproval({ operation: 'shell', label: 'Run', input: { command: 'sleep 90 && echo SLEPT', description: 'wait' }, cwd: null })
    assert.deepStrictEqual(run.lines, [
      { sign: '$', text: 'sleep 90 && echo SLEPT' },
      { sign: ' ', text: 'description: wait' },
    ])
  })

  it('any other tool reads by its title with its arguments as lines; a redacted call previews nothing', () => {
    const other = describeApproval({ operation: 'fixture.journal', label: 'Fixture journal', input: { note: 'one' }, cwd: null })
    assert.deepInclude(other, { verb: 'Fixture journal', target: '', risk: null })
    assert.deepStrictEqual(other.lines, [{ sign: ' ', text: 'note: one' }])
    assert.deepInclude(describeApproval({ operation: 'fs.write', label: 'Fs write', input: '[redacted:arguments]', cwd }), {
      verb: 'Write',
      noun: 'a file',
      target: '',
      lines: [],
    })
  })
})
