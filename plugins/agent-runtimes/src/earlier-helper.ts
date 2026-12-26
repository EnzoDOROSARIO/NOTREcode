import type { ExternalTurnInput } from '@notrecode/agent-runtime-contracts/turn'
import { Host } from '@notrecode/host'
import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { messagesList, messagesSend } from '@notrecode/threads/contracts'
import { Effect, FileSystem, Option, Path, Schema } from 'effect'
import { KeeperClient } from './keeper/client.ts'
import { decodeKeeperEnd, type KeeperEnd, type KeeperRecord } from './keeper/wire.ts'

/** The helper (keeper process) a pending wake was left for, and the process groups of its CLI and that CLI's commands. */
interface LeftFor {
  readonly cli?: number | undefined
  readonly groups?: ReadonlyArray<number> | undefined
}

/** Marks the message that names the jobs whose report never came, by key, so no later wait tells one of them again. */
const lostJobsKind = 'agent.external.lost-jobs'

const decodeLostJobs = Schema.decodeUnknownOption(Schema.Struct({ jobs: Schema.Array(Schema.String) }))

/** The jobs one wake waited for, once it is known that no report of them comes. */
export interface LostJobs {
  readonly cli?: number | undefined
  readonly taskIds: ReadonlyArray<string>
  readonly names?: ReadonlyArray<string> | undefined
  /** The file each job's output goes to, by its id, where the CLI said it. */
  readonly outputs?: Readonly<Record<string, string>> | undefined
  /** Whether they have ended. False when they may still run: the wait for them is over. */
  readonly ended: boolean
}

interface LostJob {
  readonly key: string
  readonly name: string
  readonly ended: boolean
  /** The file with its output, while it is there. */
  readonly output?: string | undefined
}

