// Builds every packaging variant measured by bench/run.ts into poc/startup/dist.
import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'rolldown'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const dist = join(root, 'dist')
const entry = join(root, 'src/cli.ts')

rmSync(dist, { recursive: true, force: true })
mkdirSync(dist, { recursive: true })

const bundle = async (options: { readonly file: string; readonly minify: boolean }) =>
  build({
    input: entry,
    platform: 'node',
    write: true,
    logLevel: 'warn',
    output: { file: join(dist, options.file), format: 'esm', minify: options.minify, codeSplitting: false },
  })

await bundle({ file: 'mao.mjs', minify: true })
await bundle({ file: 'mao.unminified.mjs', minify: false })

// V8 compile cache needs to be enabled before the bundle is parsed, hence a launcher that imports it afterwards.
writeFileSync(
  join(dist, 'mao-cached.mjs'),
  "import module from 'node:module'\nmodule.enableCompileCache(new URL('./.compile-cache', import.meta.url).pathname)\nawait import('./mao.mjs')\n",
)

const bun = (args: ReadonlyArray<string>) => execFileSync('bun', ['build', '--compile', '--minify', ...args, entry], { cwd: root, stdio: 'inherit' })
bun(['--outfile', join(dist, 'mao-bun')])
// --bytecode defaults to CJS, which rejects the entry's top-level await.
bun(['--bytecode', '--format=esm', '--outfile', join(dist, 'mao-bun-bytecode')])

for (const file of ['mao.mjs', 'mao.unminified.mjs', 'mao-bun', 'mao-bun-bytecode']) {
  process.stdout.write(`${file}\t${(statSync(join(dist, file)).size / 1024).toFixed(0)} KiB\n`)
}
