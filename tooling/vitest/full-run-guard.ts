/**
 * A run of the whole `system` project starts hundreds of servers, browsers and daemons: on a laptop that also hosts
 * agent threads it pinned the load near 50 for hours and stalled every other thread (owner, 2026-12-16). Outside CI it
 * is refused; name the files to run, or shard it on the fleet with `node --run test:remote -- system <files>`.
 */

/** Flags whose value is the next argument when it is not written as `--flag=value`. */
const valuedFlags = new Set([
  '--project',
  '--reporter',
  '--outputFile',
  '--shard',
  '-t',
  '--testNamePattern',
  '--maxWorkers',
  '--minWorkers',
  '--config',
  '-c',
  '--root',
  '-r',
  '--dir',
  '--exclude',
  '--pool',
  '--environment',
  '--testTimeout',
  '--hookTimeout',
  '--bail',
  '--retry',
])

interface RunShape {
  readonly projects: ReadonlyArray<string>
  readonly filters: ReadonlyArray<string>
  readonly sharded: boolean
}

/** What a `vitest run` command line asks for: its projects, its file filters, and whether it is one shard of many. */
const shapeOf = (argv: ReadonlyArray<string>): RunShape => {
  const run = argv.indexOf('run')
  const args = run === -1 ? argv.slice(2) : argv.slice(run + 1)
  const projects: Array<string> = []
  const filters: Array<string> = []
  let sharded = false
  for (let index = 0; index < args.length; index++) {
    const arg = args[index] ?? ''
    // CAC (Vitest's parser) collects everything after `--` into `options['--']`: none of it is a filter or a flag.
    if (arg === '--') break
    if (!arg.startsWith('-')) {
      filters.push(arg)
      continue
    }
    const [flag = '', inline] = arg.split('=', 2)
    const value = inline ?? (valuedFlags.has(flag) ? args[++index] : undefined)
    if (flag === '--shard') sharded = true
    if (flag === '--project' && value !== undefined) projects.push(value)
  }
  return { projects, filters, sharded }
}

/** Why this command line is refused, or `undefined` when it may run. */
const refusalOf = (input: { readonly argv: ReadonlyArray<string>; readonly ci: boolean }): string | undefined => {
  if (input.ci) return undefined
  const shape = shapeOf(input.argv)
  const system = shape.projects.length === 0 || shape.projects.includes('system')
  if (!system || shape.filters.length > 0 || shape.sharded) return undefined
  return [
    'A run of every system test is refused outside CI: it starts hundreds of servers and browsers and stalls every agent thread on this machine.',
    'Name the files: `node --run test:system -- plugins/<plugin>/test/<file>.system.test.ts` (`pnpm run test:system -- <files>` forwards the `--` to Vitest, which ignores the files after it),',
    'or run them on the fleet: `node --run test:remote -- system <files>`. Unit tests the change needs: `node --run test:select -- --run`.',
  ].join(' ')
}

/** Throws before Vitest starts a full system run outside CI. */
const assertAllowed = (input: { readonly argv: ReadonlyArray<string>; readonly ci: boolean }) => {
  const refusal = refusalOf(input)
  if (refusal !== undefined) throw new Error(refusal)
}

export class FullRunGuard {
  static readonly shapeOf = shapeOf
  static readonly refusalOf = refusalOf
  static readonly assertAllowed = assertAllowed
}