/** Where to read each job's output, for the ones whose file is known. */
const outputsOf = (jobs: ReadonlyArray<LostJob>) => {
  const known = jobs.flatMap(({ name, output }) => (output === undefined ? [] : [{ name, output }]))
  if (jobs.length === 1) return known.map(({ output }) => ` Its output is in \`${output}\`.`).join('')
  if (known.length === 0) return ''

  return ` Their output:\n${known.map(({ name, output }) => `- ${name === '' ? 'the one without a name' : `"${name}"`}: \`${output}\``).join('\n')}`
}

/** What the agent reads: one sentence for one job, a list for several. */
const wordsOf = (jobs: ReadonlyArray<LostJob>, ended: boolean) => {
  const [first, ...more] = jobs.filter(job => job.ended === ended)
  if (first === undefined) return []
  const one = more.length === 0
  const outputs = outputsOf([first, ...more])
  const subject = one
    ? first.name === ''
      ? 'A background job'
      : `The background job "${first.name}"`
    : `${String(more.length + 1)} background jobs (${[first, ...more].map(job => (job.name === '' ? 'one without a name' : `"${job.name}"`)).join(', ')})`
  if (ended)
    return [
      `${subject} ${one ? 'has' : 'have'} ended, and no report was received: the session that ran ${one ? 'it' : 'them'} closed first. Check ${one ? 'its result, or start it' : 'their results, or start them'} again.${outputs}`,
    ]

  return [
    `${subject} sent no report, and the session that ran ${one ? 'it' : 'them'} has closed. ${one ? 'It' : 'They'} may still be running. Look for ${one ? 'it' : 'them'}, or start ${one ? 'it' : 'them'} again.${outputs}`,
  ]
}

/**
 * A session's helper is a new process with each CLI, under the session's one name. A wake names the jobs of the helper it
 * was left for: the present one never ran them, so following the wake there waits for a report that cannot come, and held
 * an idle helper and its CLI for four hours (2026-12-25: five of ten helpers, 1.1 GB with their CLIs).
 */
export class EarlierHelper {
  /** How the session's helpers ended, oldest first; an entry that says a helper stayed open is none. */
  static readonly endsOf = Effect.fn('earlier helper ends')(function* (options: { readonly home: string; readonly keeperId: string }) {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const log = yield* fs.readFileString(KeeperClient.endLogOf({ path, home: options.home, runId: options.keeperId })).pipe(Effect.orElseSucceed(() => ''))

    return log.split('\n').flatMap(line => Option.toArray(Option.filter(decodeKeeperEnd(line), end => end.cause !== 'kept')))
  })

  /**
   * Whether a wake was left for a helper before the session's present or last one. One from a build that named no helper
   * is, when the present one runs no job.
   */
  static readonly isFor = (wake: LeftFor, present: Option.Option<KeeperRecord>, ends: ReadonlyArray<KeeperEnd>): boolean => {
    if (Option.isSome(present)) return wake.cli === undefined ? present.value.background?.tasks === 0 : wake.cli !== present.value.pid
    const end = ends.findLastIndex(each => each.keeper === wake.cli)

    return end !== -1 && end < ends.length - 1
  }

  /**
   * What became of the background jobs of a helper that is gone: `reported` before it closed, `gone` with no process left,
   * `running` for as long as one of its processes lives, or `unknown` when nothing says which processes were its.
   */
  static readonly jobsOf = Effect.fnUntraced(function* (wake: LeftFor, ends: ReadonlyArray<KeeperEnd>) {
    const cause = ends.findLast(each => each.keeper === wake.cli)?.cause
    // It idles out only once every job of its CLI has reported, and ends the commands of a CLI that ended by itself.
    if (cause === 'idle') return 'reported' as const
    if (cause === 'cli-exit') return 'gone' as const
    if (wake.groups === undefined) return 'unknown' as const
    const host = yield* Host
    const alive = yield* Effect.forEach(wake.groups, group => host.isGroupAlive(group))

    return alive.includes(true) ? ('running' as const) : ('gone' as const)
  })

  /** The process groups to look at once this helper is gone. */
  static readonly groupsOf = (record: KeeperRecord): ReadonlyArray<number> => [
    ...(record.childPid === null ? [] : [record.childPid]),
    ...(record.toolGroups ?? []),
  ]

  /**
   * Tells the thread's agent, in one message, of every job here it was not told of before. False when there was none.
   * The caller lets one session's jobs be told by one wait at a time, and starts the turn that reads the message.
   */
  static readonly tellLost = Effect.fn('lost background jobs message')(function* (input: {
    readonly turn: ExternalTurnInput
    readonly keeperId: string
    readonly lost: ReadonlyArray<LostJobs>
  }) {
    const kernel = yield* Kernel
    const fs = yield* FileSystem.FileSystem
    const { threadId: thread, user } = input.turn
    const earlier = yield* kernel.invoke(messagesList, { thread, extension: lostJobsKind, order: 'desc', within: 10_000, limit: 100 })
    const told = new Set(
      earlier.messages.flatMap(message =>
        message.parts.flatMap(part =>
          part._tag === 'Extension' && part.kind === lostJobsKind
            ? Option.match(decodeLostJobs(part.data), { onNone: () => [], onSome: data => data.jobs })
            : [],
        ),
      ),
    )
    const jobs = new Map<string, LostJob>()
    for (const { cli, taskIds, names, outputs, ended } of input.lost)
      for (const [index, taskId] of taskIds.entries()) {
        const key = `${input.keeperId}:${String(cli ?? 'unnamed')}:${taskId}`
        const known = jobs.get(key)
        // Two turns may each have left a wake for one job, and only the later one know its file.
        if (told.has(key) || known?.output !== undefined) continue
        const file = outputs?.[taskId]
        const output = file !== undefined && (yield* fs.exists(file).pipe(Effect.orElseSucceed(() => false))) ? file : undefined
        jobs.set(key, { ...(known ?? { key, name: names?.[index]?.replaceAll(/\s+/gu, ' ').trim() ?? '', ended }), output })
      }
    const untold = [...jobs.values()]
    const [first] = untold
    if (first === undefined) return false
    const once = `lost-job:${first.key}`
    yield* kernel
      .invoke(messagesSend, {
        thread,
        once,
        parts: [
          { _tag: 'Text', text: [...wordsOf(untold, true), ...wordsOf(untold, false)].join('\n\n') },
          { _tag: 'Extension', kind: lostJobsKind, data: { jobs: untold.map(job => job.key) } },
        ],
      })
      .pipe(withInvocation(EarlierHelper.teller({ thread, user, about: once })))

    return true
  })

  /** Nobody asked for this message or its turn: they come from the runtime, for the person whose turn started the jobs. */
  static readonly teller = (input: { readonly thread: string; readonly user: ExternalTurnInput['user']; readonly about: string }): Invocation => ({
    participant: { id: 'agent-runtimes', kind: 'automation', onBehalfOf: input.user },
    scope: { thread: input.thread },
    correlationId: input.about,
  })
}
