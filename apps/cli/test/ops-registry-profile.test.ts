/**
 * The attribution behind `apps/cli/bench/ops-registry-profile.ts`: one delta per sample, idle and unattributable samples
 * kept apart from the registry's own frames, and the contract table named separately from module loading.
 *
 * The fixture is hand-written in the shape `node --cpu-prof` writes, so no process is spawned and no profile is committed.
 */
import { assert, describe, it } from '@effect/vitest'
import { type CpuProfile, attributeProfile, classify } from '../bench/ops-registry-profile.ts'

const frame = (functionName: string, url: string) => ({ functionName, url, lineNumber: 0 })

/**
 * Ten samples over six declared nodes plus one id the profile does not declare:
 *
 * - `(idle)` twice — the sampler caught nothing of ours;
 * - the kernel's own module evaluation three times — the contract table being arranged;
 * - V8 compiling a module once;
 * - the `ops` command's own frame once;
 * - a `contracts-*` chunk twice — a bundle's half of the same table;
 * - id 999, which the profile never declared;
 * - and `(program)`, declared and never sampled.
 */
const fixture: CpuProfile = {
  nodes: [
    { id: 1, callFrame: frame('(idle)', '') },
    { id: 2, callFrame: frame('', 'file:///repo/packages/kernel/src/kernel.ts') },
    { id: 3, callFrame: frame('compileSourceTextModule', 'node:internal/modules/esm/utils') },
    { id: 4, callFrame: frame('', 'file:///repo/apps/cli/src/commands/ops.ts') },
    { id: 5, callFrame: frame('c', 'file:///tmp/dist/chunks/contracts-abcdef.mjs') },
    { id: 6, callFrame: frame('(program)', '') },
  ],
  samples: [1, 1, 2, 2, 2, 3, 4, 5, 5, 999],
  timeDeltas: [1000, 1000, 500, 500, 500, 2000, 500, 250, 250, 3000],
}

describe('attributing a CPU profile to the work the profile is about', () => {
  it('counts one delta per sample, so a repeated node keeps every repeat', () => {
    const attribution = attributeProfile(fixture)
    assert.strictEqual(attribution.samples, 10, 'one sample per observation')
    assert.strictEqual(attribution.nodes, 6, 'six nodes are declared, idle frames included')
    assert.strictEqual(attribution.nodesWithSamples, 5, 'the unique side of the same observations')
    assert.notStrictEqual(attribution.samples, attribution.nodesWithSamples, 'a count of nodes is not a count of samples')
    assert.strictEqual(attribution.totalMicros, 9500)
    const repeated = attribution.hottest.find(node => node.id === 2)
    assert.isDefined(repeated, 'the three-times-sampled node owns a share')
    assert.strictEqual(repeated?.samples, 3)
    assert.strictEqual(repeated?.micros, 1500, 'three deltas of 500, not the one a per-node pass would keep')
  })

  it('keeps idle frames and undeclared ids out of every attributed bucket', () => {
    const { shares, totalMicros } = attributeProfile(fixture)
    assert.deepStrictEqual(shares.unassigned, { samples: 3, micros: 5000 }, 'two idle samples plus the undeclared id')
    assert.strictEqual(shares.unassigned.samples, 3)
    for (const bucket of ['registry', 'module-load', 'runtime', 'other'] as const)
      assert.isFalse(shares[bucket].micros === 5000 && shares[bucket].samples === 3, `${bucket} must not absorb the idle and undeclared samples`)
    const attributed = (['registry', 'module-load', 'runtime', 'other'] as const).reduce((sum, bucket) => sum + shares[bucket].micros, 0)
    assert.strictEqual(attributed + shares.unassigned.micros, totalMicros, 'every microsecond has one home')
    const samples = (['registry', 'module-load', 'runtime', 'other', 'unassigned'] as const).reduce((sum, bucket) => sum + shares[bucket].samples, 0)
    assert.strictEqual(samples, 10, 'every sample has one home')
  })

  it('names the contract table, module loading and the command apart', () => {
    const { shares } = attributeProfile(fixture)
    assert.deepStrictEqual(shares.registry, { samples: 5, micros: 2000 }, 'three source-run samples and two bundle samples')
    assert.deepStrictEqual(shares['module-load'], { samples: 1, micros: 2000 })
    assert.deepStrictEqual(shares.other, { samples: 1, micros: 500 })
    assert.strictEqual(classify(frame('(garbage collector)', '')), 'unassigned')
    assert.strictEqual(classify(frame('read', '')), 'runtime', 'a Node builtin frame with no script is work, not silence')
    assert.strictEqual(classify(frame('resolveSync', '')), 'module-load')
    assert.strictEqual(classify(frame('r', 'file:///tmp/dist/notre.mjs')), 'other', 'a minified entry frame is the command')
  })
})
