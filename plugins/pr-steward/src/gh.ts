import { Duration, Effect, Option, Schema, Stream } from 'effect'
import { ChildProcess, type ChildProcessSpawner } from 'effect/process'
import { GhFailed } from './contracts.ts'

const Author = Schema.Struct({ login: Schema.optionalKey(Schema.String) })

const Check = Schema.Struct({
  name: Schema.optionalKey(Schema.NullOr(Schema.String)),
  context: Schema.optionalKey(Schema.NullOr(Schema.String)),
  status: Schema.optionalKey(Schema.NullOr(Schema.String)),
  conclusion: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** Commit statuses (not check runs) report `state`. */
  state: Schema.optionalKey(Schema.NullOr(Schema.String)),
})

const Feedback = Schema.Struct({
  author: Schema.optionalKey(Schema.NullOr(Author)),
  body: Schema.optionalKey(Schema.String),
  state: Schema.optionalKey(Schema.String),
})

/** The fields of `gh pr view --json …` the steward reads; anything else gh prints is ignored. */
export const PrView = Schema.Struct({
  state: Schema.String,
  title: Schema.optionalKey(Schema.String),
  url: Schema.optionalKey(Schema.String),
  reviewDecision: Schema.optionalKey(Schema.NullOr(Schema.String)),
  mergeStateStatus: Schema.optionalKey(Schema.NullOr(Schema.String)),
  headRefOid: Schema.optionalKey(Schema.String),
  statusCheckRollup: Schema.optionalKey(Schema.NullOr(Schema.Array(Check))),
  comments: Schema.optionalKey(Schema.NullOr(Schema.Array(Feedback))),
  reviews: Schema.optionalKey(Schema.NullOr(Schema.Array(Feedback))),
})
export type PrView = typeof PrView.Type

const decodeView = Schema.decodeUnknownEffect(Schema.fromJsonString(PrView))

const viewFields = 'state,title,url,reviewDecision,mergeStateStatus,headRefOid,statusCheckRollup,comments,reviews'

const outputLimit = 512_000

/** The gh CLI for one PR: `gh` is the executable from the steward config (a fake script in tests). */
export const makeGh = (
  spawner: ChildProcessSpawner.ChildProcessSpawner['Service'],
  target: { readonly gh: string; readonly repo: string; readonly number: number },
) => {
  const run = (args: ReadonlyArray<string>) => {
    const label = `gh ${args.slice(0, 2).join(' ')} ${target.repo}#${target.number}`
    return Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* spawner.spawn(
          ChildProcess.make(target.gh, [...args, String(target.number), '--repo', target.repo], { stdin: 'ignore', forceKillAfter: '1 second' }),
        )
        const collect = (stream: Stream.Stream<Uint8Array, unknown>) =>
          Stream.runFold(
            Stream.decodeText(stream),
            () => '',
            (text, chunk) => (text.length > outputLimit ? text : text + chunk),
          )
        const [exitCode, stdout, stderr] = yield* Effect.all([handle.exitCode, collect(handle.stdout), collect(handle.stderr)], { concurrency: 'unbounded' })
        if (Number(exitCode) !== 0) return yield* new GhFailed({ command: label, message: `${label} exited ${exitCode}: ${stderr.trim().slice(0, 300)}` })

        return stdout
      }),
    ).pipe(
      Effect.timeoutOption(Duration.seconds(60)),
      Effect.flatMap(
        Option.match({ onNone: () => Effect.fail(new GhFailed({ command: label, message: `${label} timed out after 60 s` })), onSome: Effect.succeed }),
      ),
      Effect.catch(error => Effect.fail(error instanceof GhFailed ? error : new GhFailed({ command: label, message: `${label} failed: ${String(error)}` }))),
      Effect.withSpan('gh run', { attributes: { command: args.slice(0, 2).join(' '), repo: target.repo, number: target.number } }),
    )
  }
  return {
    view: Effect.flatMap(run(['pr', 'view', '--json', viewFields]), text =>
      Effect.mapError(decodeView(text), error => new GhFailed({ command: 'gh pr view', message: `gh pr view printed no readable PR JSON: ${error.message}` })),
    ),
    updateBranch: Effect.asVoid(run(['pr', 'update-branch'])),
    merge: (method: 'merge' | 'squash' | 'rebase') => Effect.asVoid(run(['pr', 'merge', `--${method}`])),
  }
}
