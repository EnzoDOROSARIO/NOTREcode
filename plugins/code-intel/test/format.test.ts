import { assert, describe, it } from '@effect/vitest'
import { fsApplyPatch, fsEdit, fsRead, fsWrite } from '@notrecode/tools-core/contracts'
import { Effect } from 'effect'
import type { CodeIntelSettings } from '../src/contracts.ts'
import { Formatting } from '../src/format.ts'
import { formatterSource, type ScriptPaths, testWorkspace } from './harness.ts'

const tinyFormatting = (scripts: ScriptPaths, extra: CodeIntelSettings['formatting'] = {}): CodeIntelSettings => ({
  formatting: {
    formatters: [
      {
        name: 'tiny',
        extensions: ['.ts', '.tsx'],
        command: [scripts.execPath, scripts.formatter, '$FILE'],
      },
    ],
    ...extra,
  },
})

describe('format on write', () => {
  it.live('formats the file fs.write created and reports formatted: true', () =>
    Effect.gen(function* () {
      const workspace = yield* testWorkspace({ codeIntel: scripts => tinyFormatting(scripts) })
      const written = yield* workspace.kernel.invoke(fsWrite, { path: 'src/a.ts', content: 'const a = 1   \nconst b = 2\t\n' })
      assert.strictEqual(written.formatted, true)
      assert.isUndefined(written.formatError)
      assert.strictEqual(yield* workspace.fs.readFileString(workspace.path.join(workspace.root, 'src/a.ts')), 'const a = 1\nconst b = 2\n')
    }),
  )

  it.live('keeps the edit when the formatter fails and reports the failure in formatError', () =>
    Effect.gen(function* () {
      const workspace = yield* testWorkspace({
        codeIntel: scripts =>
          tinyFormatting(scripts, {
            formatters: [
              {
                name: 'refusing',
                extensions: ['.ts'],
                command: [scripts.execPath, scripts.formatter, '$FILE'],
                environment: { TINY_FORMAT_FAIL: '1' },
              },
            ],
          }),
      })
      const written = yield* workspace.kernel.invoke(fsWrite, { path: 'src/a.ts', content: 'const a = 1   \n' })
      assert.isUndefined(written.formatted)
      assert.match(written.formatError ?? '', /refusing exited 3/u)
      assert.match(written.formatError ?? '', /refused this file/u)
      assert.strictEqual(yield* workspace.fs.readFileString(workspace.path.join(workspace.root, 'src/a.ts')), 'const a = 1   \n')
    }),
  )

  it.live('bounds a slow formatter, keeps the edit and names the timeout', () =>
    Effect.gen(function* () {
      const workspace = yield* testWorkspace({
        codeIntel: scripts =>
          tinyFormatting(scripts, {
            timeoutMs: 100,
            formatters: [
              {
                name: 'slow',
                extensions: ['.ts'],
                command: [scripts.execPath, scripts.formatter, '$FILE'],
                environment: { TINY_FORMAT_SLEEP_MS: '3000' },
              },
            ],
          }),
      })
      const written = yield* workspace.kernel.invoke(fsWrite, { path: 'slow.ts', content: 'const a = 1   \n' })
      assert.match(written.formatError ?? '', /slow timed out after 100 ms/u)
      assert.strictEqual(yield* workspace.fs.readFileString(workspace.path.join(workspace.root, 'slow.ts')), 'const a = 1   \n')
    }),
  )

  it.live('leaves a file with no matching formatter untouched and adds no formatted field', () =>
    Effect.gen(function* () {
      const workspace = yield* testWorkspace({ codeIntel: scripts => tinyFormatting(scripts) })
      const written = yield* workspace.kernel.invoke(fsWrite, { path: 'notes.md', content: 'trailing   \n' })
      assert.notProperty(written, 'formatted')
      assert.notProperty(written, 'formatError')
      assert.strictEqual(yield* workspace.fs.readFileString(workspace.path.join(workspace.root, 'notes.md')), 'trailing   \n')
    }),
  )

  it.live('does nothing when formatting is disabled, even with configured formatters', () =>
    Effect.gen(function* () {
      const workspace = yield* testWorkspace({
        codeIntel: scripts => ({ formatting: { ...tinyFormatting(scripts).formatting, enabled: false } }),
      })
      const written = yield* workspace.kernel.invoke(fsWrite, { path: 'a.ts', content: 'const a = 1   \n' })
      assert.notProperty(written, 'formatted')
      assert.strictEqual(yield* workspace.fs.readFileString(workspace.path.join(workspace.root, 'a.ts')), 'const a = 1   \n')
    }),
  )

  it.live('formats an fs.edit result', () =>
    Effect.gen(function* () {
      const workspace = yield* testWorkspace({ files: { 'src/a.ts': 'const a = 1\n' }, codeIntel: scripts => tinyFormatting(scripts) })
      const before = yield* workspace.kernel.invoke(fsRead, { path: 'src/a.ts' })
      assert.strictEqual(before.totalLines, 1)
      const edited = yield* workspace.kernel.invoke(fsEdit, { path: 'src/a.ts', edits: [{ old: '= 1', new: '= 2   ' }] })
      assert.strictEqual(edited.formatted, true)
      assert.strictEqual(yield* workspace.fs.readFileString(workspace.path.join(workspace.root, 'src/a.ts')), 'const a = 2\n')
    }),
  )

  it.live('formats files fs.applyPatch added, moved and updated, and skips deleted ones', () =>
    Effect.gen(function* () {
      const workspace = yield* testWorkspace({ files: { 'src/orig.ts': 'old\n', 'src/gone.ts': 'bye\n' }, codeIntel: scripts => tinyFormatting(scripts) })
      const added = yield* workspace.kernel.invoke(fsApplyPatch, { patch: '*** Begin Patch\n*** Add File: src/new.ts\n+const a = 1   \n*** End Patch\n' })
      assert.strictEqual(added.formatted, true)
      assert.strictEqual(yield* workspace.fs.readFileString(workspace.path.join(workspace.root, 'src/new.ts')), 'const a = 1\n')
      const moved = yield* workspace.kernel.invoke(fsApplyPatch, {
        patch: '*** Begin Patch\n*** Update File: src/orig.ts\n*** Move to: src/moved.ts\n@@\n-old\n+new   \n*** End Patch\n',
      })
      assert.strictEqual(moved.formatted, true)
      assert.strictEqual(yield* workspace.fs.readFileString(workspace.path.join(workspace.root, 'src/moved.ts')), 'new\n')
      const deleted = yield* workspace.kernel.invoke(fsApplyPatch, {
        patch: '*** Begin Patch\n*** Delete File: src/gone.ts\n*** End Patch\n',
        allowDelete: true,
      })
      assert.notProperty(deleted, 'formatted')
    }),
  )

  it.live('detects a project formatter from package.json and node_modules/.bin, and runs it', () =>
    Effect.gen(function* () {
      const workspace = yield* testWorkspace({
        files: { 'package.json': JSON.stringify({ devDependencies: { oxfmt: '1.0.0' } }) },
        codeIntel: { formatting: {} },
      })
      const bin = workspace.path.join(workspace.root, 'node_modules', '.bin', 'oxfmt')
      yield* workspace.fs.makeDirectory(workspace.path.dirname(bin), { recursive: true })
      yield* workspace.fs.writeFileString(bin, `#!/usr/bin/env node\n${formatterSource}`)
      yield* workspace.fs.chmod(bin, 0o755)
      const written = yield* workspace.kernel.invoke(fsWrite, { path: 'src/b.ts', content: 'const b = 1   \n' })
      assert.strictEqual(written.formatted, true)
      assert.strictEqual(yield* workspace.fs.readFileString(workspace.path.join(workspace.root, 'src/b.ts')), 'const b = 1\n')
    }),
  )

  it.live('detect: false without configured formatters leaves every file alone', () =>
    Effect.gen(function* () {
      const workspace = yield* testWorkspace({
        files: { 'package.json': JSON.stringify({ devDependencies: { prettier: '3.0.0', oxfmt: '1.0.0' } }) },
        codeIntel: { formatting: { detect: false } },
      })
      const written = yield* workspace.kernel.invoke(fsWrite, { path: 'src/c.ts', content: 'const c = 1   \n' })
      assert.notProperty(written, 'formatted')
      assert.strictEqual(yield* workspace.fs.readFileString(workspace.path.join(workspace.root, 'src/c.ts')), 'const c = 1   \n')
    }),
  )

  it.live('detection names the formatter each project marker implies, in priority order', () =>
    Effect.gen(function* () {
      const workspace = yield* testWorkspace({
        files: {
          'package.json': JSON.stringify({ devDependencies: { prettier: '3.0.0' } }),
          'biome.json': '{}',
          'go.mod': 'module example\n',
          'Cargo.toml': '[package]\nname = "x"\n',
          'pyproject.toml': '[tool.ruff]\nline-length = 100\n',
          'src/x.ts': 'const x = 1\n',
        },
        codeIntel: { formatting: {} },
      })
      const detected = yield* Formatting.detect({
        fs: workspace.fs,
        path: workspace.path,
        root: workspace.root,
        file: workspace.path.join(workspace.root, 'src/x.ts'),
      })
      assert.deepStrictEqual(
        detected.map(formatter => formatter.name),
        ['prettier', 'biome', 'gofmt', 'rustfmt', 'ruff'],
      )
      assert.strictEqual(detected[0]?.command[0], 'prettier')
    }),
  )
})
