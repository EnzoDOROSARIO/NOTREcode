import { readFileSync, statSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { build } from 'rolldown'

export const workerBundlePath = fileURLToPath(new URL('../dist/worker.js', import.meta.url))
const manifestPath = fileURLToPath(new URL('../dist/worker.inputs.json', import.meta.url))

type Fingerprint = readonly [path: string, mtimeMs: number, size: number]
type Manifest = { readonly minify: boolean; readonly bundle: Fingerprint; readonly inputs: ReadonlyArray<Fingerprint> }

const fingerprint = (path: string): Fingerprint | undefined => {
  const stat = statSync(path, { throwIfNoEntry: false })
  return stat === undefined ? undefined : [path, stat.mtimeMs, stat.size]
}

const sizes = () => ({ path: workerBundlePath, bytes: statSync(workerBundlePath).size, gzipBytes: gzipSync(readFileSync(workerBundlePath)).length })

/** Bundles the worker for workerd the way a deploy would: one ESM file, `cloudflare:` and `node:` left to the runtime. */
export const buildWorker = async (options: { readonly minify: boolean }) => {
  const started = performance.now()
  const output = await build({
    input: fileURLToPath(new URL('./worker.ts', import.meta.url)),
    platform: 'neutral',
    resolve: { conditionNames: ['workerd', 'worker', 'browser', 'import', 'default'] },
    external: [/^cloudflare:/, /^node:/],
    output: { file: workerBundlePath, format: 'esm', minify: options.minify },
    logLevel: 'warn',
  })
  const milliseconds = Math.round(performance.now() - started)
  const inputs = output.output
    .flatMap(chunk => (chunk.type === 'chunk' ? chunk.moduleIds : []))
    .flatMap(id => {
      const input = fingerprint(id)
      return input === undefined ? [] : [input]
    })
  const bundle = fingerprint(workerBundlePath)
  if (bundle === undefined) throw new Error(`rolldown reported success but wrote no ${workerBundlePath}`)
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
 * module rolldown reported, and of the bundle itself), otherwise a fresh build. An edit to any input, or a new import (which edits an input), rebuilds.
 */
export const ensureWorker = async (options: { readonly minify: boolean }) =>
  isFresh(options.minify) ? { ...sizes(), milliseconds: 0, reused: true } : buildWorker(options)

if (import.meta.main) console.log(await buildWorker({ minify: process.argv.includes('--minify') }))
