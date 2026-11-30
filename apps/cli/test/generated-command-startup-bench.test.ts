import { assert, describe, it } from '@effect/vitest'
import { Result } from 'effect'
import { cells, idOf, invocationOf, orders, parsePlan, runtimes, sidesInOrder, workloads, type Cell, type Runtime } from '../bench/generated-command-startup.ts'

/**
 * The matrix and the argv are what make the bench's numbers a comparison at all: two runtimes, both pair orders, all
 * three workloads, and an argv that must name both artifacts of each runtime. Every one of them is a requirement, not a
 * default: a lost cell would leave a claim about `--help` standing for the shell.
 */

const cellOf = (options: { readonly runtime: Runtime; readonly workload: string; readonly order: (typeof orders)[number] }): Cell => {
  const cell = cells.find(
    candidate => candidate.runtime === options.runtime && candidate.workload.name === options.workload && candidate.order === options.order,
  )
  if (cell === undefined) throw new Error(`no cell ${options.runtime} ${options.workload} ${options.order}`)
  return cell
}

describe('the generated-command startup bench', () => {
  /**
   * Twelve cells, and each of them is required: both runtimes (a bundle behind `node`, an executable), both orders (so a
   * pass is not an order effect) and all three workloads. Dropping the completion cell or pairing only A→B leaves a claim
   * about `--help` standing for the shell, which is exactly what T7 is not allowed to do.
   */
  it('covers both runtimes, both A/B orders and all three workloads', () => {
    // Literal expectations, not the lengths of the lists the matrix is built from: a matrix that lost its completion
    // workload or its second order would otherwise stay self-consistent and pass.
    assert.deepStrictEqual([...new Set(cells.map(cell => cell.runtime))].toSorted(), ['bun', 'node'])
    assert.deepStrictEqual([...new Set(cells.map(cell => cell.order))].toSorted(), ['a-first', 'b-first'])
    assert.deepStrictEqual([...new Set(cells.map(cell => cell.workload.name))].toSorted(), ['--help', 'completions zsh', 'ops --help'])
    assert.strictEqual(cells.length, 12, 'two runtimes × three workloads × two orders')
    for (const runtime of runtimes)
      for (const workload of workloads)
        for (const order of orders) {
          const matching = cells.filter(cell => cell.runtime === runtime && cell.workload.name === workload.name && cell.order === order)
          assert.strictEqual(matching.length, 1, `${runtime} ${workload.name} ${order} is one cell`)
        }
    assert.deepStrictEqual([...new Set(cells.map(idOf))].toSorted(), cells.map(idOf).toSorted())
    assert.deepStrictEqual(sidesInOrder('a-first'), ['a', 'b'])
    assert.deepStrictEqual(sidesInOrder('b-first'), ['b', 'a'])
  })

  it('turns one argv into the plan a report is reproducible from, and refuses an argv that is not a comparison', () => {
    const plan = Result.getOrThrow(
      parsePlan([
        '--node-a',
        'dist-a/mao.mjs',
        '--node-b',
        'dist-b/mao.mjs',
        '--bun-a',
        'dist-a/mao-bun',
        '--bun-b',
        'dist-b/mao-bun',
        '--runs',
        '15',
        '--boot-trace',
      ]),
    )
    assert.deepStrictEqual(plan.artifacts.node, { a: 'dist-a/mao.mjs', b: 'dist-b/mao.mjs' })
    assert.deepStrictEqual(plan.artifacts.bun, { a: 'dist-a/mao-bun', b: 'dist-b/mao-bun' })
    assert.strictEqual(plan.pairs, 15)
    assert.strictEqual(plan.bootTrace, true)

    const refused = (argv: ReadonlyArray<string>) =>
      Result.match(parsePlan(argv), {
        onFailure: refusal => refusal,
        onSuccess: () => {
          throw new Error(`${argv.join(' ')} was accepted instead of refused`)
        },
      })
    assert.include(refused(['--node-a', 'a', '--node-b', 'b', '--bun-a', 'c']).message, '--bun-b is required')
    assert.include(refused(['--node-a', 'a', '--node-a', 'b']).message, '--node-a was passed 2 times')
    assert.include(refused(['--node-a', 'a', '--node-b', 'b', '--bun-a', 'c', '--bun-b', 'd', '--node-c', 'e']).message, '--node-c is not a flag')
    assert.include(refused(['--node-a', 'a', '--node-b', 'b', '--bun-a', 'c', '--bun-b', 'd', '--runs', '0']).message, '--runs must be a whole number')
    assert.include(refused(['--node-a', 'a', '--node-b', 'b', '--bun-a', 'c', '--bun-b', 'd', '--runs', '1.5']).message, '--runs must be a whole number')
    for (const refusal of [refused([]), refused(['--node-a', 'a', '--node-b', 'b', '--bun-a', 'c'])])
      assert.include(refusal.hint, '--node-a', 'a refusal names the next step, not only the mistake')
  })

  /** The two artifact shapes: a Node bundle is a file the runtime starts, a Bun artifact is the executable itself. */
  it('asks each runtime for the one invocation its artifact needs', () => {
    const plan = Result.getOrThrow(
      parsePlan(['--node-a', 'normal/mao.mjs', '--node-b', 'none/mao.mjs', '--bun-a', 'normal/mao-bun', '--bun-b', 'none/mao-bun']),
    )
    const help = cellOf({ runtime: 'node', workload: '--help', order: 'a-first' })
    assert.deepStrictEqual(invocationOf(plan, help, 'a'), { command: 'node', args: ['normal/mao.mjs', '--help'] })
    assert.deepStrictEqual(invocationOf(plan, { ...help, runtime: 'bun' }, 'b'), {
      command: 'none/mao-bun',
      args: ['--help'],
    })
  })
})
