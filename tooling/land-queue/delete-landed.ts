import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { captureProcess } from '@notrecode/kernel/bounded-output'
import { Config, Console, Duration, Effect, Option, Path, Stdio } from 'effect'

/**
 * `node tooling/land-queue/delete-landed.ts <remote> <line>...` — after the lander pushed these lines straight to main,
 * delete each line's branch on `<remote>` and its companions (`autofix-<line>`, `agent-imp-<line>`,
 * `relay-autofix-<line>`), like GitHub's "delete branch on merge" (owner, 2026-12-07). Run from a git checkout that
 * has `<remote>`. A branch the remote no longer has is skipped, `main` is never deleted, and a failure here never
 * changes a verdict: it prints `DELETED <names>` or `DELETE_FAILED …`. With `DELETE_LANDED_JJ_REPO` naming a jj
 * checkout, the same names' local bookmarks there are forgotten too once the remote side is clean (`FORGOT <names>`
 * or `FORGET_FAILED …`): a landed line's bookmarks otherwise stay in that repo for good.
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

const usage = 'delete-landed: usage: delete-landed.ts <remote> <line>...'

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

if (import.meta.main) program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
