import { assert, describe, it } from '@effect/vitest'
import { fsApplyPatch, fsWrite } from '@notrecode/tools-core/contracts'
import { Effect } from 'effect'
import type { CodeIntelSettings } from '../src/contracts.ts'
import { codeDiagnostics, codeSymbols } from '../src/contracts.ts'
import { type ScriptPaths, testWorkspace } from './harness.ts'

const fakeServers = (
  scripts: ScriptPaths,
  environment: Record<string, string> = {},
  diagnostics: CodeIntelSettings['diagnostics'] = {},
): CodeIntelSettings => ({
  formatting: { enabled: false },
  diagnostics: { timeoutMs: 1_000, startTimeoutMs: 4_000, ...diagnostics },
  servers: [
    {
      language: 'typescript',
      extensions: ['.ts', '.tsx'],
      command: [scripts.execPath, scripts.lsp],
      environment,
    },
  ],
})

describe('diagnostics after edits and through code.diagnostics', () => {
  it.live(
    'appends the diagnostics for the file just written, errors first, 1-based and relative',
    () =>
      Effect.gen(function* () {
        const workspace = yield* testWorkspace({ codeIntel: scripts => fakeServers(scripts) })
        const written = yield* workspace.kernel.invoke(fsWrite, { path: 'src/a.ts', content: 'warn here\nconst a = BOOM\n' })
        assert.deepStrictEqual(written.diagnostics, [
          { file: 'src/a.ts', line: 2, col: 1, severity: 'error', message: 'boom here' },
          { file: 'src/a.ts', line: 1, col: 3, severity: 'warning', message: 'warning here' },
        ])
      }),
    10_000,
  )

  it.live(
    'reports an empty diagnostics list when the server answered with none',
    () =>
      Effect.gen(function* () {
        const workspace = yield* testWorkspace({ codeIntel: scripts => fakeServers(scripts) })
        const written = yield* workspace.kernel.invoke(fsWrite, { path: 'clean.ts', content: 'const clean = 1\n' })
        assert.deepStrictEqual(written.diagnostics, [])
      }),
    10_000,
  )

  it.live(
    'adds diagnostics for files a patch changed',
    () =>
      Effect.gen(function* () {
        const workspace = yield* testWorkspace({ codeIntel: scripts => fakeServers(scripts) })
        const patched = yield* workspace.kernel.invoke(fsApplyPatch, {
          patch: '*** Begin Patch\n*** Add File: src/p.ts\n+const p = BOOM\n*** End Patch\n',
        })
        assert.deepStrictEqual(patched.diagnostics, [{ file: 'src/p.ts', line: 1, col: 1, severity: 'error', message: 'boom here' }])
      }),
    10_000,
  )

  it.live(
    'omits diagnostics for extensions no server covers, without failing the write',
    () =>
      Effect.gen(function* () {
        const workspace = yield* testWorkspace({ codeIntel: scripts => fakeServers(scripts) })
        const written = yield* workspace.kernel.invoke(fsWrite, { path: 'script.py', content: 'x = 1\n' })
        assert.notProperty(written, 'diagnostics')
      }),
    10_000,
  )

  it.live(
    'keeps the edit when no diagnostics arrive within the bounded wait',
    () =>
      Effect.gen(function* () {
        const workspace = yield* testWorkspace({
          codeIntel: scripts => fakeServers(scripts, { FAKE_LSP_SILENT: '1' }, { timeoutMs: 100 }),
        })
        const written = yield* workspace.kernel.invoke(fsWrite, { path: 'quiet.ts', content: 'const quiet = 1   \n' })
        assert.notProperty(written, 'diagnostics')
        assert.strictEqual(yield* workspace.fs.readFileString(workspace.path.join(workspace.root, 'quiet.ts')), 'const quiet = 1   \n')
      }),
    10_000,
  )

  it.live(
    'starts one server per workspace and language for several edits',
    () =>
      Effect.gen(function* () {
        const workspace = yield* testWorkspace({ codeIntel: scripts => fakeServers(scripts, { FAKE_LSP_COUNT_FILE: `${scripts.root}/starts.log` }) })
        yield* workspace.kernel.invoke(fsWrite, { path: 'one.ts', content: 'const one = 1\n' })
        yield* workspace.kernel.invoke(fsWrite, { path: 'two.ts', content: 'const two = BOOM\n' })
        const starts = yield* workspace.fs.readFileString(workspace.path.join(workspace.root, 'starts.log'))
        assert.deepStrictEqual(
          starts.split('\n').filter(line => line !== ''),
          ['start'],
        )
      }),
    10_000,
  )

  it.live(
    'code.diagnostics answers for paths with a server, reports the rest as unchecked',
    () =>
      Effect.gen(function* () {
        const workspace = yield* testWorkspace({
          files: { 'src/a.ts': 'const a = BOOM\n', 'script.py': 'x = 1\n' },
          codeIntel: scripts => fakeServers(scripts),
        })
        const result = yield* workspace.kernel.invoke(codeDiagnostics, { paths: ['src/a.ts', 'script.py', '../escape.ts'] })
        assert.deepStrictEqual(result.checked, ['src/a.ts'])
        assert.deepStrictEqual(result.diagnostics, [{ file: 'src/a.ts', line: 1, col: 1, severity: 'error', message: 'boom here' }])
        assert.deepStrictEqual(
          result.unchecked.map(entry => entry.file),
          ['script.py', '../escape.ts'],
        )
        assert.match(result.unchecked[0]?.reason ?? '', /no language server covers this file/u)
        assert.match(result.unchecked[1]?.reason ?? '', /leaves the workspace root/u)
        assert.isFalse(result.truncated)
      }),
    10_000,
  )

  it.live(
    'code.diagnostics caps the list at the configured limit and says it truncated',
    () =>
      Effect.gen(function* () {
        const workspace = yield* testWorkspace({
          files: { 'src/both.ts': 'warn here\nconst b = BOOM\n' },
          codeIntel: scripts => fakeServers(scripts, {}, { limit: 1 }),
        })
        const result = yield* workspace.kernel.invoke(codeDiagnostics, { paths: ['src/both.ts'] })
        assert.deepStrictEqual(result.diagnostics, [{ file: 'src/both.ts', line: 2, col: 1, severity: 'error', message: 'boom here' }])
        assert.isTrue(result.truncated)
      }),
    10_000,
  )

  it.live(
    'code.diagnostics reports a silent server as unchecked, naming the bounded wait',
    () =>
      Effect.gen(function* () {
        const workspace = yield* testWorkspace({
          files: { 'src/quiet.ts': 'const quiet = 1\n' },
          codeIntel: scripts => fakeServers(scripts, { FAKE_LSP_SILENT: '1' }, { timeoutMs: 100 }),
        })
        const result = yield* workspace.kernel.invoke(codeDiagnostics, { paths: ['src/quiet.ts'] })
        assert.deepStrictEqual(result.checked, [])
        assert.match(result.unchecked[0]?.reason ?? '', /did not answer within 100 ms/u)
      }),
    10_000,
  )

  it.live(
    'code.symbols returns workspace symbols inside the root, with 1-based positions and the caps applied',
    () =>
      Effect.gen(function* () {
        const workspace = yield* testWorkspace({
          files: { 'src/a.ts': 'const a = 1\n' },
          codeIntel: scripts => fakeServers(scripts),
        })
        const all = yield* workspace.kernel.invoke(codeSymbols, { query: 'greet' })
        assert.deepStrictEqual(all.servers, ['typescript'])
        assert.deepStrictEqual(all.symbols, [
          { name: 'greet', kind: 'function', file: 'src/a.ts', line: 5, col: 3, container: 'mod' },
          { name: 'main', kind: 'function', file: 'src/a.ts', line: 10, col: 1, container: null },
        ])
        assert.isFalse(all.truncated)
        assert.isNull(all.note)
        const capped = yield* workspace.kernel.invoke(codeSymbols, { query: 'greet', limit: 1 })
        assert.deepStrictEqual(
          capped.symbols.map(symbol => symbol.name),
          ['greet'],
        )
        assert.isTrue(capped.truncated)
      }),
    10_000,
  )

  it.live('code.symbols explains an empty answer when no server serves the language', () =>
    Effect.gen(function* () {
      const workspace = yield* testWorkspace({ codeIntel: { servers: [{ language: 'typescript', disabled: true }] } })
      const result = yield* workspace.kernel.invoke(codeSymbols, { query: 'anything' })
      assert.deepStrictEqual(result.symbols, [])
      assert.match(result.note ?? '', /no typescript language server is configured/u)
    }),
  )
})
