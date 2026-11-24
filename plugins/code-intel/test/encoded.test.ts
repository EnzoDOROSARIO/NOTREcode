import { assert, describe, it } from '@effect/vitest'
import { Effect, Option, Schema } from 'effect'
import type { CodeIntelSettings } from '../src/contracts.ts'
import { type ScriptPaths, testWorkspace } from './harness.ts'

/** What `kernel.invokeEncoded('fs.write', …)` returns: tools-core's output plus what code-intel decorated it with. */
const EncodedWrite = Schema.Struct({
  path: Schema.String,
  bytes: Schema.Int,
  created: Schema.Boolean,
  formatted: Schema.optionalKey(Schema.Boolean),
  formatError: Schema.optionalKey(Schema.String),
  diagnostics: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        file: Schema.String,
        line: Schema.Int,
        col: Schema.Int,
        severity: Schema.Literals(['error', 'warning', 'info', 'hint']),
        message: Schema.String,
      }),
    ),
  ),
})

const decodeWrite = Schema.decodeUnknownOption(EncodedWrite)

const fakeServers = (scripts: ScriptPaths): CodeIntelSettings => ({
  formatting: {
    formatters: [
      {
        name: 'tiny',
        extensions: ['.ts'],
        command: [scripts.execPath, scripts.formatter, '$FILE'],
      },
    ],
  },
  diagnostics: { timeoutMs: 2_000, startTimeoutMs: 4_000 },
  servers: [{ language: 'typescript', extensions: ['.ts'], command: [scripts.execPath, scripts.lsp] }],
})

describe('decorated file mutations on the encoded tool path', () => {
  it.live(
    'invokeEncoded returns formatted and diagnostics, because tools-core declares those fields',
    () =>
      Effect.gen(function* () {
        const workspace = yield* testWorkspace({ codeIntel: scripts => fakeServers(scripts) })
        const encoded = yield* workspace.kernel.invokeEncoded('fs.write', { path: 'src/e.ts', content: 'const e = BOOM   \n' })
        const decoded = decodeWrite(encoded)
        assert.isTrue(Option.isSome(decoded), 'the encoded output matches the declared tools-core fields')
        const output = Option.getOrThrow(decoded)
        assert.strictEqual(output.formatted, true)
        assert.deepStrictEqual(output.diagnostics, [{ file: 'src/e.ts', line: 1, col: 1, severity: 'error', message: 'boom here' }])
        assert.strictEqual(yield* workspace.fs.readFileString(workspace.path.join(workspace.root, 'src/e.ts')), 'const e = BOOM\n')
      }),
    10_000,
  )

  it.live(
    'a formatter failure reaches the model as formatError without turning the write into an error',
    () =>
      Effect.gen(function* () {
        const workspace = yield* testWorkspace({
          codeIntel: scripts => ({
            formatting: {
              formatters: [
                { name: 'refusing', extensions: ['.ts'], command: [scripts.execPath, scripts.formatter, '$FILE'], environment: { TINY_FORMAT_FAIL: '1' } },
              ],
            },
            diagnostics: { enabled: false },
          }),
        })
        const encoded = yield* workspace.kernel.invokeEncoded('fs.write', { path: 'src/f.ts', content: 'const f = 1   \n' })
        const decoded = decodeWrite(encoded)
        assert.isTrue(Option.isSome(decoded))
        const output = Option.getOrThrow(decoded)
        assert.isUndefined(output.formatted)
        assert.match(output.formatError ?? '', /refusing exited 3/u)
        assert.strictEqual(yield* workspace.fs.readFileString(workspace.path.join(workspace.root, 'src/f.ts')), 'const f = 1   \n')
      }),
    10_000,
  )
})
