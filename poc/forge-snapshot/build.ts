// Builds the forge snapshot PoC: one CJS file of the whole CLI, then a V8 startup snapshot of it.
// Usage (repo root): node poc/forge-snapshot/build.ts --out <dir> [--warm none|core|all] [--minify]
// oxlint-disable no-restricted-imports -- PoC build script: spawns node --build-snapshot
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createRequire, isBuiltin } from 'node:module'
import { join, resolve } from 'node:path'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Effect } from 'effect'
import { build } from 'rolldown'
import { readUiFolders, uiAssetsPlugin } from '../../apps/cli/ui-assets.ts'

const flag = (name: string, fallback: string) => {
  const index = process.argv.indexOf(name)
  return index < 0 ? fallback : (process.argv[index + 1] ?? fallback)
}
const repo = resolve(import.meta.dirname, '../..')
const out = resolve(flag('--out', join(repo, 'poc/forge-snapshot/dist')))
const warm = flag('--warm', 'all')
const minify = process.argv.includes('--minify')
// `--bun`: the program is compiled by `bun build --compile` instead of snapshotted, so bun:sqlite stays a real import.
const forBun = process.argv.includes('--bun')
mkdirSync(out, { recursive: true })

// A snapshot cannot serialise a native binding (node:sqlite's DatabaseSync, the HTTP parser, WASI…), and a CJS bundle
// requires every built-in at the top of the file. Each built-in outside the plain-JS set becomes a virtual module whose
// exports load the real one on first touch, after deserialisation, so the snapshot holds only proxies.
const eagerBuiltins = new Set(['path', 'url', 'util', 'events', 'buffer', 'string_decoder', 'querystring', 'assert'])
// Built-ins whose bindings a snapshot cannot hold: a module that touches one while warming stays lazy instead.
const deferredBuiltins = new Set([
  'http',
  'https',
  'http2',
  'net',
  'tls',
  'sqlite',
  'child_process',
  'worker_threads',
  'dgram',
  'inspector',
  'wasi',
  'cluster',
  'tty',
  'readline',
  'repl',
])
const lazyBuiltins = {
  name: 'forge-lazy-builtins',
  resolveId: (id: string) => {
    const name = id.startsWith('node:') ? id.slice(5) : id
    if (!isBuiltin(id) || eagerBuiltins.has(name.split('/')[0] ?? name)) return null
    return `\0forge-lazy:${name}`
  },
  load: (id: string) => {
    if (!id.startsWith('\0forge-lazy:')) return null
    const name = id.slice('\0forge-lazy:'.length)
    const real: unknown = process.getBuiltinModule(`node:${name}`)
    // `node:stream` and `node:events` are functions with properties, not plain objects.
    const exported = (typeof real === 'object' && real !== null) || typeof real === 'function' ? Object.entries(real) : []
    const guard = deferredBuiltins.has(name)
      ? `if (require('node:v8').startupSnapshot.isBuildingSnapshot()) throw new Error('forge: node:${name} holds native handles; deferred past the snapshot');`
      : ''
    const lines = [`let real; const load = () => { ${guard} return (real ??= process.getBuiltinModule(${JSON.stringify(`node:${name}`)})) };`]
    lines.push(
      `const lazy = key => new Proxy(function () {}, { get: (_, p) => { const v = load()[key]; const r = Reflect.get(v, p); return typeof r === 'function' && p !== 'prototype' ? r.bind(v) : r }, apply: (_, self, args) => Reflect.apply(load()[key], self, args), construct: (_, args, target) => Reflect.construct(load()[key], args), has: (_, p) => p in load()[key], set: (_, p, value) => Reflect.set(load()[key], p, value), getPrototypeOf: () => Reflect.getPrototypeOf(load()[key]) });`,
    )
    lines.push(
      `export default new Proxy({}, { get: (_, p) => load()[p], has: (_, p) => p in load(), ownKeys: () => Reflect.ownKeys(load()), getOwnPropertyDescriptor: (_, p) => ({ ...Reflect.getOwnPropertyDescriptor(load(), p), configurable: true }) });`,
    )
    // `createRequire(url)('node:http')` would load a native binding while warming: its require defers like ours.
    if (name === 'module')
      lines.push(
        `export const createRequire = (...args) => { const inner = load().createRequire(...args); const guarded = id => { const bare = String(id).replace(/^node:/, ''); if (${JSON.stringify([...deferredBuiltins])}.includes(bare) && require('node:v8').startupSnapshot.isBuildingSnapshot()) throw new Error('forge: ' + bare + ' deferred past the snapshot'); return inner(id) }; return Object.assign(guarded, { resolve: inner.resolve, cache: inner.cache }) };`,
      )
    for (const [key, value] of exported) {
      if (!/^[A-Za-z_$][\w$]*$/u.test(key) || key === 'default' || (name === 'module' && key === 'createRequire')) continue
      lines.push(
        typeof value === 'function' || (typeof value === 'object' && value !== null)
          ? `export const ${key} = lazy(${JSON.stringify(key)});`
          : `export const ${key} = ${JSON.stringify(value)};`,
      )
    }
    return lines.join('\n')
  },
}

