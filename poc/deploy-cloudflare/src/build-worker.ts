import { readFileSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { build } from 'rolldown'

export const workerBundlePath = fileURLToPath(new URL('../dist/worker.js', import.meta.url))

/** Bundles the worker for workerd the way a deploy would: one ESM file, `cloudflare:` and `node:` left to the runtime. */
export const buildWorker = async (options: { readonly minify: boolean }) => {
  const started = performance.now()
  await build({
    input: fileURLToPath(new URL('./worker.ts', import.meta.url)),
    platform: 'neutral',
    resolve: { conditionNames: ['workerd', 'worker', 'browser', 'import', 'default'] },
    external: [/^cloudflare:/, /^node:/],
    output: { file: workerBundlePath, format: 'esm', minify: options.minify },
    logLevel: 'warn',
  })
  return {
    path: workerBundlePath,
    milliseconds: Math.round(performance.now() - started),
    bytes: statSync(workerBundlePath).size,
    gzipBytes: gzipSync(readFileSync(workerBundlePath)).length,
  }
}

if (import.meta.main) console.log(await buildWorker({ minify: process.argv.includes('--minify') }))
