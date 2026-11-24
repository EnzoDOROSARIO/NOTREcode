/* oxlint-disable no-restricted-imports -- build script: bundling and spawning bun are exactly the Node-only work the rule excludes. */
// Builds the distributable CLI: one minified rolldown bundle for Node, then (when bun is on PATH) a compiled binary.
// This is a build script, so it may use node:* (repo rule: benchmarks and build scripts are exempt).
import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'rolldown'

const root = dirname(fileURLToPath(import.meta.url))
// `--out-dir <dir>` builds elsewhere, so a test can own its bundle while another build rewrites `dist/`.
const outDirFlag = process.argv.indexOf('--out-dir')
const dist = outDirFlag === -1 ? join(root, 'dist') : resolve(process.argv[outDirFlag + 1] ?? 'dist')
const binaries = !process.argv.includes('--no-binaries')
const entry = join(root, 'src/main.ts')

rmSync(dist, { recursive: true, force: true })
mkdirSync(dist, { recursive: true })

// Dynamic imports stay lazy only when they are real chunks; the entry is one file and each command keeps its own.
await build({
  input: entry,
  platform: 'node',
  // Bun's embedded SQLite has no ESM specifier for a Node bundle; only the Bun-compiled binary ever imports it.
  external: ['bun:sqlite'],
  logLevel: 'warn',
  output: { dir: dist, entryFileNames: 'mao.mjs', format: 'esm', minify: true, codeSplitting: true, chunkFileNames: 'chunks/[name]-[hash].mjs' },
})

const bundle = join(dist, 'mao.mjs')
process.stdout.write(`dist/mao.mjs\t${(statSync(bundle).size / 1024).toFixed(0)} KiB\n`)

// Release binary: `bun build --compile --bytecode --format=esm` clears the startup budgets the Node bundle cannot.
const bun = (args: ReadonlyArray<string>) => execFileSync('bun', ['build', '--compile', '--minify', ...args, entry], { cwd: root, stdio: 'inherit' })
if (binaries) {
  try {
    bun(['--outfile', join(dist, 'mao-bun')])
    bun(['--bytecode', '--format=esm', '--outfile', join(dist, 'mao-bun-bytecode')])
  } catch {
    process.stdout.write('bun not available (nix run nixpkgs#bun -- node apps/cli/build.ts); skipped the compiled binaries\n')
  }
}
