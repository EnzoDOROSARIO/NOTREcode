import { NodeServices } from '@effect/platform-node'
import { type Invocation, type KernelShape, makeKernel } from '@maocode/kernel'
import { ShellJobs, toolsCorePlugin, Workspace } from '@maocode/tools-core'
import { Effect, FileSystem, Layer, Path } from 'effect'
import { type CodeIntelSettings, codeIntelPlugin } from '../src/index.ts'

/** A one-line script that runs a fixture from `test/fixtures` (Node resolves its imports there, wherever the shim is written). */
const fixtureShim = (name: string) => `import ${JSON.stringify(new URL(`./fixtures/${name}`, import.meta.url).href)}\n`

/** A formatter that trims trailing whitespace and ends the file with one newline; failure and sleep come from env. */
export const formatterSource = fixtureShim('tiny-formatter.mjs')

/** A language server that speaks just enough LSP; see `fixtures/fake-lsp.mjs` for its env switches. */
export const fakeLspSource = fixtureShim('fake-lsp.mjs')

export const alice: Invocation = { participant: { id: 'alice', kind: 'human' }, scope: {}, correlationId: 'alice' }

export interface TestWorkspace {
  readonly kernel: KernelShape
  readonly root: string
  readonly fs: FileSystem.FileSystem
  readonly path: Path.Path
  readonly formatter: string
  readonly lsp: string
  readonly execPath: string
}

export interface ScriptPaths {
  readonly root: string
  readonly formatter: string
  readonly lsp: string
  readonly execPath: string
}

export type CodeIntelOption = CodeIntelSettings | ((paths: ScriptPaths) => CodeIntelSettings)

export interface TestWorkspaceOptions {
  readonly files?: Readonly<Record<string, string>>
  readonly codeIntel?: CodeIntelOption
  /** A code-intel-only kernel: no tools-core, so a stray edit fails instead of hiding a wiring bug. */
  readonly tools?: boolean
}

/**
 * A kernel with tools-core and code-intel over a fresh temporary workspace, plus the tiny formatter and fake LSP
 * scripts inside it. The kernel lives in the test scope, so closing the test closes language servers.
 */
export const testWorkspace = (options: TestWorkspaceOptions = {}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'code-intel-' })
    const formatter = path.join(root, 'tiny-formatter.mjs')
    const lsp = path.join(root, 'fake-lsp.mjs')
    yield* fs.writeFileString(formatter, formatterSource)
    yield* fs.writeFileString(lsp, fakeLspSource)
    const execPath = globalThis.process.execPath
    const settings = typeof options.codeIntel === 'function' ? options.codeIntel({ root, formatter, lsp, execPath }) : (options.codeIntel ?? {})
    yield* Effect.forEach(
      Object.entries(options.files ?? {}),
      ([file, content]) =>
        Effect.andThen(fs.makeDirectory(path.dirname(path.join(root, file)), { recursive: true }), fs.writeFileString(path.join(root, file), content)),
      { concurrency: 'unbounded', discard: true },
    )
    const plugins = options.tools === false ? [codeIntelPlugin(settings)] : [toolsCorePlugin(), codeIntelPlugin(settings)]
    const services = yield* Layer.build(Layer.merge(Workspace.layer(root), ShellJobs.layer))
    const kernel = yield* makeKernel(plugins).pipe(Effect.provide(services))
    return { kernel, root, fs, path, formatter, lsp, execPath } satisfies TestWorkspace
  }).pipe(Effect.provide(NodeServices.layer))
