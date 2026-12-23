import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { captureProcess } from '@notrecode/kernel/bounded-output'
import { Clock, Config, Console, Duration, Effect, Option, Path, Stdio } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { landedAmong } from '../../plugins/integration-queue/src/landed-elsewhere.ts'

/**
 * `node tooling/land-queue/delete-landed.ts <remote> <line>...` — after the lander pushed these lines straight to main,
 * delete each line's branch on `<remote>` and its companions (`autofix-<line>`, `agent-imp-<line>`,
 * `relay-autofix-<line>`), like GitHub's "delete branch on merge" (owner, 2026-12-07). Run from a git checkout that
 * has `<remote>`. A branch the remote no longer has is skipped, `main` is never deleted, and a failure here never
 * changes a verdict: it prints `DELETED <names>` or `DELETE_FAILED …`. With `DELETE_LANDED_JJ_REPO` naming a jj
 * checkout, the same names' local bookmarks there are forgotten too once the remote side is clean (`FORGOT <names>`
 * or `FORGET_FAILED …`): a landed line's bookmarks otherwise stay in that repo for good.
 *
 * Then it sweeps: a line is often a merge of many pushed pieces, and only the merged line's name reaches this hook, so
 * the pieces stayed (530 branches on 2026-12-23, 438 of them landed). Every other branch whose work main holds
 * (`landedAmong`, the rule the queue page uses) is deleted too, leased on the commit that was judged, after its tip is
 * kept as `refs/landed/<branch>` in this clone: a title can match a piece amended after it landed. It leaves `main`,
 * `keep/…`, pull request heads and the lines `DELETE_LANDED_KEEP` names, and stops after `DELETE_LANDED_SWEEP_SECONDS`
 * (30; 0 turns it off), starting elsewhere next time. Past `DELETE_LANDED_BRANCH_BUDGET` branches (20) it prints
 * `OVER_BUDGET <remote> holds <n> branches, over <budget>: <names>`.
 */

interface Captured {
  readonly ok: boolean
  readonly stdout: string
  readonly stderr: string
}

const lastLine = (text: string): string => text.trimEnd().split('\n').at(-1) ?? ''

const run = Effect.fn('delete-landed command')(function* (input: { readonly command: string; readonly args: ReadonlyArray<string>; readonly cwd: string }) {
  const captured = yield* captureProcess({
    command: input.command,
    args: input.args,
    cwd: input.cwd,
    timeout: Duration.seconds(60),
    maxBytes: 1024 * 1024,
  }).pipe(Effect.option)
  if (Option.isNone(captured)) return { ok: false, stdout: '', stderr: '' } satisfies Captured

  return { ok: captured.value.exitCode === 0, stdout: captured.value.stdout, stderr: captured.value.stderr } satisfies Captured
})

const remoteBranches = (text: string): ReadonlySet<string> =>
  new Set(
    text.split('\n').flatMap(line => {
      const match = /^[0-9a-f]*[ \t]+refs\/heads\/(.+)$/u.exec(line)
      return match === null || match[1] === undefined ? [] : [match[1]]
    }),
  )

/** Branches judged in one git run: small enough that the sweep's deadline is checked often. */
const sweepChunk = 5

