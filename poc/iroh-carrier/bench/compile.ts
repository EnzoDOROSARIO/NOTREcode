// Builds the I1 benchmark twice with `bun build --compile` — the same program, once with the iroh native binding embedded
// and once with it absent — and runs both. That gives the plan's binary-size delta and proves the binding works inside a
// compiled binary. Run it with bun:
//
//   bun poc/iroh-carrier/bench/compile.ts
//
// The plugin below is opencode's per-target `require` (~/.references/opencode/packages/cli/script/build.ts:168-180): the
// target's native package is required at runtime instead of being bundled, and a target with no prebuild (Intel Macs)
// gets `undefined`, which the carrier reads as "no iroh on this machine".
//
// Bun-only on purpose: this file is outside the repository's TypeScript project (tsconfig includes `poc/*/*.ts` and
// `poc/*/{src,test}`, not `poc/*/bench/*.ts`), so it uses Bun's globals without a @types/bun dependency, and it imports
// nothing from `node:*` so the repository's no-node-imports check stays honest.

const root = `${import.meta.dir}/..`
const out = `${root}/dist`

/** The prebuilt packages this target can embed; the one `src/native.ts` requires is picked by Bun's resolver. */
const platformPackage = () => {
  const { platform, arch } = process
  if (platform === 'darwin') return arch === 'x64' ? undefined : `@number0/iroh-darwin-${arch}`
  if (platform === 'linux') return `@number0/iroh-linux-${arch}-gnu`
  if (platform === 'win32') return `@number0/iroh-win32-${arch}-msvc`
  return undefined
}

const bindingPlugin = target => ({
  name: 'iroh-binding',
  setup(build) {
    build.onLoad({ filter: /src[/\\]native\.ts$/ }, () => ({
      contents:
        target === undefined ? 'export const loadIroh = async () => undefined' : `export const loadIroh = async () => require(${JSON.stringify(target)})`,
      loader: 'js',
    }))
  },
})

const build = async (name, target) => {
  const outfile = `${out}/${name}`
  const result = await Bun.build({
    entrypoints: [`${root}/bench.ts`],
    target: 'bun',
    format: 'esm',
    minify: true,
    plugins: [bindingPlugin(target)],
    compile: { outfile, autoloadDotenv: false, autoloadBunfig: false, autoloadPackageJson: true, autoloadTsconfig: true },
  })
  if (!result.success) {
    for (const log of result.logs) console.error(log)
    throw new Error(`${name} did not build`)
  }
  return Bun.file(outfile).size
}

/** Runs a compiled binary once: 16 × 64 KiB = 1 MiB, the payload the plan asks for, is the program's default. */
const run = binary => {
  const started = performance.now()
  const result = Bun.spawnSync([binary])
  return {
    stdout: result.stdout.toString().trim(),
    stderr: result.stderr.toString().trim(),
    exitCode: result.exitCode,
    wallMillis: Number((performance.now() - started).toFixed(0)),
  }
}

const target = platformPackage()
const withBinding = await build('mao-iroh-bench', target)
// Only `src/native.ts` differs between the two builds, so the difference is the native binding and nothing else. The
// target-less build is what an Intel Mac gets; running it shows the ladder's fallback (a typed failure, not a crash).
const withoutBinding = await build('mao-iroh-bench-absent', undefined)
const mib = bytes => Number((bytes / 1024 / 1024).toFixed(2))

console.log(
  JSON.stringify(
    {
      bindingPackage: target ?? null,
      sizes: {
        withBindingBytes: withBinding,
        withoutBindingBytes: withoutBinding,
        deltaBytes: withBinding - withoutBinding,
        withBindingMiB: mib(withBinding),
        withoutBindingMiB: mib(withoutBinding),
      },
      probe: run(`${out}/mao-iroh-bench`),
      absent: run(`${out}/mao-iroh-bench-absent`),
    },
    null,
    2,
  ),
)
