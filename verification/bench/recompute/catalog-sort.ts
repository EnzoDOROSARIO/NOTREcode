/**
 * What `Marketplace.catalog` costs per call: the join of the installation's plugins with the build's catalog lines and
 * the public index, filtered and sorted by name. `plugins.catalog`, `plugins.recommended` and the onboarding step that
 * asks it run it on every call.
 *
 *   node verification/bench/recompute/catalog-sort.ts [plugins=120] [releases=200] [calls=200]
 *
 * Synthetic plugin rows and index releases, the build's real catalog lines. JSON line, no timing assertion.
 */
import { Effect } from 'effect'
import { Marketplace } from '../../../plugins/plugin-manager/src/marketplace.ts'

const pluginCount = Number(globalThis.process.argv[2] ?? 120)
const releaseCount = Number(globalThis.process.argv[3] ?? 200)
const calls = Number(globalThis.process.argv[4] ?? 200)

const word = (index: number) => ['Agent', 'éditeur', 'zed', 'Bridge', 'alpha', 'Ωmega', 'notes', 'Vault'][index % 8] ?? 'x'

const plugins = Array.from({ length: pluginCount }, (_, index) => ({
  id: `p${index}`,
  name: `${word(index)} ${index}`,
  description: 'A plugin.',
  kind: 'builtin' as const,
  status: 'enabled' as const,
  version: '1.0.0',
  source: 'builtin',
  exposes: [],
  calls: [],
  permissions: [],
  missing: [],
  placement: 'local' as const,
  configurable: false,
  area: null,
  tags: [],
  icon: null,
  screenshots: 0,
  core: false,
  hosts: [],
  onboarding: 0,
  diagnostics: [],
}))

const releases = Array.from({ length: releaseCount }, (_, index) => ({
  release: { id: `r${index}`, name: `${word(index + 3)} release ${index}`, description: 'From the index.', version: '1.0.0', source: `npm:r${index}` },
  area: null,
  tags: [],
  signature: 'unsigned' as const,
  signer: null,
  listedBy: 'bench',
}))

const program = Effect.gen(function* () {
  const lines = yield* Marketplace.data
  const samples: Array<number> = []
  for (let call = 0; call < calls; call++) {
    const start = performance.now()
    Marketplace.catalog({ plugins, lines, releases, query: '' })
    samples.push(performance.now() - start)
  }
  samples.sort((left, right) => left - right)
  console.log(
    JSON.stringify({ plugins: pluginCount, releases: releaseCount, medianMs: Math.round((samples[Math.floor(samples.length / 2)] ?? 0) * 1000) / 1000 }),
  )
})

Effect.runPromise(program)