const sweep = Effect.fn('delete-landed sweep')(function* (input: { readonly remote: string; readonly cwd: string }) {
  const { remote, cwd } = input
  const git = (args: ReadonlyArray<string>) => run({ command: 'git', args, cwd })
  const seconds = yield* Config.Int('DELETE_LANDED_SWEEP_SECONDS').pipe(Config.withDefault(30))
  const budget = yield* Config.Int('DELETE_LANDED_BRANCH_BUDGET').pipe(Config.withDefault(20))
  const open = new Set((yield* Config.String('DELETE_LANDED_KEEP').pipe(Config.withDefault(''))).split(' '))
  const listed = yield* git(['ls-remote', remote, 'refs/heads/*', 'refs/pull/*/head'])
  if (!listed.ok) {
    yield* Console.log(`DELETE_FAILED ls-remote ${remote}`)
    return
  }
  const refs = listed.stdout.split('\n').flatMap(line => {
    const [sha, ref] = line.split('\t')
    return sha === undefined || ref === undefined ? [] : [{ sha, ref }]
  })
  const pullHeads = new Set(refs.filter(({ ref }) => ref.startsWith('refs/pull/')).map(({ sha }) => sha))
  const branches = refs.flatMap(({ sha, ref }) => (ref.startsWith('refs/heads/') ? [{ sha, name: ref.slice('refs/heads/'.length) }] : []))
  const left = new Map(branches.map(({ name, sha }) => [name, sha]))
  const candidates = branches.filter(({ name, sha }) => name !== 'main' && !name.startsWith('keep/') && !open.has(name) && !pullHeads.has(sha))

  if (seconds > 0 && candidates.length > 0) {
    const started = yield* Clock.currentTimeMillis
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const gitDir = yield* git(['rev-parse', '--absolute-git-dir'])
    const fetched = yield* git(['fetch', '-q', '--no-tags', remote, `+refs/heads/*:refs/remotes/${remote}/*`])
    if (!gitDir.ok || !fetched.ok) {
      yield* Console.log(`DELETE_FAILED sweep: ${lastLine(fetched.stderr)}`)
      return
    }
    // A sweep cut by its deadline would judge the same first branches every time, so each run starts at another one.
    const first = Math.floor(started / 1000) % candidates.length
    const turned = [...candidates.slice(first), ...candidates.slice(0, first)]
    const landed: Array<{ readonly name: string; readonly sha: string }> = []
    // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- each chunk starts only while the deadline allows
    for (let index = 0; index < turned.length; index += sweepChunk) {
      if ((yield* Clock.currentTimeMillis) - started > seconds * 1000) break
      const chunk = turned.slice(index, index + sweepChunk)
      const held = yield* landedAmong({ spawner, gitDir: gitDir.stdout.trim(), bookmarks: chunk.map(({ name }) => name) }).pipe(
        Effect.orElseSucceed((): ReadonlySet<string> => new Set<string>()),
      )
      const kept = yield* Effect.filter(
        chunk.filter(({ name }) => held.has(name)),
        ({ name, sha }) =>
          Effect.gen(function* () {
            // The fetch may have read a newer push than the listing: only the commit that was judged may go.
            const judged = yield* git(['rev-parse', `refs/remotes/${remote}/${name}`])
            return judged.stdout.trim() === sha && (yield* git(['update-ref', `refs/landed/${name}`, sha])).ok
          }),
      )
      landed.push(...kept)
    }
    if (landed.length > 0) {
      const pushed = yield* git([
        'push',
        '--porcelain',
        ...landed.map(({ name, sha }) => `--force-with-lease=refs/heads/${name}:${sha}`),
        remote,
        ...landed.map(({ name }) => `:refs/heads/${name}`),
      ])
      // One moved branch fails the push's exit code while the others are deleted, so each ref's own line decides.
      const gone = landed.filter(({ name }) => pushed.stdout.split('\n').some(line => line.startsWith(`-\t:refs/heads/${name}\t`)))
      for (const { name } of gone) left.delete(name)
      if (gone.length > 0) yield* Console.log(`SWEPT ${gone.map(({ name, sha }) => `${name}@${sha.slice(0, 12)}`).join(' ')}`)
      const refused = landed.filter(({ name }) => left.has(name))
      if (refused.length > 0) yield* Console.log(`SWEEP_KEPT ${refused.map(({ name }) => name).join(' ')}: ${lastLine(pushed.stderr)}`)
    }
  }
  if (left.size > budget)
    yield* Console.log(`OVER_BUDGET ${remote} holds ${String(left.size)} branches, over ${String(budget)}: ${[...left.keys()].slice(0, 40).join(' ')}`)
})

const usage = 'delete-landed: usage: delete-landed.ts <remote> <line>...'

const deleteNamed = Effect.fn('delete-landed named')(function* (input: { readonly remote: string; readonly lines: ReadonlyArray<string>; readonly cwd: string }) {
  const { remote, lines, cwd } = input
  const listed = yield* run({ command: 'git', args: ['ls-remote', '--heads', remote], cwd })
  if (!listed.ok) {
    yield* Console.log(`DELETE_FAILED ls-remote ${remote}`)
    return
  }
  const have = remoteBranches(listed.stdout)
  const names: Array<string> = []
  const gone: Array<string> = []
  for (const line of lines) {
    for (const branch of [line, `autofix-${line}`, `agent-imp-${line}`, `relay-autofix-${line}`]) {
      if (branch === 'main') continue
      names.push(branch)
      if (have.has(branch)) gone.push(branch)
    }
  }
  if (gone.length > 0) {
    const pushed = yield* run({ command: 'git', args: ['push', '-q', remote, '--delete', ...gone], cwd })
    if (!pushed.ok) {
      yield* Console.log(`DELETE_FAILED ${gone.join(' ')}: ${lastLine(pushed.stderr)}`)
      return
    }
    yield* Console.log(`DELETED ${gone.join(' ')}`)
  }

  const jjRepo = yield* Config.String('DELETE_LANDED_JJ_REPO').pipe(Config.withDefault(''))
  if (jjRepo === '') return
  const listedLocal = yield* run({
    command: 'jj',
    args: ['--no-pager', '--color=never', '-R', jjRepo, '--ignore-working-copy', 'bookmark', 'list', '-T', 'if(!remote, name ++ "\\n")'],
    cwd,
  })
  if (!listedLocal.ok) {
    yield* Console.log(`FORGET_FAILED bookmark list in ${jjRepo}: ${lastLine(listedLocal.stderr)}`)
    return
  }
  const localNames = new Set(listedLocal.stdout.split('\n').filter(name => name !== ''))
  const local = names.filter(name => localNames.has(name))
  if (local.length === 0) return
  const forgotten = yield* run({
    command: 'jj',
    args: [
      '--no-pager',
      '--color=never',
      '-R',
      jjRepo,
      '--ignore-working-copy',
      'bookmark',
      'forget',
      '--include-remotes',
      ...local.map(name => `exact:${name}`),
    ],
    cwd,
  })
  if (forgotten.ok) {
    yield* Console.log(`FORGOT ${local.join(' ')}`)
    return
  }
  yield* Console.log(`FORGET_FAILED ${local.join(' ')}: ${lastLine(forgotten.stderr)}`)
})

const program = Effect.gen(function* () {
  const path = yield* Path.Path
  const cwd = path.resolve('.')
  const args = yield* (yield* Stdio.Stdio).args
  const [remote, ...lines] = args
  if (remote === undefined || remote === '') {
    process.exitCode = 2
    yield* Console.error(usage)
    return
  }
  if (lines.length === 0) return
  yield* deleteNamed({ remote, lines, cwd })
  yield* sweep({ remote, cwd })
})

if (import.meta.main) program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
