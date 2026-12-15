import { Effect, FileSystem } from 'effect'
import { type Check, CheckFailure, Checks } from '../check.ts'
import { Commands } from '../command.ts'

/**
 * Golden rule 13 ("nothing outlives its owner") for the landing gates: a step ended by fail_fast or a kill runs no
 * finalizer, so the servers its tests started are reparented to init and stay. Seven `apps/web/src/dev.ts --port 0`
 * processes under m1-perso's lander clone did that for days (2026-12-12). The gate ends its own leftovers at its verdict
 * (`land-git.sh` sweep_gate_children); this check reports what is left over anyway, and signals nothing.
 *
 * One rule, one implementation (rule 15): the selection is `tooling/land-queue/orphan-sweep.sh`, the same file the gate
 * sources, so the gate and this check can never disagree about what a leftover is.
 */
const orphanSweepScript = 'tooling/land-queue/orphan-sweep.sh'

/**
 * The gate budget: a gate's checks are minutes (plans/09), so a process under the clone that lost its parent more than half
 * an hour ago belongs to no gate that can still be running. NOTRECODE_ORPHAN_BUDGET_SECONDS overrides it for a host whose
 * gates are slower.
 */
const defaultGateBudgetSeconds = 1800

/** What the sweep prints: `pid<TAB>ageSeconds<TAB>command`. */
interface LanderOrphan {
  readonly pid: string
  readonly ageSeconds: number
  readonly command: string
}

const readOrphans = (stdout: string): ReadonlyArray<LanderOrphan> =>
  stdout
    .split('\n')
    .filter(line => line.trim() !== '')
    .flatMap(line => {
      const [pid, ageSeconds, ...command] = line.split('\t')
      if (pid === undefined || ageSeconds === undefined) return []
      return [{ pid, ageSeconds: Number(ageSeconds), command: command.join('\t') }]
    })

/** `2h 3m`, `12m`: the age an operator compares with a gate's own wall time. */
const formatAge = (seconds: number): string => {
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  return hours > 0 ? `${String(hours)}h ${String(minutes)}m` : `${String(minutes)}m`
}

/** What `setup-lander.sh` records as LANDER_CLONE, for a shell that already has the lander's own config. */
const cloneFromLanderConfig = (contents: string): string => (/^LANDER_CLONE=(.*)$/mu.exec(contents)?.[1] ?? '').trim().replace(/^['"]|['"]$/gu, '')

const noClone = (): string =>
  'no lander clone to read: set NOTRECODE_LANDER_CLONE to the clone a gate runs in, or LANDER_CONFIG to the lander.conf `tooling/land-queue/setup-lander.sh` writes (its LANDER_CLONE)'

export const landerOrphans: Check = {
  id: 'lander/orphans',
  title: 'No process a landing gate left behind stays in the lander clone past the gate budget',
  cost: 'none',
  ledger: 'LV2',
  requires: {
    binaries: ['ps', 'bash'],
    platforms: ['darwin', 'linux'],
    note: 'NOTRECODE_LANDER_CLONE or LANDER_CONFIG: the clone (or gate worktree) a leftover has to name, from the lander config',
  },
  run: context =>
    Effect.gen(function* () {
      // The clone the rule reads, never a path baked into this repository: `NOTRECODE_LANDER_CLONE`, else the lander's own
      // `LANDER_CLONE` (`lander.conf`, which `tooling/land-queue/setup-lander.sh` writes), else the setup is named below.
      const explicit = (context.env['NOTRECODE_LANDER_CLONE'] ?? context.env['LANDER_CLONE'] ?? '').trim()
      const config = context.env['LANDER_CONFIG'] ?? ''
      const fs = yield* FileSystem.FileSystem
      // An unreadable config is no config: the skip below names both forms, which is the recovery a read error would need.
      const configText = config === '' ? '' : yield* fs.readFileString(config).pipe(Effect.orElseSucceed(() => ''))
      const clone = explicit !== '' ? explicit : cloneFromLanderConfig(configText)
      if (clone === '') return Checks.skipped(noClone())
      const budgetText = context.env['NOTRECODE_ORPHAN_BUDGET_SECONDS'] ?? String(defaultGateBudgetSeconds)
      const budget = Number(budgetText)
      if (!Number.isInteger(budget) || budget < 0) return Checks.skipped(`NOTRECODE_ORPHAN_BUDGET_SECONDS must be whole seconds, got '${budgetText}'`)
      // The recorded table a machine without a lander reads (the same `--ps-file` the sweep takes): the report path is
      // proven by `verification/test/lander-orphans.test.ts` on a fixture, never on a real leak.
      const psFile = context.env['NOTRECODE_ORPHAN_PS_FILE']
      const args =
        psFile === undefined || psFile === ''
          ? [orphanSweepScript, '--root', clone, '--budget-seconds', String(budget)]
          : [orphanSweepScript, '--root', clone, '--budget-seconds', String(budget), '--ps-file', psFile]
      const command = ['bash', ...args].join(' ')
      const result = yield* Commands.run({
        command: 'bash',
        args,
        cwd: context.repoRoot,
        timeoutMs: 120_000,
      })
      // Report only: a non-zero exit is this check's own failure (it could not read the process table), never a signal to
      // anything, and never read as "clean" — the sweep refuses rather than answering with no rows.
      yield* Checks.requireThat(
        result.exitCode === 0,
        `the orphan sweep exited ${result.exitCode} without answering: ${Checks.tail('', result.stderr, 4)}`,
        `run it by hand: ${command}`,
      )

      const orphans = readOrphans(result.stdout)
      if (orphans.length === 0)
        return Checks.passed(`no process under ${clone} lost its parent and outlived the ${String(budget)} s gate budget`, `${command}\n→ no row`)
      const lines = orphans.slice(0, 10).map(orphan => `${orphan.pid} ${formatAge(orphan.ageSeconds)} ${orphan.command}`)
      return Checks.failed(
        new CheckFailure({
          message: `${String(orphans.length)} process(es) under ${clone} lost their parent and outlived the ${String(budget)} s gate budget`,
          hint: 'report only, this check never signals one: these predate the gate sweep that ends its own worktree at its verdict, so stop the pids on the lander by hand — and check the lander has tooling/land-queue/orphan-sweep.sh beside land-git.sh',
          evidence: lines.join('\n'),
        }),
      )
    }),
}
