import { readFileSync, statSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { build } from 'rolldown'
import { keepSideEffects } from './bundle.ts'

export const workerBundlePath = fileURLToPath(new URL('../dist/worker.js', import.meta.url))
const manifestPath = fileURLToPath(new URL('../dist/worker.inputs.json', import.meta.url))
const entryPath = fileURLToPath(new URL('./worker.ts', import.meta.url))

type Fingerprint = readonly [path: string, mtimeMs: number, size: number]
type Manifest = { readonly minify: boolean; readonly bundle: Fingerprint; readonly inputs: ReadonlyArray<Fingerprint> }

const fingerprint = (path: string): Fingerprint | undefined => {
  // Rolldown's own virtual modules (`\0rolldown/runtime.js`) have no file to stat.
  if (path.startsWith('\0')) return undefined
  const stat = statSync(path, { throwIfNoEntry: false })
  return stat === undefined ? undefined : [path, stat.mtimeMs, stat.size]
}

const sizes = (file = workerBundlePath) => ({ path: file, bytes: statSync(file).size, gzipBytes: gzipSync(readFileSync(file)).length })

/**
 * Bundles the worker for workerd the way a deploy should: one ESM file, `cloudflare:` and `node:` left to the runtime.
 * `file` writes the bundle elsewhere (a test that must not race `dist/worker.js`); only the default path keeps a manifest.
 */
export const buildWorker = async (options: { readonly minify: boolean; readonly file?: string }) => {
  const file = options.file ?? workerBundlePath
  const started = performance.now()
  const output = await build({
    input: entryPath,
    platform: 'neutral',
    resolve: { conditionNames: ['workerd', 'worker', 'browser', 'import', 'default'] },
    external: [/^cloudflare:/, /^node:/],
    treeshake: { moduleSideEffects: keepSideEffects },
    output: { file, format: 'esm', minify: options.minify },
    logLevel: 'warn',
  })
  const milliseconds = Math.round(performance.now() - started)
  const inputs = output.output
    .flatMap(chunk => (chunk.type === 'chunk' ? chunk.moduleIds : []))
    .flatMap(id => {
      const input = fingerprint(id)
      return input === undefined ? [] : [input]
    })
  const bundle = fingerprint(file)
  if (bundle === undefined) throw new Error(`rolldown reported success but wrote no ${file}`)
  if (file !== workerBundlePath) return { ...sizes(file), milliseconds, reused: false }
  const manifest: Manifest = { minify: options.minify, bundle, inputs }
  writeFileSync(manifestPath, JSON.stringify(manifest))
  return { ...sizes(), milliseconds, reused: false }
}

const isFresh = (minify: boolean) => {
  try {
    const manifest: Manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
    return (
      manifest.minify === minify &&
      [manifest.bundle, ...manifest.inputs].every(([path, mtimeMs, size]) => {
        const current = fingerprint(path)
        return current !== undefined && current[1] === mtimeMs && current[2] === size
      })
    )
  } catch {
    return false
  }
}

/**
 * The bundle from the last build when none of the modules it was built from changed (path, mtime and size of every
 * module rolldown reported, and of the bundle itself), otherwise a fresh build. An edit to any input, or a new import
 * (which edits an input), rebuilds.
 */
export const ensureWorker = async (options: { readonly minify: boolean }) =>
  isFresh(options.minify) ? { ...sizes(), milliseconds: 0, reused: true } : buildWorker(options)

if (import.meta.main) {
  const out = process.argv.indexOf('--out')
  const file = out === -1 ? undefined : process.argv[out + 1]
  const minify = process.argv.includes('--minify')
  console.log(await buildWorker(file === undefined ? { minify } : { minify, file }))
}
