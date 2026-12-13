/**
 * The dogfood behind [plans/17](../../../plans/17-verification-debt.md) L1: notrecode's own code-intel tools on a
 * disposable TypeScript project, against a real `tsrs --lsp`. The agent is scripted (the fixed step list below, no
 * model): it asks for the diagnostics, reads the file, makes one edit and rechecks that the diagnostic cleared. What
 * the server actually answered is asserted here field by field and recorded verbatim in
 * [artifacts/dogfood-j29.md](../artifacts/dogfood-j29.md).
 */

import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { fsEdit, fsRead } from '@notrecode/tools-core/contracts'
import { Effect, FileSystem, Path, type PlatformError } from 'effect'
import { codeDiagnostics, type CodeIntelSettings } from '../src/contracts.ts'
import { byTitle, type Issue, titleOf } from './fixtures/agent-diagnostic/issue.ts'
import { testWorkspace } from './harness.ts'

/** The project's own tsconfig: as strict as this repository plus the one flag that turns the seeded access into an error. */
const projectConfig = JSON.stringify({
  compilerOptions: { strict: true, noEmit: true, noPropertyAccessFromIndexSignature: true, target: 'ESNext', module: 'NodeNext', moduleResolution: 'NodeNext' },
  include: ['*.ts'],
})

/**
 * The server command: the pinned package binary when the checkout has one (the root `package.json` pins `tsrs`), else the
 * bare name so the spawner resolves `tsrs` on PATH. A server that never initializes fails the first assertion through
 * `unchecked` rather than skipping: a dogfood with no language server proves nothing.
 */
const serverCommand = await Effect.runPromise(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const pinned = path.join(globalThis.process.cwd(), 'node_modules', '.bin', 'tsrs')
    const exists = yield* fs.exists(pinned).pipe(Effect.orElseSucceed(() => false))

    return exists ? pinned : 'tsrs'
  }).pipe(Effect.provide(NodeServices.layer)),
)

const nativeSettings = (server: string): CodeIntelSettings => ({
  formatting: { enabled: false },
  diagnostics: { timeoutMs: 20_000, startTimeoutMs: 25_000 },
  servers: [{ language: 'typescript', extensions: ['.ts'], command: [server, '--lsp', '--stdio'] }],
})

/** Every file under the workspace root with its text, so the diff over the whole project names what an edit touched. */
const textsIn = (root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const texts = new Map<string, string>()
    const walk = (relative: string): Effect.Effect<void, PlatformError.PlatformError> =>
      Effect.gen(function* () {
        const entries = yield* fs.readDirectory(relative === '' ? root : path.join(root, relative))
        for (const entry of entries) {
          const child = relative === '' ? entry : `${relative}/${entry}`
          const absolute = path.join(root, child)
          const info = yield* fs.stat(absolute)
          if (info.type === 'Directory') yield* walk(child)
          else texts.set(child, yield* fs.readFileString(absolute))
        }
      })
    yield* walk('')

    return texts
  })

/** The fix the scripted agent applies: the argument's key, not the literal property. */
const seeded = 'issues.title?.title'
const fixed = 'issues[title]?.title'

describe('a scripted agent clears a real tsrs diagnostic', () => {
  it.live(
    'reads the seeded defect, edits exactly one file and sees the diagnostic clear',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        // The fixture is a valid module of this repository: the lookup reads the literal key and falls back, and only the
        // project's flag rejects the access.
        const issues: ReadonlyArray<Issue> = [
          { title: 'flaky test', state: 'open' },
          { title: 'slow build', state: 'closed' },
        ]
        assert.strictEqual(titleOf(byTitle(issues), 'slow build'), 'slow build', 'the fixture must be the seed: the lookup misses every key')
        const fixturePath = yield* path.fromFileUrl(new URL('./fixtures/agent-diagnostic/issue.ts', import.meta.url))
        const fixture = yield* fs.readFileString(fixturePath)
        const workspace = yield* testWorkspace({
          files: { 'tsconfig.json': projectConfig, 'issue.ts': fixture, 'notes.txt': 'not part of the fix\n' },
          codeIntel: nativeSettings(serverCommand),
        })
        const before = yield* textsIn(workspace.root)

        // Step 1: the agent asks the language server about the file it was pointed at.
        const reported = yield* workspace.kernel.invoke(codeDiagnostics, { paths: ['issue.ts'] })
        assert.deepEqual(reported.checked, ['issue.ts'], `the server answered for: ${JSON.stringify(reported.unchecked)}`)
        assert.deepEqual(reported.unchecked, [])
        assert.isFalse(reported.truncated)
        assert.lengthOf(reported.diagnostics, 1, `expected exactly the seeded defect, got ${JSON.stringify(reported.diagnostics)}`)
        const [seededDiagnostic] = reported.diagnostics
        const defectLine = fixture.split('\n').findIndex(line => line.startsWith('export const titleOf')) + 1
        assert.deepEqual(
          { file: seededDiagnostic?.file, line: seededDiagnostic?.line, severity: seededDiagnostic?.severity, message: seededDiagnostic?.message },
          {
            file: 'issue.ts',
            line: defectLine,
            severity: 'error',
            message: "Property 'title' comes from an index signature, so it must be accessed with ['title'].",
          },
        )

        // Step 2: it reads the file, which is what makes the edit legal in this thread.
        const read = yield* workspace.kernel.invoke(fsRead, { path: 'issue.ts' })
        assert.include(read.content, seeded)

        // Step 3: one edit, on that access.
        const edited = yield* workspace.kernel.invoke(fsEdit, { path: 'issue.ts', edits: [{ old: seeded, new: fixed }] })
        assert.strictEqual(edited.exact, 1)
        assert.strictEqual(edited.fuzzy, 0)
        // The write's own finalizer asked the same server over the same live connection: no sleep, only the publish the
        // client waits for at the document version it sent.
        assert.isDefined(edited.diagnostics, 'the server did not answer after the edit')
        assert.deepEqual(edited.diagnostics, [])

        // Step 4: the recheck the agent ends on.
        const rechecked = yield* workspace.kernel.invoke(codeDiagnostics, { paths: ['issue.ts'] })
        assert.deepEqual(rechecked.checked, ['issue.ts'])
        assert.deepEqual(rechecked.unchecked, [])
        assert.deepEqual(rechecked.diagnostics, [])

        // The diff over the whole project: one file, one changed access, and nothing else touched.
        const after = yield* textsIn(workspace.root)
        const changed = [...after].filter(([file, text]) => before.get(file) !== text).map(([file]) => file)
        assert.deepEqual(changed, ['issue.ts'])
        assert.strictEqual(after.get('issue.ts'), fixture.replace(seeded, fixed))
        assert.strictEqual(after.get('notes.txt'), 'not part of the fix\n')
      }).pipe(Effect.provide(NodeServices.layer)),
    120_000,
  )
})
