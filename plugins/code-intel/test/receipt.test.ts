import { assert, describe, it } from '@effect/vitest'
import { fsEdit, fsWrite } from '@notrecode/tools-core/contracts'
import { Effect } from 'effect'
import type { CodeIntelSettings } from '../src/contracts.ts'
import { type ScriptPaths, testWorkspace } from './harness.ts'

const tiny = (scripts: ScriptPaths): CodeIntelSettings => ({
  formatting: { formatters: [{ name: 'tiny', extensions: ['.ts'], command: [scripts.execPath, scripts.formatter, '$FILE'] }] },
  diagnostics: { enabled: false },
})

describe('read receipts after formatting', () => {
  it.live('a second edit after a formatted write passes the receipt, because the formatted state was read back', () =>
    Effect.gen(function* () {
      const workspace = yield* testWorkspace({ codeIntel: scripts => tiny(scripts) })
      const written = yield* workspace.kernel.invoke(fsWrite, { path: 'src/r.ts', content: 'const r = 1   \n' })
      assert.strictEqual(written.formatted, true)
      const edited = yield* workspace.kernel.invoke(fsEdit, { path: 'src/r.ts', edits: [{ old: '= 1', new: '= 2' }] })
      assert.strictEqual(edited.exact, 1)
      assert.strictEqual(yield* workspace.fs.readFileString(workspace.path.join(workspace.root, 'src/r.ts')), 'const r = 2\n')
    }),
  )

  it.live('an unformatted write keeps working as before', () =>
    Effect.gen(function* () {
      const workspace = yield* testWorkspace({ codeIntel: { formatting: { enabled: false } } })
      yield* workspace.kernel.invoke(fsWrite, { path: 'plain.txt', content: 'one\n' })
      const edited = yield* workspace.kernel.invoke(fsEdit, { path: 'plain.txt', edits: [{ old: 'one', new: 'two' }] })
      assert.strictEqual(edited.exact, 1)
    }),
  )
})