const uiAssets = await Effect.runPromise(readUiFolders({ root: repo }).pipe(Effect.provide(NodeServices.layer)))
const started = performance.now()
await build({
  input: join(repo, 'poc/forge-snapshot/entry.ts'),
  platform: 'node',
  transform: {
    define: {
      'globalThis.__FORGE_WARM__': JSON.stringify(warm),
      'globalThis.__FORGE_EXEC_WARM__': JSON.stringify(flag('--exec-warm', '')),
      'globalThis.MAO_BUILD_ID': '"forge-snapshot"',
      // CJS has no import.meta: the bundle's own location stands in, as it does for an ESM chunk.
      'import.meta.url': '__forge_meta.url',
      'import.meta.dirname': '__forge_meta.dirname',
      'import.meta.filename': '__forge_meta.filename',
      'import.meta.resolve': '__forge_meta.resolve',
      'import.meta': '__forge_meta',
    },
  },
  plugins: [
    lazyBuiltins,
    // Node never opens bun:sqlite, and a snapshot can only require built-ins: a stub keeps the import resolvable.
    {
      name: 'forge-stubs',
      resolveId: (id: string) => (id === 'bun:sqlite' && !forBun ? '\0forge-stub' : null),
      load: (id: string) => (id === '\0forge-stub' ? 'export const Database = undefined; export const constants = {}; export default {}' : null),
    },
    ...(uiAssets.count === 0 ? [] : [uiAssetsPlugin(uiAssets)]),
  ],
  external: [/^@number0\/iroh/u, ...(forBun ? ['bun:sqlite'] : [])],
  logLevel: 'warn',
  output: {
    dir: join(out, 'chunks'),
    entryFileNames: 'forged.cjs',
    format: 'cjs',
    // Keep top-level names (no mangling) so the `every` warm mode can name each module's lazy initialiser.
    // Minified later by esbuild (after the warm footer names the module initialisers): rolldown keeps the names here.
    minify: false,
    codeSplitting: false,
    banner:
      "var __forge_meta = { url: require('node:url').pathToFileURL(__filename).href, dirname: __dirname, filename: __filename, resolve: specifier => { throw new Error('forge: import.meta.resolve(' + specifier + ') is unavailable in a forged program') } };",
  },
})
const bundleMs = performance.now() - started
const bundle = join(out, 'chunks/forged.cjs')
// Profile-guided warm set. Every rolldown lazy module initialiser is renamed so its first call records the module name
// (`FORGE_TRACE=<file>` writes the order at exit). `--warm trace --trace <file,…>` replays the recorded order while
// building the snapshot, so the snapshot holds exactly the modules the profile's real commands evaluate, in their order.
{
  const source = readFileSync(bundle, 'utf8')
  const traced = source
    .replaceAll(/\brequire\((?=["'`])/gu, '__forgeRequire(')
    .replace(/\b(init_[\w$]+)\s*=\s*__esmMin\(/gu, (_, name) => `${name} = __forgeEsm(${JSON.stringify(name)}, `)
  const deferredList = JSON.stringify([...deferredBuiltins])
  const requireGuard = `var __forgeRequire = id => { const name = String(id).replace(/^node:/, ''); if (${deferredList}.includes(name) && require('node:v8').startupSnapshot.isBuildingSnapshot()) throw new Error('forge: ' + name + ' deferred past the snapshot'); return require(id) };\n`
  const recorder =
    requireGuard +
    `var __forgeTrace = []; var __forgeEsm = (name, fn, res) => () => { if (!fn) return res; const f = fn; fn = 0; __forgeTrace.push(name); try { res = f() } catch (error) { fn = f; throw error } return res }; if (process.env.FORGE_TRACE) process.on('exit', () => require('node:fs').writeFileSync(process.env.FORGE_TRACE, __forgeTrace.join('\\n')));\n`
  let footer = ''
  if (warm === 'trace') {
    const order: Array<string> = []
    for (const file of flag('--trace', '').split(',').filter(Boolean))
      for (const name of readFileSync(file, 'utf8').split('\n')) if (name !== '' && !order.includes(name)) order.push(name)
    footer = `\n;if (require('node:v8').startupSnapshot.isBuildingSnapshot()) { const failed = []; const inits = { ${order.map(name => `${JSON.stringify(name)}: () => ${name}()`).join(', ')} }; for (const name of Object.keys(inits)) { const before = process.moduleLoadList.length; try { inits[name]() } catch (error) { failed.push(name + ': ' + (error && error.message)) } const added = process.moduleLoadList.slice(before).filter(entry => /Binding (http_parser|sqlite|tcp_wrap|pipe_wrap|tty_wrap|process_wrap|stream_wrap|udp_wrap|js_stream|worker|inspector|wasi)/.test(entry)); if (added.length && process.env.FORGE_WHY) console.error('forge binding', name, added.join(', ')) } console.error('forge trace warm: ${order.length} modules, ' + failed.length + ' failed' + (failed.length ? '\\n  ' + failed.slice(0, 20).join('\\n  ') : '')) }\n`
  }
  writeFileSync(bundle, recorder + traced + footer)
}
// ASCII output keeps V8's copy of the source one-byte (a single `…` makes the whole 13 MB script UTF-16 in the snapshot);
// mangling now is safe because the warm footer references the initialisers directly.
if (minify) {
  const esbuild = createRequire(join(repo, 'node_modules/.pnpm/node_modules/'))('esbuild')
  const minified = esbuild.transformSync(readFileSync(bundle, 'utf8'), {
    minify: true,
    charset: 'ascii',
    format: 'cjs',
    platform: 'node',
    target: 'node24',
    legalComments: 'none',
  })
  // esbuild leaves regex literals as written: escape what is left (every BMP or surrogate unit as \\uXXXX).
  writeFileSync(
    bundle,
    minified.code.replace(/[\u0080-\u{10ffff}]/gu, (char: string) =>
      [...char]
        .flatMap(c => {
          const code = c.codePointAt(0) ?? 0
          return code > 0xffff ? [0xd800 + ((code - 0x10000) >> 10), 0xdc00 + ((code - 0x10000) & 0x3ff)] : [code]
        })
        .map(unit => `\\u${unit.toString(16).padStart(4, '0')}`)
        .join(''),
    ),
  )
}
const blob = join(out, 'snapshot.blob')
const snapStarted = performance.now()
if (process.argv.includes('--no-snapshot')) process.exit(0)
const result = spawnSync(process.execPath, ['--snapshot-blob', blob, '--build-snapshot', bundle], { stdio: 'inherit', cwd: out })
cpSync(flag('--isolation', join(repo, 'apps/cli/dist/isolation')), join(out, 'isolation'), { recursive: true })
const snapshotMs = performance.now() - snapStarted
if (result.status !== 0) process.exit(result.status ?? 1)
console.log(
  JSON.stringify({
    warm,
    minify,
    bundleBytes: statSync(bundle).size,
    blobBytes: statSync(blob).size,
    bundleMs: Math.round(bundleMs),
    snapshotMs: Math.round(snapshotMs),
  }),
)
